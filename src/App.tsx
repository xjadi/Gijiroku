import { useCallback, useEffect, useRef, useState } from 'react';
import { TopBar } from './components/TopBar';
import { AudioCaptureRail } from './components/AudioCaptureRail';
import { MinutesSheet } from './components/MinutesSheet';
import type {
  AudioAsset,
  CaptureMode,
  MeetingMinutes,
  ProcessingPhase,
  SheetViewMode,
} from './types';

const STORAGE_KEY = 'gijiroku_active_minutes_v1';
const CHUNKED_THRESHOLD_BYTES = 8 * 1024 * 1024; // Switch to chunked upload above 8 MB
const UPLOAD_CHUNK_BYTES = 6 * 1024 * 1024; // 6 MB per chunk (safe under proxy 32 MB cap)

async function parseErrorResponse(res: Response, fallback: string): Promise<string> {
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (data?.error) return data.error;
  } else {
    const text = (await res.text().catch(() => '')).trim();
    if (text && !text.startsWith('<')) {
      return text.slice(0, 220);
    }
  }
  return `${fallback} (HTTP ${res.status})`;
}

function todayISODate(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getPreferredRecorderMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

function probeAudioDuration(url: string): Promise<number> {
  return new Promise((resolve) => {
    const audio = new Audio();
    audio.preload = 'metadata';
    const cleanup = () => {
      audio.src = '';
    };
    audio.onloadedmetadata = () => {
      const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
      cleanup();
      resolve(dur);
    };
    audio.onerror = () => {
      cleanup();
      resolve(0);
    };
    audio.src = url;
  });
}

function loadSavedMinutes(): MeetingMinutes | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as MeetingMinutes;
    if (!parsed || typeof parsed.title !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

export default function App() {
  const [captureMode, setCaptureMode] = useState<CaptureMode>('record');
  const [phase, setPhase] = useState<ProcessingPhase>(() =>
    loadSavedMinutes() ? 'ready' : 'idle',
  );
  const [audioAsset, setAudioAsset] = useState<AudioAsset | null>(null);
  const [minutes, setMinutes] = useState<MeetingMinutes | null>(() => loadSavedMinutes());
  const [liveTranscript, setLiveTranscript] = useState<string>('');
  const [sheetView, setSheetView] = useState<SheetViewMode>('editorial');

  const [meetingTitleInput, setMeetingTitleInput] = useState<string>('');
  const [attendeesInput, setAttendeesInput] = useState<string>('');
  const [autoTranscribe, setAutoTranscribe] = useState<boolean>(true);

  const [recordingSeconds, setRecordingSeconds] = useState<number>(0);
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
  const [recorderError, setRecorderError] = useState<string | null>(null);
  const [pipelineError, setPipelineError] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);

  // Recording runtime refs
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const timerRef = useRef<number | null>(null);
  const recordingSecondsRef = useRef<number>(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const autoTranscribeRef = useRef<boolean>(autoTranscribe);
  const meetingTitleRef = useRef<string>(meetingTitleInput);
  const attendeesRef = useRef<string>(attendeesInput);
  const discardOnStopRef = useRef<boolean>(false);

  useEffect(() => {
    autoTranscribeRef.current = autoTranscribe;
  }, [autoTranscribe]);

  useEffect(() => {
    meetingTitleRef.current = meetingTitleInput;
  }, [meetingTitleInput]);

  useEffect(() => {
    attendeesRef.current = attendeesInput;
  }, [attendeesInput]);

  // Persist generated minutes locally so accidental reloads preserve work
  useEffect(() => {
    try {
      if (minutes) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(minutes));
      } else {
        localStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      // Ignore storage quota errors
    }
  }, [minutes]);

  const stopTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const releaseMediaResources = useCallback(() => {
    stopTimer();
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
    if (audioContextRef.current) {
      void audioContextRef.current.close();
      audioContextRef.current = null;
    }
    setAnalyser(null);
  }, [stopTimer]);

  const revokeCurrentAudioUrl = useCallback(() => {
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      releaseMediaResources();
      revokeCurrentAudioUrl();
    };
  }, [releaseMediaResources, revokeCurrentAudioUrl]);

  const summarizeTranscript = useCallback(
    async (
      transcriptText: string,
      durationSeconds: number,
      signal?: AbortSignal,
    ) => {
      setPhase('summarizing');
      setPipelineError(null);

      const response = await fetch('/api/summarize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          transcript: transcriptText,
          meetingTitle: meetingTitleRef.current,
          attendees: attendeesRef.current,
          durationSeconds,
        }),
        signal,
      });

      const payload = (await response.json().catch(() => ({}))) as {
        error?: string;
        title?: string;
        detectedLanguages?: string[];
        suggestedAttendees?: string;
        executiveSummary?: string;
        keyHighlights?: string[];
        keyDecisions?: MeetingMinutes['keyDecisions'];
        actionItems?: MeetingMinutes['actionItems'];
        transcriptSegments?: MeetingMinutes['transcriptSegments'];
      };

      if (!response.ok) {
        throw new Error(payload.error || 'Failed to generate meeting minutes.');
      }

      const nextMinutes: MeetingMinutes = {
        title: payload.title || meetingTitleRef.current || 'Untitled Meeting',
        dateISO: todayISODate(),
        attendees: payload.suggestedAttendees ?? attendeesRef.current,
        durationSeconds,
        detectedLanguages: payload.detectedLanguages ?? ['Auto-detected'],
        executiveSummary: payload.executiveSummary ?? '',
        keyHighlights: payload.keyHighlights ?? [],
        keyDecisions: payload.keyDecisions ?? [],
        actionItems: payload.actionItems ?? [],
        rawTranscript: transcriptText,
        transcriptSegments: payload.transcriptSegments ?? [],
      };

      setMinutes(nextMinutes);
      setLiveTranscript('');
      setPhase('ready');
    },
    [],
  );

  const runFullPipeline = useCallback(
    async (asset: AudioAsset) => {
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setPipelineError(null);
      setRecorderError(null);
      setLiveTranscript('');
      setUploadProgress(null);
      setSheetView('editorial');
      setPhase('transcribing');

      try {
        let transcriptText = '';

        if (asset.blob.size > CHUNKED_THRESHOLD_BYTES) {
          setUploadProgress(0);

          const initRes = await fetch('/api/uploads/init', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              filename: asset.filename,
              mimeType: asset.mimeType,
              totalBytes: asset.blob.size,
            }),
            signal: controller.signal,
          });

          if (!initRes.ok) {
            throw new Error(
              await parseErrorResponse(initRes, 'Unable to initialize audio upload'),
            );
          }

          const { uploadId } = (await initRes.json()) as { uploadId: string };
          let offset = 0;

          while (offset < asset.blob.size) {
            const end = Math.min(offset + UPLOAD_CHUNK_BYTES, asset.blob.size);
            const slice = asset.blob.slice(offset, end);

            const chunkRes = await fetch(`/api/uploads/${uploadId}/chunk`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/octet-stream' },
              body: slice,
              signal: controller.signal,
            });

            if (!chunkRes.ok) {
              throw new Error(
                await parseErrorResponse(chunkRes, 'Failed while uploading audio chunk'),
              );
            }

            offset = end;
            setUploadProgress(Math.round((offset / asset.blob.size) * 100));
          }

          setUploadProgress(100);

          const transcribeRes = await fetch(`/api/uploads/${uploadId}/transcribe`, {
            method: 'POST',
            signal: controller.signal,
          });

          if (!transcribeRes.ok) {
            throw new Error(
              await parseErrorResponse(transcribeRes, 'Unable to transcribe the audio recording'),
            );
          }

          const transcribePayload = (await transcribeRes.json()) as {
            transcript?: string;
          };

          if (!transcribePayload.transcript) {
            throw new Error('No speech could be transcribed from this audio.');
          }

          transcriptText = transcribePayload.transcript;
        } else {
          const formData = new FormData();
          formData.append('audio', asset.blob, asset.filename);

          const transcribeRes = await fetch('/api/transcribe', {
            method: 'POST',
            body: formData,
            signal: controller.signal,
          });

          if (!transcribeRes.ok) {
            throw new Error(
              await parseErrorResponse(transcribeRes, 'Unable to transcribe the audio recording'),
            );
          }

          const transcribePayload = (await transcribeRes.json()) as {
            transcript?: string;
          };

          if (!transcribePayload.transcript) {
            throw new Error('No speech could be transcribed from this audio.');
          }

          transcriptText = transcribePayload.transcript;
        }

        setUploadProgress(null);
        setLiveTranscript(transcriptText);

        await summarizeTranscript(transcriptText, asset.durationSeconds, controller.signal);
      } catch (err: unknown) {
        setUploadProgress(null);
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        const message =
          err instanceof Error ? err.message : 'An unexpected error occurred during processing.';
        setPipelineError(message);
        setPhase('error');
      }
    },
    [summarizeTranscript],
  );

  const handleStartRecording = useCallback(async () => {
    setRecorderError(null);
    setPipelineError(null);

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setRecorderError(
        'Your browser does not support live microphone recording. Switch to Upload Audio instead.',
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      mediaStreamRef.current = stream;

      // Setup Web Audio API analyser for live ink waveform
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const audioCtx = new AudioCtx();
      const sourceNode = audioCtx.createMediaStreamSource(stream);
      const analyserNode = audioCtx.createAnalyser();
      analyserNode.fftSize = 256;
      analyserNode.smoothingTimeConstant = 0.78;
      sourceNode.connect(analyserNode);
      audioContextRef.current = audioCtx;
      setAnalyser(analyserNode);

      const preferredMime = getPreferredRecorderMimeType();
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);

      chunksRef.current = [];
      discardOnStopRef.current = false;
      recordingSecondsRef.current = 0;
      setRecordingSeconds(0);

      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        releaseMediaResources();

        if (discardOnStopRef.current) {
          chunksRef.current = [];
          return;
        }

        const resolvedMime = recorder.mimeType || preferredMime || 'audio/webm';
        const ext = resolvedMime.includes('mp4')
          ? 'm4a'
          : resolvedMime.includes('ogg')
            ? 'ogg'
            : 'webm';
        const blob = new Blob(chunksRef.current, { type: resolvedMime });
        chunksRef.current = [];

        if (blob.size === 0) {
          setRecorderError('Recorded audio was empty. Please check your microphone and try again.');
          setPhase(minutes ? 'ready' : 'idle');
          return;
        }

        revokeCurrentAudioUrl();
        const url = URL.createObjectURL(blob);
        audioUrlRef.current = url;

        const stamp = new Date().toISOString().slice(11, 19).replace(/:/g, '-');
        const asset: AudioAsset = {
          source: 'recording',
          blob,
          url,
          filename: `meeting-${stamp}.${ext}`,
          mimeType: resolvedMime,
          sizeBytes: blob.size,
          durationSeconds: recordingSecondsRef.current,
        };

        setAudioAsset(asset);

        if (autoTranscribeRef.current) {
          void runFullPipeline(asset);
        } else {
          setPhase(minutes ? 'ready' : 'idle');
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start(250);
      setPhase('recording');

      stopTimer();
      timerRef.current = window.setInterval(() => {
        recordingSecondsRef.current += 1;
        setRecordingSeconds(recordingSecondsRef.current);
      }, 1000);
    } catch (err: unknown) {
      releaseMediaResources();
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        setRecorderError(
          'Microphone permission was denied. Allow microphone access in your browser settings or upload an audio file.',
        );
      } else if (err instanceof DOMException && err.name === 'NotFoundError') {
        setRecorderError(
          'No microphone device was detected. Connect a microphone or switch to Upload Audio.',
        );
      } else {
        setRecorderError('Unable to access your microphone. Please check device permissions.');
      }
      setPhase(minutes ? 'ready' : 'idle');
    }
  }, [minutes, releaseMediaResources, revokeCurrentAudioUrl, runFullPipeline, stopTimer]);

  const handlePauseRecording = useCallback(() => {
    const recorder = mediaRecorderRef.current;
    if (!recorder || recorder.state !== 'recording') return;
    recorder.pause();
    stopTimer();
    setPhase('paused');
  }, [stopTimer]);

  const handleResumeRecording = useCallback(() => {
    const recorder = mediaRecorderRef.current;
    if (!recorder || recorder.state !== 'paused') return;
    recorder.resume();
    stopTimer();
    timerRef.current = window.setInterval(() => {
      recordingSecondsRef.current += 1;
      setRecordingSeconds(recordingSecondsRef.current);
    }, 1000);
    setPhase('recording');
  }, [stopTimer]);

  const handleStopRecording = useCallback(() => {
    const recorder = mediaRecorderRef.current;
    if (!recorder || recorder.state === 'inactive') return;
    stopTimer();
    recorder.stop();
  }, [stopTimer]);

  const handleAudioFileSelected = useCallback(
    async (file: File) => {
      setRecorderError(null);
      setPipelineError(null);

      revokeCurrentAudioUrl();
      const url = URL.createObjectURL(file);
      audioUrlRef.current = url;

      const durationSeconds = await probeAudioDuration(url);

      const asset: AudioAsset = {
        source: 'upload',
        blob: file,
        url,
        filename: file.name,
        mimeType: file.type || 'audio/mpeg',
        sizeBytes: file.size,
        durationSeconds,
      };

      setAudioAsset(asset);

      if (autoTranscribeRef.current) {
        void runFullPipeline(asset);
      }
    },
    [revokeCurrentAudioUrl, runFullPipeline],
  );

  const handleClearAudioOnly = useCallback(() => {
    abortControllerRef.current?.abort();
    revokeCurrentAudioUrl();
    setAudioAsset(null);
    setRecordingSeconds(0);
    recordingSecondsRef.current = 0;
    setRecorderError(null);
    setPipelineError(null);
    setPhase(minutes ? 'ready' : 'idle');
  }, [minutes, revokeCurrentAudioUrl]);

  const handleClearSession = useCallback(() => {
    abortControllerRef.current?.abort();

    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      discardOnStopRef.current = true;
      recorder.stop();
    }
    releaseMediaResources();
    revokeCurrentAudioUrl();

    setAudioAsset(null);
    setMinutes(null);
    setLiveTranscript('');
    setMeetingTitleInput('');
    setAttendeesInput('');
    setRecordingSeconds(0);
    recordingSecondsRef.current = 0;
    setRecorderError(null);
    setPipelineError(null);
    setSheetView('editorial');
    setPhase('idle');

    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  }, [releaseMediaResources, revokeCurrentAudioUrl]);

  const handleRegenerateMinutes = useCallback(
    async (editedTranscript: string) => {
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setLiveTranscript(editedTranscript);
      setSheetView('editorial');

      try {
        const dur = audioAsset?.durationSeconds ?? minutes?.durationSeconds ?? 0;
        await summarizeTranscript(editedTranscript, dur, controller.signal);
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        const message =
          err instanceof Error ? err.message : 'Unable to regenerate meeting minutes.';
        setPipelineError(message);
        setPhase('error');
      }
    },
    [audioAsset?.durationSeconds, minutes?.durationSeconds, summarizeTranscript],
  );

  const handleRetry = useCallback(() => {
    if (liveTranscript) {
      void handleRegenerateMinutes(liveTranscript);
    } else if (audioAsset) {
      void runFullPipeline(audioAsset);
    }
  }, [audioAsset, handleRegenerateMinutes, liveTranscript, runFullPipeline]);

  const handleUpdateMinutes = useCallback(
    (updater: (prev: MeetingMinutes) => MeetingMinutes) => {
      setMinutes((prev) => (prev ? updater(prev) : prev));
    },
    [],
  );

  const handleNavigateSection = useCallback((sectionId: string) => {
    setSheetView('editorial');
    requestAnimationFrame(() => {
      const target = document.getElementById(sectionId);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  }, []);

  const isProcessing = phase === 'transcribing' || phase === 'summarizing';
  const hasSessionData = Boolean(audioAsset || minutes || phase === 'recording' || phase === 'paused');

  return (
    <div id="top" className="min-h-screen bg-washi text-ink flex flex-col">
      <TopBar
        hasSessionData={hasSessionData}
        isBusy={isProcessing}
        onNavigateSection={handleNavigateSection}
        onClearSession={handleClearSession}
      />

      <main className="flex-1 w-full max-w-[1440px] mx-auto px-5 sm:px-8 py-8 sm:py-10">
        <div className="flex flex-col lg:flex-row items-start gap-8 xl:gap-10">
          <AudioCaptureRail
            captureMode={captureMode}
            onCaptureModeChange={setCaptureMode}
            phase={phase}
            audioAsset={audioAsset}
            recordingSeconds={recordingSeconds}
            analyser={analyser}
            autoTranscribe={autoTranscribe}
            onAutoTranscribeChange={setAutoTranscribe}
            meetingTitleInput={meetingTitleInput}
            onMeetingTitleInputChange={setMeetingTitleInput}
            attendeesInput={attendeesInput}
            onAttendeesInputChange={setAttendeesInput}
            onStartRecording={() => {
              void handleStartRecording();
            }}
            onPauseRecording={handlePauseRecording}
            onResumeRecording={handleResumeRecording}
            onStopRecording={handleStopRecording}
            onAudioFileSelected={(file) => {
              void handleAudioFileSelected(file);
            }}
            onClearAudioOnly={handleClearAudioOnly}
            onProcessAudio={() => {
              if (audioAsset) {
                void runFullPipeline(audioAsset);
              }
            }}
            hasGeneratedMinutes={Boolean(minutes)}
            recorderError={recorderError}
          />

          <MinutesSheet
            phase={phase}
            minutes={minutes}
            liveTranscript={liveTranscript}
            uploadProgress={uploadProgress}
            sheetView={sheetView}
            onSheetViewChange={setSheetView}
            onUpdateMinutes={handleUpdateMinutes}
            onRegenerateMinutes={(text) => {
              void handleRegenerateMinutes(text);
            }}
            errorMessage={pipelineError}
            canRetry={Boolean(liveTranscript || audioAsset)}
            onRetry={handleRetry}
            onQuickStartRecord={() => {
              setCaptureMode('record');
              void handleStartRecording();
            }}
            onQuickSelectUpload={() => {
              setCaptureMode('upload');
            }}
          />
        </div>
      </main>

      <footer className="border-t border-rule mt-auto">
        <div className="max-w-[1440px] mx-auto px-5 sm:px-8 py-5 flex flex-wrap items-center justify-between gap-4 text-xs text-ink-muted">
          <span>Gijiroku · Multilingual Meeting Minutes</span>
          <span>Markdown export · Local session safety</span>
        </div>
      </footer>
    </div>
  );
}
