import { useState } from 'react';
import { RotateCcw } from 'lucide-react';

interface TopBarProps {
  hasSessionData: boolean;
  isBusy: boolean;
  onNavigateSection: (sectionId: string) => void;
  onClearSession: () => void;
}

const NAV_LINKS = [
  { id: 'summary', label: 'Summary' },
  { id: 'decisions', label: 'Decisions' },
  { id: 'action-items', label: 'Action Items' },
  { id: 'transcript', label: 'Transcript' },
];

export function TopBar({
  hasSessionData,
  isBusy,
  onNavigateSection,
  onClearSession,
}: TopBarProps) {
  const [confirmingReset, setConfirmingReset] = useState(false);

  const handleResetClick = () => {
    if (!hasSessionData) {
      onClearSession();
      return;
    }
    setConfirmingReset(true);
  };

  const handleConfirmReset = () => {
    setConfirmingReset(false);
    onClearSession();
  };

  return (
    <header className="sticky top-0 z-30 bg-washi/95 backdrop-blur-sm border-b border-rule">
      <div className="max-w-[1440px] mx-auto px-5 sm:px-8 h-16 flex items-center justify-between gap-8">
        {/* Zone 1: Single-line Brand Wordmark */}
        <a
          href="#top"
          onClick={(e) => {
            e.preventDefault();
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
          className="font-display text-xl font-medium tracking-tight text-ink whitespace-nowrap shrink-0"
        >
          Gijiroku
        </a>

        {/* Zone 2: Clean single-line editorial jump links */}
        <nav
          aria-label="Document sections"
          className="hidden md:flex items-center gap-7 text-sm font-medium text-ink-muted"
        >
          {NAV_LINKS.map((link) => (
            <button
              key={link.id}
              type="button"
              onClick={() => onNavigateSection(link.id)}
              className="py-1 text-ink-muted hover:text-ink border-b border-transparent hover:border-ink/40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {link.label}
            </button>
          ))}
        </nav>

        {/* Zone 3: Single primary session reset action */}
        <div className="flex items-center gap-2 shrink-0">
          {confirmingReset ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleConfirmReset}
                className="px-3.5 py-2 text-xs font-medium text-paper bg-shu hover:bg-shu-hover rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Clear &amp; Reset
              </button>
              <button
                type="button"
                onClick={() => setConfirmingReset(false)}
                className="px-3 py-2 text-xs font-medium text-ink-secondary hover:text-ink border border-rule rounded-lg bg-paper transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleResetClick}
              disabled={isBusy}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-ink bg-paper hover:bg-paper-muted border border-rule-strong rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>New Session</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
