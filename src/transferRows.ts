import type { TransferState } from './components/TransferManager';

/**
 * Which drawer row an incoming transfer event belongs to.
 *
 * Rows are keyed by transfer id, so two transfers of the same remote key (a
 * re-upload, the same file to two folders' worth of retries) stay two rows.
 * Events from the transfer queue carry that id. An editor's re-upload runs
 * outside the queue and its events carry only the remote key; those fall back
 * to the newest unfinished row for that key, then to any row for it.
 *
 * Returns the row's key, or undefined when no row matches yet.
 */
export function findTransferRow(
  rows: Record<string, TransferState>,
  id: string | undefined,
  remoteKey: string,
): string | undefined {
  if (id) return rows[id] ? id : undefined;
  const sameKey = Object.entries(rows).filter(([, row]) => row.remoteKey === remoteKey);
  if (sameKey.length === 0) return undefined;
  const unfinished = sameKey.filter(([, row]) => !FINAL_STATUSES.includes(row.status));
  const pool = unfinished.length > 0 ? unfinished : sameKey;
  return pool[pool.length - 1][0];
}

/** The key a new row gets: its transfer id, or the remote key for events without one. */
export const newRowKey = (id: string | undefined, remoteKey: string): string => id ?? remoteKey;

const FINAL_STATUSES: TransferState['status'][] = ['completed', 'failed', 'cancelled'];

/** A copy of `rows` without `key`; the same object when `key` is absent. */
export function withoutRow(
  rows: Record<string, TransferState>,
  key: string,
): Record<string, TransferState> {
  if (!(key in rows)) return rows;
  const { [key]: _, ...rest } = rows;
  return rest;
}
