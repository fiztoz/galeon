import { AlertTriangle, CheckCircle2, RotateCcw } from 'lucide-react';
import type { SyncRunOutcome } from '../types';

/**
 * What the sync panel's apply footer reports while a run goes and once it ends.
 *
 * `execute_sync_plan` emits `sync-progress` as it STARTS each item, then waits
 * for the transfers to finish, so "done" here means started. The wording says
 * so: a bar at 100% reads "finishing transfers", never "done", until the
 * backend returns the outcome.
 */
export function SyncApplyStatus({
  running,
  progress,
  outcome,
  onRetry,
}: {
  running: boolean;
  progress: { done: number; total: number } | null;
  /** The finished run, success or not; null while running or before any run. */
  outcome: SyncRunOutcome | null;
  /** Recompute the diff so what still differs can be applied again. */
  onRetry: () => void;
}) {
  const total = progress?.total ?? 0;
  const done = Math.min(progress?.done ?? 0, total);
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;
  const statusText = !running
    ? ''
    : total === 0
      ? 'Starting sync…'
      : done < total
        ? `Starting ${done} of ${total} items`
        : 'Finishing transfers…';

  return (
    <div className="space-y-2">
      {/* Announced politely: progress, then the result. */}
      <div aria-live="polite" className="sr-only">
        {running ? statusText : outcome ? summary(outcome) : ''}
      </div>

      {running && (
        <div className="space-y-1">
          <div
            role="progressbar"
            aria-label="Sync progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            aria-valuetext={statusText}
            className="relative w-full h-1.5 bg-zinc-800 rounded-full overflow-hidden"
          >
            <div className="absolute inset-y-0 left-0 bg-doubloon transition-[width] duration-200" style={{ width: `${percent}%` }} />
          </div>
          <p className="text-xs text-zinc-400 metric-text">{statusText}</p>
        </div>
      )}

      {!running && outcome && outcome.failures.length === 0 && (
        <p className="flex items-center gap-2 text-sm text-status-success">
          <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{summary(outcome)}</span>
        </p>
      )}

      {!running && outcome && outcome.failures.length > 0 && (
        <div className="p-3 rounded-lg bg-status-danger/10 border border-status-danger/30 text-sm">
          <p className="flex items-center gap-2 text-status-danger font-medium">
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>
              {outcome.failures.length} item{outcome.failures.length === 1 ? '' : 's'} failed
            </span>
          </p>
          <ul className="mt-2 max-h-28 overflow-y-auto space-y-0.5 text-xs text-zinc-300 font-mono galeon-scrollbar">
            {outcome.failures.map((failure, i) => (
              <li key={`${i}-${failure}`} className="break-all">{failure}</li>
            ))}
          </ul>
          <button
            type="button"
            onClick={onRetry}
            className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-zinc-200 bg-zinc-800 hover:bg-zinc-700 px-3 py-1.5 rounded-lg transition-colors"
          >
            <RotateCcw className="w-3 h-3" aria-hidden="true" />
            Recompute and retry
          </button>
        </div>
      )}
    </div>
  );
}

/** "Synced: 3 uploaded, 1 downloaded, 2 deleted" — what the run actually did. */
export const summary = (outcome: SyncRunOutcome): string => {
  const parts = [
    outcome.uploads > 0 ? `${outcome.uploads} uploaded` : '',
    outcome.downloads > 0 ? `${outcome.downloads} downloaded` : '',
    outcome.deletes > 0 ? `${outcome.deletes} deleted` : '',
  ].filter(Boolean);
  const did = parts.length > 0 ? parts.join(', ') : 'nothing needed to change';
  return outcome.failures.length > 0
    ? `Sync finished with ${outcome.failures.length} failure${outcome.failures.length === 1 ? '' : 's'}: ${did}`
    : `Synced: ${did}`;
};
