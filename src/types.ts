export type CaptureMode = 'record' | 'upload';

export type ProcessingPhase =
  | 'idle'
  | 'recording'
  | 'paused'
  | 'transcribing'
  | 'summarizing'
  | 'ready'
  | 'error';

export type SheetViewMode = 'editorial' | 'markdown';

export interface AudioAsset {
  source: 'recording' | 'upload';
  blob: Blob;
  url: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  durationSeconds: number;
}

export interface KeyDecision {
  id: string;
  summary: string;
  rationale: string;
}

export interface ActionItem {
  id: string;
  task: string;
  owner: string;
  dueDate: string;
  completed: boolean;
}

export interface TranscriptSegment {
  speaker: string;
  timestamp: string;
  text: string;
}

export interface MeetingMinutes {
  title: string;
  dateISO: string;
  attendees: string;
  durationSeconds: number;
  detectedLanguages: string[];
  executiveSummary: string;
  keyHighlights: string[];
  keyDecisions: KeyDecision[];
  actionItems: ActionItem[];
  rawTranscript: string;
  transcriptSegments: TranscriptSegment[];
}
