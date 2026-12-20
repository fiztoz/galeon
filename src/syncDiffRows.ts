import type { SyncPlanEntry } from './syncModel';

/**
 * The sync diff as one flat list of rows, so it can be windowed: a header
 * row opens each action group, then one row per entry. `first` and `last`
 * let an entry row draw its group's rounded box without a wrapper element.
 * Pure, so the grouping is unit-tested.
 */
export type SyncDiffRow =
  | { kind: 'header'; key: string; action: SyncPlanEntry['action']; count: number }
  | {
      kind: 'entry';
      key: string;
      entry: SyncPlanEntry;
      /** Position inside its group, for the striping. */
      index: number;
      first: boolean;
      last: boolean;
    };

/** Group order in the diff: what moves, what is deleted, then what is skipped. */
export const SYNC_ACTION_ORDER: SyncPlanEntry['action'][] = [
  'upload',
  'download',
  'deleteRemote',
  'deleteLocal',
  'skip',
];

export function syncDiffRows(plan: readonly SyncPlanEntry[]): SyncDiffRow[] {
  const rows: SyncDiffRow[] = [];
  for (const action of SYNC_ACTION_ORDER) {
    const entries = plan.filter((e) => e.action === action);
    if (entries.length === 0) continue;
    rows.push({ kind: 'header', key: `h:${action}`, action, count: entries.length });
    entries.forEach((entry, index) => {
      rows.push({
        kind: 'entry',
        // A relative path appears at most once per action in a plan.
        key: `e:${action}:${entry.relativePath}`,
        entry,
        index,
        first: index === 0,
        last: index === entries.length - 1,
      });
    });
  }
  return rows;
}
