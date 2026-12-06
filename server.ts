import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import fs from 'fs/promises';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type, createPartFromUri } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function getCliArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1]) {
    return process.argv[idx + 1];
  }
  const prefixed = process.argv.find((arg) => arg.startsWith(`${flag}=`));
  return prefixed ? prefixed.slice(flag.length + 1) : undefined;
}

const PORT = Number(getCliArg('--port') || process.env.PORT) || 3000;
const HOST = getCliArg('--host') || '0.0.0.0';
const MAX_AUDIO_BYTES = 80 * 1024 * 1024; // 80 MB
const MAX_CHUNK_BYTES = 12 * 1024 * 1024; // 12 MB max per chunk (well below proxy 32 MB cap)
const INLINE_AUDIO_LIMIT_BYTES = 14 * 1024 * 1024; // Use Gemini Files API above 14 MB

// Shared v1beta client initialized lazily so startup is instant and never blocks.
let cachedAiClient: GoogleGenAI | null = null;
function getAiClient(): GoogleGenAI {
  if (!cachedAiClient) {
    cachedAiClient = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedAiClient;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_AUDIO_BYTES,
  },
});

const EXTENSION_MIME_MAP: Record<string, string> = {
  '.mp3': 'audio/mp3',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.webm': 'audio/webm',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
};

interface ChunkedUploadSession {
  id: string;
  filePath: string;
  filename: string;
  mimeType: string;
  totalBytes: number;
  receivedBytes: number;
  createdAt: number;
}

const activeUploads = new Map<string, ChunkedUploadSession>();
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const TRANSCRIPTION_PROMPT = [
  'Transcribe this meeting audio accurately and completely.',
  'Language handling: Auto-detect all spoken languages including Thai, English, Japanese, and multilingual code-switching. Preserve every utterance in its original spoken language without translating.',
  'Formatting: Separate speaker turns on new lines prefixed with speaker labels (for example "Speaker 1:", "Speaker 2:", or actual speaker names if mentioned) and include approximate timestamps in [MM:SS] format at the start of each turn when clear.',
  'Do not summarize or omit spoken details. If the audio contains only silence or unintelligible noise, clearly state that no speech was detected.',
].join(' ');

function normalizeAudioMimeType(rawMime: string, filename: string): string | null {
  const baseMime = (rawMime || '').split(';')[0].trim().toLowerCase();

  if (baseMime === 'audio/mpeg' || baseMime === 'audio/mp3') return 'audio/mp3';
  if (baseMime === 'audio/wav' || baseMime === 'audio/x-wav' || baseMime === 'audio/wave') return 'audio/wav';
  if (baseMime === 'audio/mp4' || baseMime === 'audio/x-m4a' || baseMime === 'audio/m4a') return 'audio/mp4';
  if (baseMime === 'audio/webm' || baseMime === 'video/webm') return 'audio/webm';
  if (baseMime === 'audio/ogg' || baseMime === 'application/ogg') return 'audio/ogg';
  if (baseMime === 'audio/flac' || baseMime === 'audio/x-flac') return 'audio/flac';
  if (baseMime === 'audio/aac') return 'audio/aac';

  const ext = path.extname(filename || '').toLowerCase();
  if (ext && EXTENSION_MIME_MAP[ext]) {
    return EXTENSION_MIME_MAP[ext];
  }

  if (baseMime.startsWith('audio/')) {
    return baseMime;
  }

  return null;
}

async function cleanupUploadSession(uploadId: string) {
  const session = activeUploads.get(uploadId);
  if (!session) return;
  activeUploads.delete(uploadId);
  await fs.unlink(session.filePath).catch(() => {});
}

// Periodically purge abandoned chunked upload temp files (> 30 minutes old)
setInterval(() => {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [id, session] of activeUploads.entries()) {
    if (session.createdAt < cutoff) {
      void cleanupUploadSession(id);
    }
  }
}, 5 * 60 * 1000).unref();

async function withRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err: unknown) {
      lastError = err;
      const status =
        typeof err === 'object' && err !== null && 'status' in err
          ? Number((err as { status?: number }).status)
          : undefined;

      // Do not retry client errors (4xx except 429)
      if (status && status >= 400 && status < 500 && status !== 429) {
        throw err;
      }

      if (attempt < maxRetries) {
        const delayMs = 600 * Math.pow(2, attempt);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw lastError;
}

function extractReadableMessage(rawMessage: string): string {
  const trimmed = rawMessage.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as { error?: { message?: string }; message?: string };
      if (parsed?.error?.message) return parsed.error.message;
      if (parsed?.message) return parsed.message;
    } catch {
      // Fallback to raw message
    }
  }
  return trimmed;
}

function formatGeminiError(err: unknown): { status: number; message: string } {
  const rawMessage = err instanceof Error ? err.message : String(err);
  const readable = extractReadableMessage(rawMessage);
  const status =
    typeof err === 'object' && err !== null && 'status' in err
      ? Number((err as { status?: number }).status)
      : 500;

  if (readable.includes('API_KEY_INVALID') || status === 403 || readable.includes('PERMISSION_DENIED')) {
    return {
      status: 403,
      message: 'Gemini API authentication failed. Please check your GEMINI_API_KEY in Settings > Secrets.',
    };
  }

  if (status === 429 || readable.includes('RESOURCE_EXHAUSTED')) {
    return {
      status: 429,
      message: 'Gemini API quota reached. Please wait a moment and try again, or verify your billing tier in Settings > Secrets.',
    };
  }

  if (status === 400) {
    return {
      status: 400,
      message: `Unable to process the audio: ${readable}`,
    };
  }

  return {
    status: status >= 400 && status < 600 ? status : 500,
    message: readable || 'Unexpected server error while calling Gemini.',
  };
}

async function transcribeFromSource(opts: {
  buffer?: Buffer;
  filePath?: string;
  sizeBytes: number;
  mimeType: string;
  displayName: string;
}): Promise<string> {
  const ai = getAiClient();
  let uploadedFileName: string | null = null;

  try {
    let response;

    if (opts.sizeBytes > INLINE_AUDIO_LIMIT_BYTES || opts.filePath) {
      const uploadTarget = opts.filePath
        ? opts.filePath
        : new Blob([new Uint8Array(opts.buffer!)], { type: opts.mimeType });

      let uploaded = await withRetry(() =>
        ai.files.upload({
          file: uploadTarget,
          config: {
            mimeType: opts.mimeType,
            displayName: opts.displayName || 'meeting-audio',
          },
        }),
      );

      uploadedFileName = uploaded.name ?? null;

      let pollAttempts = 0;
      while (uploaded.state === 'PROCESSING' && uploaded.name && pollAttempts < 40) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        uploaded = await ai.files.get({ name: uploaded.name });
        pollAttempts += 1;
      }

      if (uploaded.state === 'FAILED' || !uploaded.uri) {
        throw new Error(
          'Gemini could not process the uploaded audio file. Please verify the file is valid audio.',
        );
      }

      const filePart = createPartFromUri(
        uploaded.uri,
        uploaded.mimeType || opts.mimeType,
      );

      response = await withRetry(() =>
        ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: {
            parts: [filePart, { text: TRANSCRIPTION_PROMPT }],
          },
        }),
      );
    } else {
      const base64Audio = opts.buffer!.toString('base64');
      response = await withRetry(() =>
        ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: opts.mimeType,
                  data: base64Audio,
                },
              },
              { text: TRANSCRIPTION_PROMPT },
            ],
          },
        }),
      );
    }

    return (response.text ?? '').trim();
  } finally {
    if (uploadedFileName) {
      void ai.files.delete({ name: uploadedFileName }).catch(() => {
        // Ignore remote cleanup failures
      });
    }
  }
}

async function startServer() {
  const app = express();

  app.use(express.json({ limit: '4mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Chunked upload Step 1: initialize session for large audio files (up to 80 MB)
  app.post('/api/uploads/init', async (req, res) => {
    try {
      const { filename, mimeType: rawMime, totalBytes } = req.body as {
        filename?: unknown;
        mimeType?: unknown;
        totalBytes?: unknown;
      };

      const safeFilename =
        typeof filename === 'string' && filename.trim()
          ? path.basename(filename.trim())
          : 'meeting-audio.webm';
      const size = Number(totalBytes);

      if (!Number.isFinite(size) || size <= 0) {
        res.status(400).json({ error: 'Invalid audio file size.' });
        return;
      }

      if (size > MAX_AUDIO_BYTES) {
        res.status(413).json({
          error: 'Audio file exceeds the 80 MB limit. Please trim or compress the recording and try again.',
        });
        return;
      }

      const mimeType = normalizeAudioMimeType(
        typeof rawMime === 'string' ? rawMime : '',
        safeFilename,
      );
      if (!mimeType) {
        res.status(400).json({
          error: 'Unsupported audio format. Please use MP3, WAV, M4A, WebM, OGG, or FLAC.',
        });
        return;
      }

      const uploadId = crypto.randomUUID();
      const filePath = path.join(os.tmpdir(), `gijiroku-${uploadId}.bin`);
      await fs.writeFile(filePath, Buffer.alloc(0));

      activeUploads.set(uploadId, {
        id: uploadId,
        filePath,
        filename: safeFilename,
        mimeType,
        totalBytes: size,
        receivedBytes: 0,
        createdAt: Date.now(),
      });

      res.json({ uploadId });
    } catch (err: unknown) {
      console.error('Upload init error:', err);
      res.status(500).json({ error: 'Failed to initialize audio upload.' });
    }
  });

  // Chunked upload Step 2: append binary slice (<= 12 MB per request)
  app.post(
    '/api/uploads/:uploadId/chunk',
    express.raw({ type: 'application/octet-stream', limit: MAX_CHUNK_BYTES }),
    async (req, res) => {
      const { uploadId } = req.params;
      if (!UUID_REGEX.test(uploadId)) {
        res.status(400).json({ error: 'Invalid upload session identifier.' });
        return;
      }

      const session = activeUploads.get(uploadId);
      if (!session) {
        res.status(404).json({ error: 'Upload session expired or not found. Please retry.' });
        return;
      }

      try {
        const chunkBuffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (chunkBuffer.length === 0) {
          res.status(400).json({ error: 'Empty audio chunk received.' });
          return;
        }

        if (session.receivedBytes + chunkBuffer.length > MAX_AUDIO_BYTES) {
          await cleanupUploadSession(uploadId);
          res.status(413).json({
            error: 'Audio file exceeds the 80 MB limit. Please trim or compress the recording and try again.',
          });
          return;
        }

        await fs.appendFile(session.filePath, chunkBuffer);
        session.receivedBytes += chunkBuffer.length;

        res.json({ receivedBytes: session.receivedBytes });
      } catch (err: unknown) {
        console.error('Upload chunk error:', err);
        await cleanupUploadSession(uploadId);
        res.status(500).json({ error: 'Failed to store uploaded audio chunk.' });
      }
    },
  );

  // Chunked upload Step 3: transcribe assembled file via Gemini Files API
  app.post('/api/uploads/:uploadId/transcribe', async (req, res) => {
    const { uploadId } = req.params;
    if (!UUID_REGEX.test(uploadId)) {
      res.status(400).json({ error: 'Invalid upload session identifier.' });
      return;
    }

    const session = activeUploads.get(uploadId);
    if (!session) {
      res.status(404).json({ error: 'Upload session expired or not found. Please retry.' });
      return;
    }

    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({
          error: 'Server is missing GEMINI_API_KEY. Please configure it in Settings > Secrets.',
        });
        return;
      }

      if (session.receivedBytes === 0) {
        res.status(400).json({ error: 'No audio data was uploaded.' });
        return;
      }

      const transcript = await transcribeFromSource({
        filePath: session.filePath,
        sizeBytes: session.receivedBytes,
        mimeType: session.mimeType,
        displayName: session.filename,
      });

      if (!transcript) {
        res.status(422).json({
          error: 'No speech could be transcribed from this audio. Check your microphone input or try another file.',
        });
        return;
      }

      res.json({ transcript });
    } catch (err: unknown) {
      console.error('Chunked transcription error:', err);
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    } finally {
      await cleanupUploadSession(uploadId);
    }
  });

  // Direct single-request transcription for small audio clips (<= 14 MB)
  app.post('/api/transcribe', (req, res, next) => {
    upload.single('audio')(req, res, (err: unknown) => {
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          res.status(413).json({
            error: 'Audio file exceeds the 80 MB limit. Please trim or compress the recording and try again.',
          });
          return;
        }
        res.status(400).json({ error: `Upload error: ${err.message}` });
        return;
      }
      if (err) {
        res.status(400).json({ error: 'Failed to read uploaded audio file.' });
        return;
      }
      next();
    });
  }, async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({
          error: 'Server is missing GEMINI_API_KEY. Please configure it in Settings > Secrets.',
        });
        return;
      }

      if (!req.file || !req.file.buffer || req.file.buffer.length === 0) {
        res.status(400).json({ error: 'No audio data was received. Please record or upload a valid audio file.' });
        return;
      }

      const mimeType = normalizeAudioMimeType(req.file.mimetype, req.file.originalname);
      if (!mimeType) {
        res.status(400).json({
          error: 'Unsupported audio format. Please use MP3, WAV, M4A, WebM, OGG, or FLAC.',
        });
        return;
      }

      const transcript = await transcribeFromSource({
        buffer: req.file.buffer,
        sizeBytes: req.file.size,
        mimeType,
        displayName: req.file.originalname || 'meeting-audio',
      });

      if (!transcript) {
        res.status(422).json({
          error: 'No speech could be transcribed from this audio. Check your microphone input or try another file.',
        });
        return;
      }

      res.json({ transcript });
    } catch (err: unknown) {
      console.error('Transcription error:', err);
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/summarize', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({
          error: 'Server is missing GEMINI_API_KEY. Please configure it in Settings > Secrets.',
        });
        return;
      }

      const { transcript, meetingTitle, attendees } = req.body as {
        transcript?: unknown;
        meetingTitle?: unknown;
        attendees?: unknown;
      };

      if (typeof transcript !== 'string' || transcript.trim().length === 0) {
        res.status(400).json({ error: 'Transcript text is required to generate meeting minutes.' });
        return;
      }

      const cleanTitle = typeof meetingTitle === 'string' ? meetingTitle.trim() : '';
      const cleanAttendees = typeof attendees === 'string' ? attendees.trim() : '';

      const systemInstruction = [
        'You are Gijiroku, an expert executive meeting scribe who produces clear, structured, publication-grade meeting minutes.',
        'Language rule: Detect the spoken language(s) in the transcript (commonly Thai, English, Japanese, or bilingual Thai-English code-switching).',
        'Write the executiveSummary, keyHighlights, keyDecisions, and actionItems in the primary language of the meeting. When a meeting mixes Thai and English, write naturally in Thai while preserving English technical, product, or business terms just as the team uses them.',
        'Preserve all transcriptSegments faithfully in their original spoken wording without translating or dropping content.',
        'Extract concrete, actionable follow-ups for actionItems. If an owner is not explicitly stated, set owner to "Unassigned". If no deadline was mentioned, set dueDate to an empty string "".',
        'If no explicit decisions were reached, return an empty keyDecisions array rather than inventing decisions.',
        'If the user provided a meeting title, respect it (cleaning minor whitespace); otherwise generate a crisp, descriptive title.',
      ].join(' ');

      const userPrompt = [
        cleanTitle ? `Meeting Title Hint: ${cleanTitle}` : 'Meeting Title Hint: (infer a concise title from the discussion)',
        cleanAttendees ? `Known Attendees: ${cleanAttendees}` : 'Known Attendees: (infer from transcript if names are mentioned, else leave empty)',
        '',
        'Meeting Transcript:',
        transcript.trim(),
      ].join('\n');

      const ai = getAiClient();
      const response = await withRetry(() =>
        ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: userPrompt,
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                title: {
                  type: Type.STRING,
                  description: 'Concise meeting title matching the meeting language.',
                },
                detectedLanguages: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: 'Human-readable list of detected languages, e.g. ["Thai", "English"].',
                },
                suggestedAttendees: {
                  type: Type.STRING,
                  description: 'Comma-separated list of participant names if identifiable, or empty string.',
                },
                executiveSummary: {
                  type: Type.STRING,
                  description: '2 to 4 sentences summarizing meeting purpose, discussion, and outcomes.',
                },
                keyHighlights: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: '3 to 6 concise bullet points of the main discussion topics.',
                },
                keyDecisions: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      summary: {
                        type: Type.STRING,
                        description: 'Clear statement of the agreed decision.',
                      },
                      rationale: {
                        type: Type.STRING,
                        description: 'Brief context or reasoning behind the decision.',
                      },
                    },
                    required: ['summary', 'rationale'],
                  },
                  description: 'Explicit decisions agreed upon during the meeting.',
                },
                actionItems: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      task: {
                        type: Type.STRING,
                        description: 'Concrete next step or deliverable.',
                      },
                      owner: {
                        type: Type.STRING,
                        description: 'Responsible person or team, or "Unassigned".',
                      },
                      dueDate: {
                        type: Type.STRING,
                        description: 'Mentioned deadline or timeframe, or empty string if none.',
                      },
                    },
                    required: ['task', 'owner', 'dueDate'],
                  },
                  description: 'Concrete follow-up action items extracted from the meeting.',
                },
                transcriptSegments: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      speaker: {
                        type: Type.STRING,
                        description: 'Speaker label or name.',
                      },
                      timestamp: {
                        type: Type.STRING,
                        description: 'Timestamp like 00:15, or empty string if unavailable.',
                      },
                      text: {
                        type: Type.STRING,
                        description: 'Clean verbatim spoken text for this turn.',
                      },
                    },
                    required: ['speaker', 'timestamp', 'text'],
                  },
                  description: 'Structured turns parsed from the full transcript.',
                },
              },
              required: [
                'title',
                'detectedLanguages',
                'suggestedAttendees',
                'executiveSummary',
                'keyHighlights',
                'keyDecisions',
                'actionItems',
                'transcriptSegments',
              ],
            },
          },
        }),
      );

      const rawJson = (response.text ?? '').trim();
      if (!rawJson) {
        res.status(502).json({ error: 'Received an empty summary response from Gemini. Please retry.' });
        return;
      }

      const parsed = JSON.parse(rawJson) as {
        title?: string;
        detectedLanguages?: string[];
        suggestedAttendees?: string;
        executiveSummary?: string;
        keyHighlights?: string[];
        keyDecisions?: Array<{ summary?: string; rationale?: string }>;
        actionItems?: Array<{ task?: string; owner?: string; dueDate?: string }>;
        transcriptSegments?: Array<{ speaker?: string; timestamp?: string; text?: string }>;
      };

      const now = Date.now();

      res.json({
        title: parsed.title?.trim() || cleanTitle || 'Untitled Meeting',
        detectedLanguages: Array.isArray(parsed.detectedLanguages) && parsed.detectedLanguages.length > 0
          ? parsed.detectedLanguages.filter((l) => typeof l === 'string' && l.trim().length > 0)
          : ['Auto-detected'],
        suggestedAttendees: cleanAttendees || (parsed.suggestedAttendees?.trim() ?? ''),
        executiveSummary: parsed.executiveSummary?.trim() || '',
        keyHighlights: Array.isArray(parsed.keyHighlights)
          ? parsed.keyHighlights.map((h) => String(h).trim()).filter(Boolean)
          : [],
        keyDecisions: Array.isArray(parsed.keyDecisions)
          ? parsed.keyDecisions
              .filter((d) => d && typeof d.summary === 'string' && d.summary.trim().length > 0)
              .map((d, idx) => ({
                id: `dec-${now}-${idx}`,
                summary: d.summary!.trim(),
                rationale: (d.rationale ?? '').trim(),
              }))
          : [],
        actionItems: Array.isArray(parsed.actionItems)
          ? parsed.actionItems
              .filter((a) => a && typeof a.task === 'string' && a.task.trim().length > 0)
              .map((a, idx) => ({
                id: `act-${now}-${idx}`,
                task: a.task!.trim(),
                owner: (a.owner ?? '').trim() || 'Unassigned',
                dueDate: (a.dueDate ?? '').trim(),
                completed: false,
              }))
          : [],
        transcriptSegments: Array.isArray(parsed.transcriptSegments)
          ? parsed.transcriptSegments
              .filter((s) => s && typeof s.text === 'string' && s.text.trim().length > 0)
              .map((s) => ({
                speaker: (s.speaker ?? '').trim() || 'Speaker',
                timestamp: (s.timestamp ?? '').trim(),
                text: s.text!.trim(),
              }))
          : [],
      });
    } catch (err: unknown) {
      console.error('Summarization error:', err);
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  let viteServerPromise: Promise<{ middlewares: express.RequestHandler }> | null = null;

  if (process.env.NODE_ENV !== 'production') {
    app.use((req, res, next) => {
      if (!viteServerPromise) {
        next();
        return;
      }
      viteServerPromise
        .then((vite) => vite.middlewares(req, res, next))
        .catch(next);
    });
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const httpServer = app.listen(PORT, HOST, () => {
    console.log(`Gijiroku server listening on http://${HOST}:${PORT}`);
  });

  if (process.env.NODE_ENV !== 'production') {
    viteServerPromise = import('vite').then(({ createServer: createViteServer }) =>
      createViteServer({
        server: {
          middlewareMode: true,
          hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
        },
        appType: 'spa',
      }),
    );
    viteServerPromise.catch((err) => {
      console.error('Failed to initialize Vite dev middleware:', err);
    });
  }
}

startServer().catch((err) => {
  console.error('Failed to start Gijiroku server:', err);
  process.exit(1);
});
