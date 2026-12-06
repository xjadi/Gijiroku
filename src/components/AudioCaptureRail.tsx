import { useEffect, useRef, useState } from 'react';
import {
  Mic,
  Square,
  Pause,
  Play,
  Upload,
  Trash2,
  FileAudio,
  RefreshCw,
  AlertCircle,
} from 'lucide-react';
import type { AudioAsset, CaptureMode, ProcessingPhase } from '../types';
import { formatDuration, formatFileSize } from '../utils/markdown';
import { LiveWaveform } from './LiveWaveform';

const MAX_UPLOAD_BYTES = 80 * 1024 * 1024;
const ACCEPTED_EXTENSIONS = ['.mp3', '.wav', '.m4a', '.webm', '.ogg', '.flac', '.aac', '.mp4'];

interface AudioCaptureRailProps {
  captureMode: CaptureMode;
  onCaptureModeChange: (mode: CaptureMode) => void;
  phase: ProcessingPhase;
  audioAsset: AudioAsset | null;
  recordingSeconds: number;
  analyser: AnalyserNode | null;
  autoTranscribe: boolean;
  onAutoTranscribeChange: (value: boolean) => void;
  meetingTitleInput: string;
  onMeetingTitleInputChange: (value: string) => void;
  attendeesInput: string;
  onAttendeesInputChange: (value: string) => void;
  onStartRecording: () => void;
  onPauseRecording: () => void;
  onResumeRecording: () => void;
  onStopRecording: () => void;
  onAudioFileSelected: (file: File) => void;
  onClearAudioOnly: () => void;
  onProcessAudio: () => void;
  hasGeneratedMinutes: boolean;
  recorderError: string | null;
}

export function AudioCaptureRail({
  captureMode,
  onCaptureModeChange,
  phase,
  audioAsset,
  recordingSeconds,
  analyser,
  autoTranscribe,
  onAutoTranscribeChange,
  meetingTitleInput,
  onMeetingTitleInputChange,
  attendeesInput,
  onAttendeesInputChange,
  onStartRecording,
  onPauseRecording,
  onResumeRecording,
  onStopRecording,
  onAudioFileSelected,
  onClearAudioOnly,
  onProcessAudio,
  hasGeneratedMinutes,
  recorderError,
}: AudioCaptureRailProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);

  const [isDragging, setIsDragging] = useState(false);
  const [uploadValidationError, setUploadValidationError] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [loadedDuration, setLoadedDuration] = useState(0);

  const isRecording = phase === 'recording';
  const isPaused = phase === 'paused';
  const isActiveRecording = isRecording || isPaused;
  const isProcessing = phase === 'transcribing' || phase === 'summarizing';

  useEffect(() => {
    setIsPlaying(false);
    setCurrentTime(0);
    setLoadedDuration(audioAsset?.durationSeconds ?? 0);
  }, [audioAsset?.url, audioAsset?.durationSeconds]);

  const validateAndAcceptFile = (file: File | undefined) => {
    setUploadValidationError(null);
    if (!file) return;

    const lowerName = file.name.toLowerCase();
    const hasAcceptedExt = ACCEPTED_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
    const isAudioMime = file.type.startsWith('audio/') || file.type === 'video/webm';

    if (!isAudioMime && !hasAcceptedExt) {
      setUploadValidationError(
        'Unsupported file type. Please choose an MP3, WAV, M4A, WebM, OGG, or FLAC audio file.',
      );
      return;
    }

    if (file.size > MAX_UPLOAD_BYTES) {
      setUploadValidationError(
        `File is ${formatFileSize(file.size)}, which exceeds the 80 MB limit.`,
      );
      return;
    }

    onAudioFileSelected(file);
  };

  const handleTogglePlayback = () => {
    const el = audioElRef.current;
    if (!el) return;
    if (isPlaying) {
      el.pause();
    } else {
      void el.play();
    }
  };

  const handleSeek = (nextTime: number) => {
    const el = audioElRef.current;
    if (!el) return;
    el.currentTime = nextTime;
    setCurrentTime(nextTime);
  };

  const effectiveDuration =
    Number.isFinite(loadedDuration) && loadedDuration > 0
      ? loadedDuration
      : audioAsset?.durationSeconds ?? 0;

  return (
    <aside className="w-full lg:w-[370px] xl:w-[396px] shrink-0">
      <div className="bg-paper border border-rule rounded-xl p-6 space-y-6 lg:sticky lg:top-24">
        {/* Rail Title & Mode Switch */}
        <div className="space-y-4">
          <div>
            <h1 className="font-display text-2xl font-medium tracking-tight text-ink">
              Meeting Capture
            </h1>
            <p className="mt-1 text-sm text-ink-muted">
              Record live audio or upload a meeting file. Thai, English, and multilingual speech are detected automatically.
            </p>
          </div>

          <div
            role="tablist"
            aria-label="Audio input mode"
            className="grid grid-cols-2 gap-1 p-1 bg-paper-muted rounded-lg"
          >
            <button
              type="button"
              role="tab"
              aria-selected={captureMode === 'record'}
              disabled={isActiveRecording || isProcessing}
              onClick={() => {
                setUploadValidationError(null);
                onCaptureModeChange('record');
              }}
              className={`inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 ${
                captureMode === 'record'
                  ? 'bg-paper text-ink shadow-xs'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              <Mic className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Record Live</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={captureMode === 'upload'}
              disabled={isActiveRecording || isProcessing}
              onClick={() => {
                setUploadValidationError(null);
                onCaptureModeChange('upload');
              }}
              className={`inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 ${
                captureMode === 'upload'
                  ? 'bg-paper text-ink shadow-xs'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              <Upload className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Upload Audio</span>
            </button>
          </div>
        </div>

        <hr className="border-rule" />

        {/* Capture Surface */}
        {captureMode === 'record' ? (
          <div className="space-y-4">
            <div className="flex items-baseline justify-between">
              <span className="text-xs font-medium text-ink-muted">
                {isRecording
                  ? 'Recording in progress'
                  : isPaused
                    ? 'Recording paused'
                    : 'Microphone ready'}
              </span>
              <span className="font-mono-tabular text-2xl font-medium text-ink">
                {formatDuration(recordingSeconds)}
              </span>
            </div>

            <div className="py-2 px-3 bg-washi/70 border border-rule rounded-lg">
              <LiveWaveform
                analyser={analyser}
                isRecording={isRecording}
                isPaused={isPaused}
              />
            </div>

            {!isActiveRecording ? (
              <button
                type="button"
                disabled={isProcessing}
                onClick={onStartRecording}
                className="w-full min-h-[44px] inline-flex items-center justify-center gap-2.5 px-5 py-2.5 text-sm font-medium text-paper bg-shu hover:bg-shu-hover rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap cursor-pointer"
              >
                <Mic className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{audioAsset ? 'Record New Audio' : 'Start Recording'}</span>
              </button>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={isPaused ? onResumeRecording : onPauseRecording}
                  className="min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-ink bg-paper hover:bg-paper-muted border border-rule-strong rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                >
                  {isPaused ? (
                    <>
                      <Play className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>Resume</span>
                    </>
                  ) : (
                    <>
                      <Pause className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>Pause</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={onStopRecording}
                  className="min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-paper bg-shu hover:bg-shu-hover rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5 fill-current shrink-0" aria-hidden="true" />
                  <span>{autoTranscribe ? 'Stop & Transcribe' : 'Stop'}</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <input
              ref={fileInputRef}
              type="file"
              accept="audio/*,.mp3,.wav,.m4a,.webm,.ogg,.flac,.aac"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                validateAndAcceptFile(file);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              disabled={isProcessing}
              onClick={() => fileInputRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                if (!isProcessing) setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                if (isProcessing) return;
                const file = e.dataTransfer.files?.[0];
                validateAndAcceptFile(file);
              }}
              className={`w-full px-5 py-8 border border-dashed rounded-lg text-center transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                isDragging
                  ? 'border-shu bg-shu-soft/60'
                  : 'border-rule-strong bg-washi/50 hover:bg-washi'
              }`}
            >
              <Upload
                className="w-5 h-5 mx-auto text-ink-secondary mb-2.5"
                aria-hidden="true"
              />
              <p className="text-sm font-medium text-ink">
                Drop an audio file or click to browse
              </p>
              <p className="mt-1 text-xs text-ink-muted">
                MP3, WAV, M4A, WebM, OGG, FLAC · up to 80 MB
              </p>
            </button>
          </div>
        )}

        {/* Inline Recorder / Upload Errors */}
        {(recorderError || uploadValidationError) && (
          <div
            role="alert"
            className="flex items-start gap-2.5 p-3.5 text-xs text-shu bg-shu-soft border border-shu/25 rounded-lg"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{uploadValidationError || recorderError}</span>
          </div>
        )}

        {/* Audio Review Strip */}
        {audioAsset && !isActiveRecording && (
          <>
            <hr className="border-rule" />
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-sm font-medium text-ink">
                    <FileAudio className="w-4 h-4 text-ink-muted shrink-0" aria-hidden="true" />
                    <span className="truncate">{audioAsset.filename}</span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-xs text-ink-muted tabular-nums">
                    <span>{audioAsset.source === 'recording' ? 'Recorded' : 'Uploaded'}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatFileSize(audioAsset.sizeBytes)}</span>
                    {effectiveDuration > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-tabular">
                          {formatDuration(effectiveDuration)}
                        </span>
                      </>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={onClearAudioOnly}
                  title="Clear audio clip"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-ink-muted hover:text-shu rounded-md transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Clear Audio</span>
                </button>
              </div>

              <audio
                ref={audioElRef}
                src={audioAsset.url}
                preload="metadata"
                onPlay={() => setIsPlaying(true)}
                onPause={() => setIsPlaying(false)}
                onEnded={() => setIsPlaying(false)}
                onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
                onLoadedMetadata={(e) => {
                  const d = e.currentTarget.duration;
                  if (Number.isFinite(d) && d > 0) {
                    setLoadedDuration(d);
                  }
                }}
              />

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={handleTogglePlayback}
                  aria-label={isPlaying ? 'Pause audio playback' : 'Play audio playback'}
                  className="w-9 h-9 inline-flex items-center justify-center rounded-lg border border-rule-strong bg-washi/80 hover:bg-paper-muted text-ink shrink-0 transition-colors cursor-pointer"
                >
                  {isPlaying ? (
                    <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <Play className="w-3.5 h-3.5 ml-0.5" aria-hidden="true" />
                  )}
                </button>
                <div className="flex-1 min-w-0 space-y-1">
                  <input
                    type="range"
                    aria-label="Audio playback position"
                    min={0}
                    max={effectiveDuration > 0 ? effectiveDuration : 1}
                    step={0.1}
                    value={Math.min(currentTime, effectiveDuration || 1)}
                    onChange={(e) => handleSeek(Number(e.target.value))}
                    className="w-full accent-shu h-1.5 cursor-pointer"
                  />
                  <div className="flex items-center justify-between text-[11px] font-mono-tabular text-ink-muted">
                    <span>{formatDuration(currentTime)}</span>
                    <span>{formatDuration(effectiveDuration)}</span>
                  </div>
                </div>
              </div>
            </div>
          </>
        )}

        <hr className="border-rule" />

        {/* Meeting Context & Auto-Transcribe Option */}
        <div className="space-y-4">
          <div>
            <label
              htmlFor="meeting-title-input"
              className="block text-xs font-medium text-ink-secondary mb-1.5"
            >
              Meeting Title <span className="text-ink-muted font-normal">(optional)</span>
            </label>
            <input
              id="meeting-title-input"
              type="text"
              value={meetingTitleInput}
              onChange={(e) => onMeetingTitleInputChange(e.target.value)}
              placeholder="Auto-titled from discussion if left blank"
              className="w-full px-3 py-2 text-sm text-ink bg-washi/50 border border-rule rounded-lg placeholder:text-ink-muted/70 focus:bg-paper transition-colors"
            />
          </div>

          <div>
            <label
              htmlFor="meeting-attendees-input"
              className="block text-xs font-medium text-ink-secondary mb-1.5"
            >
              Attendees <span className="text-ink-muted font-normal">(optional)</span>
            </label>
            <input
              id="meeting-attendees-input"
              type="text"
              value={attendeesInput}
              onChange={(e) => onAttendeesInputChange(e.target.value)}
              placeholder="e.g. Pim, Kenji, Alex"
              className="w-full px-3 py-2 text-sm text-ink bg-washi/50 border border-rule rounded-lg placeholder:text-ink-muted/70 focus:bg-paper transition-colors"
            />
          </div>

          <label className="flex items-center justify-between gap-3 pt-1 cursor-pointer select-none">
            <span className="text-xs text-ink-secondary">
              Auto-transcribe when recording stops or file drops
            </span>
            <input
              type="checkbox"
              checked={autoTranscribe}
              onChange={(e) => onAutoTranscribeChange(e.target.checked)}
              className="w-4 h-4 accent-shu rounded cursor-pointer shrink-0"
            />
          </label>

          {audioAsset && !isActiveRecording && (
            <button
              type="button"
              disabled={isProcessing}
              onClick={onProcessAudio}
              className={`w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                hasGeneratedMinutes
                  ? 'text-ink bg-paper hover:bg-paper-muted border border-rule-strong'
                  : 'text-paper bg-ink hover:bg-ink-secondary'
              }`}
            >
              <RefreshCw
                className={`w-4 h-4 shrink-0 ${isProcessing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>
                {isProcessing
                  ? phase === 'transcribing'
                    ? 'Transcribing audio...'
                    : 'Generating minutes...'
                  : hasGeneratedMinutes
                    ? 'Re-transcribe Audio'
                    : 'Transcribe & Generate Minutes'}
              </span>
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
