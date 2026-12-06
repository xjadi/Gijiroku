import type { MeetingMinutes } from '../types';

export function formatDuration(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return '00:00';
  const rounded = Math.floor(totalSeconds);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const seconds = rounded % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function buildMarkdownDocument(minutes: MeetingMinutes): string {
  const lines: string[] = [];
  const title = minutes.title.trim() || 'Untitled Meeting';

  lines.push(`# ${title}`);
  lines.push('');

  const metaParts: string[] = [];
  if (minutes.dateISO) metaParts.push(`- **Date:** ${minutes.dateISO}`);
  if (minutes.durationSeconds > 0) {
    metaParts.push(`- **Duration:** ${formatDuration(minutes.durationSeconds)}`);
  }
  if (minutes.detectedLanguages.length > 0) {
    metaParts.push(`- **Languages:** ${minutes.detectedLanguages.join(', ')}`);
  }
  if (minutes.attendees.trim()) {
    metaParts.push(`- **Attendees:** ${minutes.attendees.trim()}`);
  }

  if (metaParts.length > 0) {
    lines.push(...metaParts);
    lines.push('');
    lines.push('---');
    lines.push('');
  }

  lines.push('## Executive Summary');
  lines.push('');
  if (minutes.executiveSummary.trim()) {
    lines.push(minutes.executiveSummary.trim());
    lines.push('');
  } else {
    lines.push('_No executive summary generated._');
    lines.push('');
  }

  if (minutes.keyHighlights.length > 0) {
    lines.push('### Key Discussion Points');
    lines.push('');
    for (const point of minutes.keyHighlights) {
      if (point.trim()) {
        lines.push(`- ${point.trim()}`);
      }
    }
    lines.push('');
  }

  lines.push('## Key Decisions');
  lines.push('');
  if (minutes.keyDecisions.length > 0) {
    minutes.keyDecisions.forEach((decision, index) => {
      lines.push(`${index + 1}. **${decision.summary.trim()}**`);
      if (decision.rationale.trim()) {
        lines.push(`   ${decision.rationale.trim()}`);
      }
    });
    lines.push('');
  } else {
    lines.push('_No explicit decisions were recorded in this session._');
    lines.push('');
  }

  lines.push('## Action Items');
  lines.push('');
  if (minutes.actionItems.length > 0) {
    for (const item of minutes.actionItems) {
      const box = item.completed ? '[x]' : '[ ]';
      const ownerPart = item.owner.trim() ? ` — **${item.owner.trim()}**` : '';
      const duePart = item.dueDate.trim() ? ` _(Due: ${item.dueDate.trim()})_` : '';
      lines.push(`- ${box} ${item.task.trim()}${ownerPart}${duePart}`);
    }
    lines.push('');
  } else {
    lines.push('_No action items were identified._');
    lines.push('');
  }

  lines.push('## Full Transcript');
  lines.push('');
  if (minutes.transcriptSegments.length > 0) {
    for (const segment of minutes.transcriptSegments) {
      const ts = segment.timestamp.trim() ? `[${segment.timestamp.trim()}] ` : '';
      const speaker = segment.speaker.trim() || 'Speaker';
      lines.push(`**${ts}${speaker}:** ${segment.text.trim()}`);
      lines.push('');
    }
  } else if (minutes.rawTranscript.trim()) {
    lines.push(minutes.rawTranscript.trim());
    lines.push('');
  } else {
    lines.push('_Transcript unavailable._');
    lines.push('');
  }

  return lines.join('\n').trimEnd() + '\n';
}

export function buildMarkdownFilename(minutes: MeetingMinutes): string {
  const datePart = minutes.dateISO || new Date().toISOString().slice(0, 10);
  const rawSlug = (minutes.title || 'meeting-minutes')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 48);
  const slug = rawSlug || 'meeting-minutes';
  return `gijiroku-${datePart}-${slug}.md`;
}

export function downloadMarkdownFile(minutes: MeetingMinutes): string {
  const content = buildMarkdownDocument(minutes);
  const filename = buildMarkdownFilename(minutes);
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return filename;
}
