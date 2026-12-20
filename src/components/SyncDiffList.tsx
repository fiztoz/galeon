import { useRef } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowDownToLine, ArrowUpFromLine, Minus, Trash2 } from 'lucide-react';
import { actionLabel, formatBytes, isDeleteAction, type SyncPlanEntry } from '../syncModel';
import { syncDiffRows, type SyncDiffRow } from '../syncDiffRows';

function actionIcon(action: SyncPlanEntry['action']) {
  switch (action) {
    // Direction is told by the arrow, not by colour: colour is kept for state.
    case 'upload': return <ArrowUpFromLine className="w-3.5 h-3.5 text-zinc-400" />;
    case 'download': return <ArrowDownToLine className="w-3.5 h-3.5 text-zinc-400" />;
    case 'skip': return <Minus className="w-3.5 h-3.5 text-zinc-500" />;
    case 'deleteRemote': return <Trash2 className="w-3.5 h-3.5 text-status-danger" />;
    case 'deleteLocal': return <Trash2 className="w-3.5 h-3.5 text-status-danger" />;
  }
}

/** First guesses at row heights, corrected once each row is measured. */
const HEADER_HEIGHT = 40;
const ENTRY_HEIGHT = 36;

/**
 * The sync diff's entries, grouped by action. Only the rows in view are
 * mounted, so a plan of tens of thousands of files stays responsive.
 */
export function SyncDiffList({
  plan,
  diffLoading,
}: {
  plan: readonly SyncPlanEntry[];
  diffLoading: boolean;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const rows = syncDiffRows(plan);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => (rows[index]?.kind === 'header' ? HEADER_HEIGHT : ENTRY_HEIGHT),
    overscan: 12,
    getItemKey: (index) => rows[index]?.key ?? index,
  });

  return (
    <div ref={scrollRef} className="flex-1 overflow-y-auto p-4">
      {plan.length === 0 ? (
        <div className="text-center py-12 text-zinc-500">
          <Minus className="w-8 h-8 mx-auto mb-2 opacity-40" />
          {diffLoading ? <p>Computing diff…</p> : <p>Everything is in sync</p>}
        </div>
      ) : (
        <div className="relative w-full" style={{ height: `${virtualizer.getTotalSize()}px` }}>
          {virtualizer.getVirtualItems().map((item) => (
            <div
              key={item.key}
              data-index={item.index}
              ref={virtualizer.measureElement}
              className="absolute left-0 top-0 w-full"
              style={{ transform: `translateY(${item.start}px)` }}
            >
              <DiffRow row={rows[item.index]} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function DiffRow({ row }: { row: SyncDiffRow }) {
  if (row.kind === 'header') {
    return (
      <div className="flex items-center space-x-2 pt-4 pb-2 px-1">
        {actionIcon(row.action)}
        <span className={`text-xs font-semibold uppercase tracking-widest
          ${row.action === 'upload' || row.action === 'download' ? 'text-zinc-300'
            : isDeleteAction(row.action) ? 'text-status-danger'
            : 'text-zinc-500'}`}>
          {actionLabel(row.action)} ({row.count})
        </span>
      </div>
    );
  }
  const { entry, index, first, last } = row;
  return (
    <div
      className={`flex items-center px-3 py-2 text-sm border-x border-zinc-800
        ${first ? 'border-t rounded-t-lg' : 'mt-0.5'}
        ${last ? 'border-b rounded-b-lg' : ''}
        ${isDeleteAction(entry.action)
          ? 'bg-status-danger/10 border-l-2 border-l-red-500'
          : entry.action === 'skip'
          ? (index % 2 === 0 ? 'bg-zinc-900/50' : 'bg-zinc-900/25')
          : (index % 2 === 0 ? 'bg-zinc-800/30' : 'bg-zinc-800/15')}`}
    >
      <span className="flex-1 font-mono text-xs text-zinc-200 truncate">{entry.relativePath}</span>
      <span className="text-zinc-500 text-xs ml-3 shrink-0 hidden sm:block">{entry.reason}</span>
      <span className="font-mono text-xs text-zinc-500 ml-3 shrink-0 tabular-nums w-20 text-right">
        {formatBytes(entry.localSize ?? entry.remoteSize)}
      </span>
    </div>
  );
}
