import { useMemo, useRef, useState } from 'react';
import {
  Copy,
  Check,
  Download,
  Plus,
  Trash2,
  Pencil,
  RefreshCw,
  Mic,
  Upload,
  AlertCircle,
  FileText,
  Code2,
  Users,
} from 'lucide-react';
import type {
  ActionItem,
  KeyDecision,
  MeetingMinutes,
  ProcessingPhase,
  SheetViewMode,
} from '../types';
import {
  buildMarkdownDocument,
  buildMarkdownFilename,
  downloadMarkdownFile,
  formatDuration,
} from '../utils/markdown';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function replaceSpeakerMentions(text: string, entries: Array<[string, string]>): string {
  if (!text || entries.length === 0) return text;
  let result = text;
  for (const [from, to] of entries) {
    const escaped = escapeRegExp(from);
    const pattern = new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`, 'g');
    result = result.replace(pattern, to);
  }
  return result;
}

interface MinutesSheetProps {
  phase: ProcessingPhase;
  minutes: MeetingMinutes | null;
  liveTranscript: string;
  uploadProgress?: number | null;
  sheetView: SheetViewMode;
  onSheetViewChange: (mode: SheetViewMode) => void;
  onUpdateMinutes: (updater: (prev: MeetingMinutes) => MeetingMinutes) => void;
  onRegenerateMinutes: (editedTranscript: string) => void;
  errorMessage: string | null;
  canRetry: boolean;
  onRetry: () => void;
  onQuickStartRecord: () => void;
  onQuickSelectUpload: () => void;
}

export function MinutesSheet({
  phase,
  minutes,
  liveTranscript,
  uploadProgress = null,
  sheetView,
  onSheetViewChange,
  onUpdateMinutes,
  onRegenerateMinutes,
  errorMessage,
  canRetry,
  onRetry,
  onQuickStartRecord,
  onQuickSelectUpload,
}: MinutesSheetProps) {
  const [copied, setCopied] = useState(false);
  const [downloadedFile, setDownloadedFile] = useState<string | null>(null);

  // Action item creation state
  const [newTask, setNewTask] = useState('');
  const [newOwner, setNewOwner] = useState('');
  const [newDueDate, setNewDueDate] = useState('');

  // Decision creation state
  const [addingDecision, setAddingDecision] = useState(false);
  const [newDecisionSummary, setNewDecisionSummary] = useState('');
  const [newDecisionRationale, setNewDecisionRationale] = useState('');

  // Transcript edit mode
  const [editingTranscript, setEditingTranscript] = useState(false);
  const [transcriptDraft, setTranscriptDraft] = useState('');

  // Speaker rename panel state
  const [renamingSpeakers, setRenamingSpeakers] = useState(false);
  const [speakerDrafts, setSpeakerDrafts] = useState<Record<string, string>>({});
  const [syncAcrossDocument, setSyncAcrossDocument] = useState(true);
  const [speakersSaved, setSpeakersSaved] = useState(false);
  const speakerInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const isTranscribing = phase === 'transcribing';
  const isSummarizing = phase === 'summarizing';
  const isProcessing = isTranscribing || isSummarizing;

  const markdownSource = useMemo(() => {
    if (!minutes) return '';
    return buildMarkdownDocument(minutes);
  }, [minutes]);

  const markdownFilename = useMemo(() => {
    if (!minutes) return 'gijiroku-minutes.md';
    return buildMarkdownFilename(minutes);
  }, [minutes]);

  const completedActionsCount = useMemo(() => {
    if (!minutes) return 0;
    return minutes.actionItems.filter((item) => item.completed).length;
  }, [minutes]);

  const detectedSpeakers = useMemo(() => {
    if (!minutes) return [] as Array<{ label: string; count: number }>;
    const counts = new Map<string, number>();

    if (minutes.transcriptSegments.length > 0) {
      for (const seg of minutes.transcriptSegments) {
        const label = seg.speaker.trim();
        if (!label) continue;
        counts.set(label, (counts.get(label) ?? 0) + 1);
      }
    } else if (minutes.rawTranscript.trim()) {
      const lines = minutes.rawTranscript.split('\n');
      for (const line of lines) {
        const match = line.match(/^(?:\[\d{1,2}:\d{2}(?::\d{2})?\]\s*)?([^:\n]{1,40}):\s+/);
        if (match && match[1]) {
          const label = match[1].trim();
          if (label) {
            counts.set(label, (counts.get(label) ?? 0) + 1);
          }
        }
      }
    }

    return Array.from(counts.entries()).map(([label, count]) => ({ label, count }));
  }, [minutes]);

  const hasPendingSpeakerChanges = useMemo(() => {
    return detectedSpeakers.some(({ label }) => {
      const next = (speakerDrafts[label] ?? '').trim();
      return next.length > 0 && next !== label;
    });
  }, [detectedSpeakers, speakerDrafts]);

  const handleOpenRenameSpeakers = (focusSpeaker?: string) => {
    const initial: Record<string, string> = {};
    for (const { label } of detectedSpeakers) {
      initial[label] = label;
    }
    setSpeakerDrafts(initial);
    setEditingTranscript(false);
    setRenamingSpeakers(true);

    if (focusSpeaker) {
      requestAnimationFrame(() => {
        const input = speakerInputRefs.current[focusSpeaker];
        if (input) {
          input.focus();
          input.select();
        }
      });
    }
  };

  const handleApplySpeakerNames = (e: React.FormEvent) => {
    e.preventDefault();
    if (!minutes) return;

    const entries = detectedSpeakers
      .map(({ label }) => [label, (speakerDrafts[label] ?? '').trim()] as [string, string])
      .filter(([from, to]) => to.length > 0 && to !== from)
      .sort((a, b) => b[0].length - a[0].length);

    if (entries.length === 0) {
      setRenamingSpeakers(false);
      return;
    }

    const exactMap = new Map<string, string>(entries);

    onUpdateMinutes((prev) => {
      const nextSegments = prev.transcriptSegments.map((seg) => {
        const trimmed = seg.speaker.trim();
        const mapped = exactMap.get(trimmed);
        return mapped ? { ...seg, speaker: mapped } : seg;
      });

      const nextRawTranscript = prev.rawTranscript
        ? replaceSpeakerMentions(prev.rawTranscript, entries)
        : prev.rawTranscript;

      if (!syncAcrossDocument) {
        return {
          ...prev,
          transcriptSegments: nextSegments,
          rawTranscript: nextRawTranscript,
        };
      }

      const nextSummary = replaceSpeakerMentions(prev.executiveSummary, entries);
      const nextHighlights = prev.keyHighlights.map((point) =>
        replaceSpeakerMentions(point, entries),
      );
      const nextDecisions = prev.keyDecisions.map((decision) => ({
        ...decision,
        summary: replaceSpeakerMentions(decision.summary, entries),
        rationale: replaceSpeakerMentions(decision.rationale, entries),
      }));
      const nextActionItems = prev.actionItems.map((item) => {
        const trimmedOwner = item.owner.trim();
        const mappedOwner =
          exactMap.get(trimmedOwner) ?? replaceSpeakerMentions(item.owner, entries);
        return {
          ...item,
          owner: mappedOwner,
          task: replaceSpeakerMentions(item.task, entries),
        };
      });

      let nextAttendees = prev.attendees.trim()
        ? replaceSpeakerMentions(prev.attendees, entries)
        : '';

      const uniqueFinalSpeakers = Array.from(
        new Set(nextSegments.map((s) => s.speaker.trim()).filter(Boolean)),
      );
      if (!nextAttendees && uniqueFinalSpeakers.length > 0) {
        nextAttendees = uniqueFinalSpeakers.join(', ');
      } else if (nextAttendees) {
        const attendeeList = nextAttendees
          .split(',')
          .map((a) => a.trim())
          .filter(Boolean);
        for (const [, newName] of entries) {
          if (!attendeeList.some((a) => a.toLowerCase() === newName.toLowerCase())) {
            attendeeList.push(newName);
          }
        }
        nextAttendees = attendeeList.join(', ');
      }

      return {
        ...prev,
        attendees: nextAttendees,
        executiveSummary: nextSummary,
        keyHighlights: nextHighlights,
        keyDecisions: nextDecisions,
        actionItems: nextActionItems,
        transcriptSegments: nextSegments,
        rawTranscript: nextRawTranscript,
      };
    });

    setRenamingSpeakers(false);
    setSpeakersSaved(true);
    setTimeout(() => setSpeakersSaved(false), 2500);
  };

  const handleCopyMarkdown = async () => {
    if (!markdownSource) return;
    try {
      await navigator.clipboard.writeText(markdownSource);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback for restricted clipboard environments
      const textarea = document.createElement('textarea');
      textarea.value = markdownSource;
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleDownloadMarkdown = () => {
    if (!minutes) return;
    const filename = downloadMarkdownFile(minutes);
    setDownloadedFile(filename);
    setTimeout(() => setDownloadedFile(null), 2600);
  };

  const handleToggleAction = (id: string) => {
    onUpdateMinutes((prev) => ({
      ...prev,
      actionItems: prev.actionItems.map((item) =>
        item.id === id ? { ...item, completed: !item.completed } : item,
      ),
    }));
  };

  const handleUpdateActionField = (
    id: string,
    field: keyof Pick<ActionItem, 'task' | 'owner' | 'dueDate'>,
    value: string,
  ) => {
    onUpdateMinutes((prev) => ({
      ...prev,
      actionItems: prev.actionItems.map((item) =>
        item.id === id ? { ...item, [field]: value } : item,
      ),
    }));
  };

  const handleDeleteAction = (id: string) => {
    onUpdateMinutes((prev) => ({
      ...prev,
      actionItems: prev.actionItems.filter((item) => item.id !== id),
    }));
  };

  const handleAddAction = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTask.trim()) return;
    const nextItem: ActionItem = {
      id: `act-${Date.now()}`,
      task: newTask.trim(),
      owner: newOwner.trim() || 'Unassigned',
      dueDate: newDueDate.trim(),
      completed: false,
    };
    onUpdateMinutes((prev) => ({
      ...prev,
      actionItems: [...prev.actionItems, nextItem],
    }));
    setNewTask('');
    setNewOwner('');
    setNewDueDate('');
  };

  const handleAddDecision = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDecisionSummary.trim()) return;
    const nextDecision: KeyDecision = {
      id: `dec-${Date.now()}`,
      summary: newDecisionSummary.trim(),
      rationale: newDecisionRationale.trim(),
    };
    onUpdateMinutes((prev) => ({
      ...prev,
      keyDecisions: [...prev.keyDecisions, nextDecision],
    }));
    setNewDecisionSummary('');
    setNewDecisionRationale('');
    setAddingDecision(false);
  };

  const handleDeleteDecision = (id: string) => {
    onUpdateMinutes((prev) => ({
      ...prev,
      keyDecisions: prev.keyDecisions.filter((d) => d.id !== id),
    }));
  };

  const handleStartEditTranscript = () => {
    if (!minutes) return;
    const currentText =
      minutes.rawTranscript.trim() ||
      minutes.transcriptSegments
        .map((s) => `${s.timestamp ? `[${s.timestamp}] ` : ''}${s.speaker}: ${s.text}`)
        .join('\n');
    setTranscriptDraft(currentText);
    setEditingTranscript(true);
  };

  const handleCommitTranscriptRegenerate = () => {
    if (!transcriptDraft.trim()) return;
    setEditingTranscript(false);
    onRegenerateMinutes(transcriptDraft.trim());
  };

  return (
    <section aria-label="Meeting minutes document" className="flex-1 min-w-0">
      <div className="bg-paper border border-rule rounded-xl overflow-hidden">
        {/* Document Sheet Toolbar */}
        <div className="px-6 sm:px-9 py-4 border-b border-rule flex flex-wrap items-center justify-between gap-4">
          <div
            role="tablist"
            aria-label="Document view mode"
            className="inline-flex items-center gap-1 p-1 bg-paper-muted rounded-lg"
          >
            <button
              type="button"
              role="tab"
              aria-selected={sheetView === 'editorial'}
              onClick={() => onSheetViewChange('editorial')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                sheetView === 'editorial'
                  ? 'bg-paper text-ink shadow-xs'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              <FileText className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Editorial</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sheetView === 'markdown'}
              disabled={!minutes}
              onClick={() => onSheetViewChange('markdown')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                sheetView === 'markdown'
                  ? 'bg-paper text-ink shadow-xs'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              <Code2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Markdown</span>
            </button>
          </div>

          <div className="flex items-center gap-2.5">
            {downloadedFile && (
              <span className="hidden sm:inline text-xs text-moss font-medium">
                Saved {downloadedFile}
              </span>
            )}
            <button
              type="button"
              disabled={!minutes || isProcessing}
              onClick={handleCopyMarkdown}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-ink bg-paper hover:bg-paper-muted border border-rule-strong rounded-lg transition-colors disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-moss shrink-0" aria-hidden="true" />
                  <span className="text-moss">Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Copy Markdown</span>
                </>
              )}
            </button>
            <button
              type="button"
              disabled={!minutes || isProcessing}
              onClick={handleDownloadMarkdown}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-paper bg-shu hover:bg-shu-hover rounded-lg transition-colors disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Download .md</span>
            </button>
          </div>
        </div>

        {/* Inline Error Recovery Banner */}
        {errorMessage && (
          <div
            role="alert"
            className="mx-6 sm:mx-9 mt-6 p-4 bg-shu-soft border border-shu/25 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="flex items-start gap-2.5 text-sm text-shu">
              <AlertCircle className="w-4 h-4 shrink-0 mt-1" aria-hidden="true" />
              <span>{errorMessage}</span>
            </div>
            {canRetry && (
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-paper bg-shu hover:bg-shu-hover rounded-md transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Retry</span>
              </button>
            )}
          </div>
        )}

        {/* Stage-by-Stage Processing View */}
        {isProcessing && (
          <div className="p-6 sm:p-10 space-y-8">
            <div className="space-y-4">
              <p className="text-xs font-medium text-ink-muted">
                Processing session
              </p>
              <div className="grid sm:grid-cols-2 gap-4">
                <div className="py-3.5 px-4 border border-rule rounded-lg bg-washi/50">
                  <div className="flex items-center justify-between gap-2 text-sm font-medium text-ink">
                    <span>01. Transcribing meeting audio</span>
                    <span className="text-xs font-mono-tabular text-ink-muted">
                      {isTranscribing
                        ? uploadProgress !== null && uploadProgress < 100
                          ? `Uploading ${uploadProgress}%`
                          : 'In progress'
                        : 'Complete'}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-ink-muted">
                    {isTranscribing && uploadProgress !== null && uploadProgress < 100
                      ? 'Streaming large audio file securely in chunks before transcription.'
                      : 'Detecting Thai, English, and multilingual speakers verbatim.'}
                  </p>
                </div>

                <div className="py-3.5 px-4 border border-rule rounded-lg bg-washi/50">
                  <div className="flex items-center justify-between gap-2 text-sm font-medium text-ink">
                    <span>02. Synthesizing minutes</span>
                    <span className="text-xs font-mono-tabular text-ink-muted">
                      {isSummarizing ? 'In progress' : 'Waiting'}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-ink-muted">
                    Structuring executive summary, decisions, and action items.
                  </p>
                </div>
              </div>
            </div>

            {/* Editorial Skeleton Lines */}
            <div className="space-y-4 pt-2" aria-hidden="true">
              <div className="h-7 w-2/3 bg-paper-muted rounded animate-pulse" />
              <div className="h-3.5 w-1/3 bg-paper-muted/80 rounded animate-pulse" />
              <div className="pt-4 space-y-2.5">
                <div className="h-4 w-full bg-paper-muted/75 rounded animate-pulse" />
                <div className="h-4 w-11/12 bg-paper-muted/75 rounded animate-pulse" />
                <div className="h-4 w-4/5 bg-paper-muted/75 rounded animate-pulse" />
              </div>
            </div>

            {/* Live Stage-1 Transcript Preview While Summarizing */}
            {liveTranscript && (
              <div className="pt-6 border-t border-rule space-y-3">
                <h2 className="font-display text-lg font-medium text-ink">
                  Captured Transcript
                </h2>
                <div className="max-h-72 overflow-y-auto text-sm text-ink-secondary leading-relaxed whitespace-pre-wrap pr-2">
                  {liveTranscript}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Calm Empty State */}
        {!isProcessing && !minutes && (
          <div className="px-6 sm:px-12 py-14 sm:py-20 max-w-2xl">
            <p className="text-xs font-medium text-ink-muted">
              Editorial Meeting Minutes
            </p>
            <h2 className="mt-3 font-display text-3xl sm:text-4xl font-medium tracking-tight text-ink leading-tight [text-wrap:balance]">
              Record or drop meeting audio to compose structured minutes.
            </h2>
            <p className="mt-4 text-[15px] text-ink-secondary leading-relaxed">
              Gijiroku automatically transcribes spoken Thai, English, and multilingual meetings, distills key decisions and action items, and prepares a clean Markdown document ready to download or copy.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={onQuickStartRecord}
                className="min-h-[44px] inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-paper bg-shu hover:bg-shu-hover rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                <Mic className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Start Recording</span>
              </button>
              <button
                type="button"
                onClick={onQuickSelectUpload}
                className="min-h-[44px] inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-ink bg-paper hover:bg-paper-muted border border-rule-strong rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                <Upload className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Upload Audio File</span>
              </button>
            </div>

            <hr className="my-10 border-rule" />

            <div className="grid sm:grid-cols-2 gap-x-10 gap-y-6">
              <div>
                <h3 className="text-sm font-semibold text-ink">
                  01. Executive Summary
                </h3>
                <p className="mt-1 text-sm text-ink-muted">
                  A concise overview and topic highlights matching the language spoken in your meeting.
                </p>
              </div>
              <div>
                <h3 className="text-sm font-semibold text-ink">
                  02. Key Decisions
                </h3>
                <p className="mt-1 text-sm text-ink-muted">
                  Agreed outcomes separated from general discussion, with brief context for each choice.
                </p>
              </div>
              <div>
                <h3 className="text-sm font-semibold text-ink">
                  03. Action Items
                </h3>
                <p className="mt-1 text-sm text-ink-muted">
                  Interactive checklist with owners and due dates—editable inline and synced to Markdown.
                </p>
              </div>
              <div>
                <h3 className="text-sm font-semibold text-ink">
                  04. Full Transcript
                </h3>
                <p className="mt-1 text-sm text-ink-muted">
                  Verbatim multilingual record with speaker turns, timestamps, and one-click re-synthesis.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Populated Document: Editorial View vs. Markdown Source View */}
        {!isProcessing && minutes && sheetView === 'markdown' && (
          <div className="p-6 sm:p-10 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
              <span className="font-mono-tabular">{markdownFilename}</span>
              <span className="tabular-nums">
                {markdownSource.split('\n').length} lines · {markdownSource.length.toLocaleString()} chars
              </span>
            </div>
            <pre className="p-5 sm:p-6 bg-washi/70 border border-rule rounded-lg font-mono text-[13px] leading-relaxed text-ink overflow-x-auto whitespace-pre-wrap break-words">
              {markdownSource}
            </pre>
          </div>
        )}

        {!isProcessing && minutes && sheetView === 'editorial' && (
          <article className="px-6 sm:px-12 py-8 sm:py-11 space-y-10">
            {/* Document Masthead */}
            <header className="space-y-4 pb-8 border-b border-rule">
              <input
                type="text"
                aria-label="Meeting title"
                value={minutes.title}
                onChange={(e) =>
                  onUpdateMinutes((prev) => ({ ...prev, title: e.target.value }))
                }
                placeholder="Untitled Meeting"
                className="w-full font-display text-3xl sm:text-4xl font-medium tracking-tight text-ink bg-transparent border-b border-transparent hover:border-rule focus:border-shu pb-1 transition-colors"
              />

              {/* Unboxed Zero-Pill Metadata Line */}
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs text-ink-muted tabular-nums">
                <input
                  type="date"
                  aria-label="Meeting date"
                  value={minutes.dateISO}
                  onChange={(e) =>
                    onUpdateMinutes((prev) => ({ ...prev, dateISO: e.target.value }))
                  }
                  className="bg-transparent text-ink-secondary font-mono-tabular cursor-pointer hover:text-ink"
                />
                {minutes.durationSeconds > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-tabular">
                      {formatDuration(minutes.durationSeconds)}
                    </span>
                  </>
                )}
                {minutes.detectedLanguages.length > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{minutes.detectedLanguages.join(' / ')}</span>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <span>
                  {completedActionsCount} of {minutes.actionItems.length} action{' '}
                  {minutes.actionItems.length === 1 ? 'item' : 'items'} done
                </span>
              </div>

              <div className="flex items-center gap-2 text-sm">
                <span className="text-xs font-medium text-ink-muted shrink-0">
                  Attendees:
                </span>
                <input
                  type="text"
                  aria-label="Meeting attendees"
                  value={minutes.attendees}
                  onChange={(e) =>
                    onUpdateMinutes((prev) => ({ ...prev, attendees: e.target.value }))
                  }
                  placeholder="Add attendee names..."
                  className="flex-1 min-w-0 text-sm text-ink-secondary bg-transparent border-b border-transparent hover:border-rule focus:border-shu py-0.5 transition-colors placeholder:text-ink-muted/60"
                />
              </div>
            </header>

            {/* 01. Executive Summary */}
            <section id="summary" className="scroll-mt-24 space-y-4">
              <h2 className="font-display text-xl font-medium text-ink">
                01. Executive Summary
              </h2>
              <textarea
                aria-label="Executive summary"
                rows={Math.max(3, Math.ceil((minutes.executiveSummary.length || 120) / 95))}
                value={minutes.executiveSummary}
                onChange={(e) =>
                  onUpdateMinutes((prev) => ({
                    ...prev,
                    executiveSummary: e.target.value,
                  }))
                }
                className="w-full text-[15px] leading-[1.75] text-ink-secondary bg-transparent border border-transparent hover:border-rule focus:border-rule-strong focus:bg-washi/40 rounded-lg p-2 -mx-2 resize-y transition-colors"
              />

              {minutes.keyHighlights.length > 0 && (
                <div className="pt-2 space-y-2.5">
                  <h3 className="text-xs font-semibold text-ink-muted">
                    Key Discussion Points
                  </h3>
                  <ul className="space-y-2 text-[15px] leading-relaxed text-ink-secondary">
                    {minutes.keyHighlights.map((point, index) => (
                      <li key={`${index}-${point.slice(0, 12)}`} className="flex items-baseline gap-3">
                        <span className="font-mono-tabular text-xs text-ink-muted shrink-0">
                          —
                        </span>
                        <span>{point}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>

            <hr className="border-rule" />

            {/* 02. Key Decisions */}
            <section id="decisions" className="scroll-mt-24 space-y-5">
              <div className="flex items-center justify-between gap-4">
                <h2 className="font-display text-xl font-medium text-ink">
                  02. Key Decisions
                </h2>
                <button
                  type="button"
                  onClick={() => setAddingDecision((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-secondary hover:text-ink transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{addingDecision ? 'Close' : 'Add Decision'}</span>
                </button>
              </div>

              {minutes.keyDecisions.length > 0 ? (
                <ol className="divide-y divide-rule">
                  {minutes.keyDecisions.map((decision, idx) => (
                    <li
                      key={decision.id}
                      className="py-4 first:pt-0 last:pb-0 flex items-start gap-4 group"
                    >
                      <span className="font-mono-tabular text-xs text-ink-muted pt-1 shrink-0">
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      <div className="flex-1 min-w-0 space-y-1">
                        <p className="text-[15px] font-medium text-ink leading-relaxed">
                          {decision.summary}
                        </p>
                        {decision.rationale && (
                          <p className="text-sm text-ink-muted leading-relaxed">
                            {decision.rationale}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDeleteDecision(decision.id)}
                        aria-label={`Remove decision ${idx + 1}`}
                        className="p-1.5 text-ink-muted/60 hover:text-shu opacity-70 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 transition-opacity cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="text-sm text-ink-muted">
                  No explicit decisions were recorded during this meeting.
                </p>
              )}

              {addingDecision && (
                <form
                  onSubmit={handleAddDecision}
                  className="p-4 bg-washi/60 border border-rule rounded-lg space-y-3"
                >
                  <input
                    type="text"
                    value={newDecisionSummary}
                    onChange={(e) => setNewDecisionSummary(e.target.value)}
                    placeholder="Decision statement"
                    className="w-full px-3 py-2 text-sm text-ink bg-paper border border-rule rounded-md"
                  />
                  <input
                    type="text"
                    value={newDecisionRationale}
                    onChange={(e) => setNewDecisionRationale(e.target.value)}
                    placeholder="Brief rationale or context (optional)"
                    className="w-full px-3 py-2 text-sm text-ink bg-paper border border-rule rounded-md"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setAddingDecision(false)}
                      className="px-3 py-1.5 text-xs font-medium text-ink-muted hover:text-ink cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={!newDecisionSummary.trim()}
                      className="px-3.5 py-1.5 text-xs font-medium text-paper bg-ink hover:bg-ink-secondary rounded-md disabled:opacity-45 cursor-pointer"
                    >
                      Save Decision
                    </button>
                  </div>
                </form>
              )}
            </section>

            <hr className="border-rule" />

            {/* 03. Action Items */}
            <section id="action-items" className="scroll-mt-24 space-y-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="font-display text-xl font-medium text-ink">
                  03. Action Items
                </h2>
                <span className="text-xs font-mono-tabular text-ink-muted">
                  {completedActionsCount}/{minutes.actionItems.length} completed
                </span>
              </div>

              {minutes.actionItems.length > 0 ? (
                <ul className="divide-y divide-rule">
                  {minutes.actionItems.map((item) => (
                    <li
                      key={item.id}
                      className="py-3.5 first:pt-0 flex items-start gap-3 group"
                    >
                      <label className="flex items-center justify-center w-9 h-9 -ml-2 -mt-1 shrink-0 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={item.completed}
                          onChange={() => handleToggleAction(item.id)}
                          aria-label={`Mark "${item.task}" complete`}
                          className="w-4 h-4 accent-moss rounded cursor-pointer"
                        />
                      </label>

                      <div className="flex-1 min-w-0 space-y-1.5">
                        <div className="flex items-baseline gap-2">
                          <input
                            type="text"
                            aria-label="Action item task"
                            value={item.task}
                            onChange={(e) =>
                              handleUpdateActionField(item.id, 'task', e.target.value)
                            }
                            className={`flex-1 min-w-0 text-[15px] leading-snug bg-transparent border-b border-transparent hover:border-rule focus:border-shu pb-0.5 transition-colors ${
                              item.completed
                                ? 'line-through text-ink-muted'
                                : 'text-ink font-medium'
                            }`}
                          />
                          {item.completed && (
                            <span className="text-xs font-medium text-moss shrink-0">
                              Done
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-muted">
                          <label className="inline-flex items-center gap-1.5">
                            <span>Owner:</span>
                            <input
                              type="text"
                              value={item.owner}
                              onChange={(e) =>
                                handleUpdateActionField(item.id, 'owner', e.target.value)
                              }
                              className="w-32 text-xs text-ink-secondary bg-transparent border-b border-transparent hover:border-rule focus:border-shu"
                            />
                          </label>
                          <label className="inline-flex items-center gap-1.5">
                            <span>Due:</span>
                            <input
                              type="text"
                              value={item.dueDate}
                              placeholder="No date"
                              onChange={(e) =>
                                handleUpdateActionField(item.id, 'dueDate', e.target.value)
                              }
                              className="w-28 text-xs font-mono-tabular text-ink-secondary bg-transparent border-b border-transparent hover:border-rule focus:border-shu placeholder:text-ink-muted/60"
                            />
                          </label>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleDeleteAction(item.id)}
                        aria-label={`Delete action item "${item.task}"`}
                        className="p-2 text-ink-muted/60 hover:text-shu opacity-70 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 transition-opacity cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-ink-muted">
                  No action items were extracted. Add one below if needed.
                </p>
              )}

              {/* Inline Add Action Item Row */}
              <form
                onSubmit={handleAddAction}
                className="pt-3 grid grid-cols-1 sm:grid-cols-12 gap-2.5"
              >
                <input
                  type="text"
                  value={newTask}
                  onChange={(e) => setNewTask(e.target.value)}
                  placeholder="Add an action item..."
                  className="sm:col-span-6 px-3 py-2 text-sm text-ink bg-washi/50 border border-rule rounded-lg placeholder:text-ink-muted/70 focus:bg-paper"
                />
                <input
                  type="text"
                  value={newOwner}
                  onChange={(e) => setNewOwner(e.target.value)}
                  placeholder="Owner"
                  className="sm:col-span-3 px-3 py-2 text-sm text-ink bg-washi/50 border border-rule rounded-lg placeholder:text-ink-muted/70 focus:bg-paper"
                />
                <input
                  type="text"
                  value={newDueDate}
                  onChange={(e) => setNewDueDate(e.target.value)}
                  placeholder="Due date"
                  className="sm:col-span-2 px-3 py-2 text-sm font-mono-tabular text-ink bg-washi/50 border border-rule rounded-lg placeholder:text-ink-muted/70 focus:bg-paper"
                />
                <button
                  type="submit"
                  disabled={!newTask.trim()}
                  aria-label="Add action item"
                  className="sm:col-span-1 min-h-[40px] inline-flex items-center justify-center px-3 py-2 text-xs font-medium text-paper bg-ink hover:bg-ink-secondary rounded-lg disabled:opacity-40 transition-colors cursor-pointer"
                >
                  <Plus className="w-4 h-4" aria-hidden="true" />
                </button>
              </form>
            </section>

            <hr className="border-rule" />

            {/* 04. Full Transcript */}
            <section id="transcript" className="scroll-mt-24 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-baseline gap-3">
                  <h2 className="font-display text-xl font-medium text-ink">
                    04. Full Transcript
                  </h2>
                  {speakersSaved && (
                    <span className="text-xs font-medium text-moss">
                      Speakers updated
                    </span>
                  )}
                </div>
                {!editingTranscript ? (
                  <div className="flex items-center gap-4">
                    {detectedSpeakers.length > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          renamingSpeakers
                            ? setRenamingSpeakers(false)
                            : handleOpenRenameSpeakers()
                        }
                        className={`inline-flex items-center gap-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          renamingSpeakers
                            ? 'text-shu'
                            : 'text-ink-secondary hover:text-ink'
                        }`}
                      >
                        <Users className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{renamingSpeakers ? 'Close Rename' : 'Rename Speakers'}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setRenamingSpeakers(false);
                        handleStartEditTranscript();
                      }}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-secondary hover:text-ink transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Edit &amp; Regenerate</span>
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setEditingTranscript(false)}
                      className="px-3 py-1.5 text-xs font-medium text-ink-muted hover:text-ink cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={!transcriptDraft.trim()}
                      onClick={handleCommitTranscriptRegenerate}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-paper bg-ink hover:bg-ink-secondary rounded-md disabled:opacity-45 whitespace-nowrap cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Regenerate Minutes</span>
                    </button>
                  </div>
                )}
              </div>

              {renamingSpeakers && !editingTranscript && detectedSpeakers.length > 0 && (
                <form
                  onSubmit={handleApplySpeakerNames}
                  className="p-4 sm:p-5 bg-washi/70 border border-rule rounded-lg space-y-4"
                >
                  <div>
                    <h3 className="text-sm font-semibold text-ink">
                      Replace Speaker Labels with Names
                    </h3>
                    <p className="mt-0.5 text-xs text-ink-muted">
                      Enter real participant names below to update every turn across the transcript and Markdown export.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {detectedSpeakers.map(({ label, count }) => (
                      <div key={label} className="space-y-1">
                        <label
                          htmlFor={`speaker-rename-${label}`}
                          className="flex items-center justify-between gap-2 text-xs text-ink-muted"
                        >
                          <span className="font-medium text-ink truncate">{label}</span>
                          <span className="font-mono-tabular shrink-0">
                            {count} {count === 1 ? 'turn' : 'turns'}
                          </span>
                        </label>
                        <input
                          id={`speaker-rename-${label}`}
                          ref={(el) => {
                            speakerInputRefs.current[label] = el;
                          }}
                          type="text"
                          value={speakerDrafts[label] ?? ''}
                          onChange={(e) =>
                            setSpeakerDrafts((prev) => ({
                              ...prev,
                              [label]: e.target.value,
                            }))
                          }
                          placeholder={`Replace "${label}" with name`}
                          className="w-full px-3 py-2 text-sm text-ink bg-paper border border-rule-strong rounded-md placeholder:text-ink-muted/70"
                        />
                      </div>
                    ))}
                  </div>

                  <div className="pt-1 flex flex-wrap items-center justify-between gap-3 border-t border-rule">
                    <label className="inline-flex items-center gap-2 text-xs text-ink-secondary cursor-pointer select-none pt-2">
                      <input
                        type="checkbox"
                        checked={syncAcrossDocument}
                        onChange={(e) => setSyncAcrossDocument(e.target.checked)}
                        className="w-4 h-4 accent-shu rounded cursor-pointer"
                      />
                      <span>Also update names in Summary, Decisions, Action Items, and Attendees</span>
                    </label>

                    <div className="flex items-center gap-2 pt-2 ml-auto">
                      <button
                        type="button"
                        onClick={() => setRenamingSpeakers(false)}
                        className="px-3 py-1.5 text-xs font-medium text-ink-muted hover:text-ink cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={!hasPendingSpeakerChanges}
                        className="px-4 py-1.5 text-xs font-medium text-paper bg-shu hover:bg-shu-hover rounded-md disabled:opacity-45 transition-colors whitespace-nowrap cursor-pointer"
                      >
                        Apply Names
                      </button>
                    </div>
                  </div>
                </form>
              )}

              {editingTranscript ? (
                <div className="space-y-2">
                  <p className="text-xs text-ink-muted">
                    Correct speaker names or terminology below, then click Regenerate Minutes to refresh the summary, decisions, and action items.
                  </p>
                  <textarea
                    aria-label="Editable full transcript"
                    rows={12}
                    value={transcriptDraft}
                    onChange={(e) => setTranscriptDraft(e.target.value)}
                    className="w-full p-4 text-sm leading-relaxed text-ink bg-washi/60 border border-rule-strong rounded-lg focus:bg-paper resize-y"
                  />
                </div>
              ) : minutes.transcriptSegments.length > 0 ? (
                <div className="space-y-4">
                  {minutes.transcriptSegments.map((segment, index) => (
                    <div
                      key={`${index}-${segment.timestamp}-${segment.speaker}`}
                      className="grid grid-cols-1 sm:grid-cols-[128px_1fr] gap-1 sm:gap-5 items-baseline"
                    >
                      <div className="flex items-baseline gap-2 text-xs">
                        {segment.timestamp && (
                          <span className="font-mono-tabular text-ink-muted shrink-0">
                            {segment.timestamp}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => handleOpenRenameSpeakers(segment.speaker.trim())}
                          title={`Click to rename "${segment.speaker}"`}
                          className="font-semibold text-ink hover:text-shu truncate text-left transition-colors cursor-pointer"
                        >
                          {segment.speaker}
                        </button>
                      </div>
                      <p className="text-[15px] leading-[1.75] text-ink-secondary">
                        {segment.text}
                      </p>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[15px] leading-[1.75] text-ink-secondary whitespace-pre-wrap">
                  {minutes.rawTranscript}
                </p>
              )}
            </section>
          </article>
        )}
      </div>
    </section>
  );
}
