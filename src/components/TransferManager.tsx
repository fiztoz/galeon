import React, { useEffect, useState, useCallback, useId, useRef } from 'react';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { ArrowDownToLine, ArrowUpFromLine, Loader2, Pause, Play, X, RotateCcw } from 'lucide-react';
import { formatSize } from './Explorer';
import { shouldPersistProgress } from './transferPersist';
import { ConfirmDialog } from './Dialogs';
import { useVirtualizer } from '@tanstack/react-virtual';
import { findTransferRow, newRowKey, withoutRow } from '../transferRows';

export interface TransferState {
  id: string;
  remoteKey: string;
  bytesTransferred: number;
  totalBytes: number;
  percentage: number;
  bytesPerSecond: number;
  status: 'queued' | 'active' | 'paused' | 'completed' | 'failed' | 'cancelled' | 'verifying' | 'retrying';
  direction: 'upload' | 'download';
  error?: string;
  profileId?: string;
  localPath?: string;
  retryAttempt?: number;
  retryMax?: number;
}

export interface TransferQueueEntry {
  id: string;
  direction: string;
  remote_key: string;
  local_path: string;
  profile_id: string;
  /**
   * Backend-owned: the storage session the transfer runs against, set at
   * enqueue time. Retrying a failed transfer rebuilds it from this, so the
   * queue merge never clears it — `restore_transfers` may hand it back here.
   */
  session_id?: string;
  status: string;
  bytes_transferred: number;
  total_bytes: number;
  created_at: string;
  updated_at: string;
  error: string | null;
}

// Progress fills per DESIGN.md: solid colours, no gradients or pulsing.
// Doubloon = in motion, emerald = done, red = failed, teal = checking.
const progressBarColor = (status: TransferState['status']) => {
  if (status === 'failed') return 'bg-status-danger';
  if (status === 'completed') return 'bg-status-success';
  if (status === 'verifying') return 'bg-gale-teal';
  if (status === 'paused') return 'bg-zinc-700';
  if (status === 'retrying') return 'bg-status-warning';
  return 'bg-doubloon';
};

const statusChip = (status: TransferState['status']) => {
  switch (status) {
    case 'queued':
      return <span className="px-2 py-0.5 rounded-full text-[10px] bg-zinc-800 text-zinc-400 border border-zinc-700/30">Queued</span>;
    case 'active':
      return <span className="px-2 py-0.5 rounded-full text-[10px] bg-doubloon/15 text-doubloon border border-doubloon/20">Active</span>;
    case 'retrying':
      return <span className="px-2 py-0.5 rounded-full text-[10px] bg-status-warning/10 text-status-warning border border-status-warning/30">Retrying</span>;
    case 'paused':
      return <span className="px-2 py-0.5 rounded-full text-[10px] bg-zinc-800/50 text-zinc-500 border border-zinc-700/20">Paused</span>;
    case 'completed':
      return <span className="px-2 py-0.5 rounded-full text-[10px] bg-status-success/10 text-status-success border border-status-success/30">Completed</span>;
    case 'failed':
      return <span className="px-2 py-0.5 rounded-full text-[10px] bg-status-danger/10 text-status-danger border border-status-danger/30">Failed</span>;
    case 'cancelled':
      return <span className="px-2 py-0.5 rounded-full text-[10px] bg-zinc-800/50 text-zinc-500 border border-zinc-700/20">Cancelled</span>;
    case 'verifying':
      return <span className="px-2 py-0.5 rounded-full text-[10px] bg-gale-teal/15 text-gale-teal border border-gale-teal/20">Verifying</span>;
  }
};

/**
 * What the drawer header reports about the queue's remaining work: bytes left
 * to move and, when something is actually moving, how long THE CURRENT PACE
 * needs for that. Remaining counts every unfinished transfer — queued, active,
 * paused, retrying, verifying — because they all owe bytes; the ETA divides by
 * the speed of ACTIVE transfers only, so a fully paused queue answers
 * "1.2 GB left" honestly while refusing to fabricate an ETA from a
 * standing-still line. Values clamp at zero: a retried transfer can briefly
 * report a smaller bytesTransferred, and negative work must never render.
 */
export interface QueueDrain {
  /** Bytes still owed by every non-terminal transfer. */
  remainingBytes: number;
  /** Current sum of active transfer speeds. */
  throughputBytes: number;
  /** remainingBytes ÷ throughputBytes, or null while nothing moves. */
  etaSeconds: number | null;
}

const UNFINISHED_TRANSFER_STATUSES: TransferState['status'][] = [
  'queued',
  'active',
  'paused',
  'verifying',
  'retrying',
];

export function queueDrain(transfers: TransferState[]): QueueDrain {
  const remainingBytes = transfers
    .filter((t) => UNFINISHED_TRANSFER_STATUSES.includes(t.status))
    .reduce((sum, t) => sum + Math.max(0, t.totalBytes - t.bytesTransferred), 0);
  const throughputBytes = transfers
    .filter((t) => t.status === 'active')
    .reduce((sum, t) => sum + t.bytesPerSecond, 0);
  return {
    remainingBytes,
    throughputBytes,
    etaSeconds: remainingBytes > 0 && throughputBytes > 0 ? remainingBytes / throughputBytes : null,
  };
}

/** "~2m 14s"-style wall-clock rendering of a queue-drain ETA. */
export function formatEta(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.ceil(seconds))}s`;
  let m = Math.floor(seconds / 60);
  let s = Math.round(seconds % 60);
  if (s === 60) {
    m += 1;
    s = 0;
  }
  if (m < 60) return `${m}m ${s}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

/** Payload of `transfer-verifying` / `transfer-complete` (Rust `TransferStepPayload`). */
interface TransferStep {
  /** Absent for uploads outside the queue, such as an editor's re-upload. */
  id?: string;
  remoteKey: string;
}

/** First guess at a drawer row's height, corrected once the row is measured. */
const ESTIMATED_ROW_HEIGHT = 76;

interface TransferManagerProps {
  onRetry?: (transfer: TransferState) => void;
}

export const TransferManager: React.FC<TransferManagerProps> = ({ onRetry }) => {
  const [transfers, setTransfers] = useState<Record<string, TransferState>>({});
  const [isOpen, setIsOpen] = useState(false);
  const [restoredCount, setRestoredCount] = useState(0);
  const [confirmCancelAll, setConfirmCancelAll] = useState(false);
  const listId = useId();

  // The list as of the last update, read synchronously by the event listeners.
  // Every change goes through `updateTransfers`, so listeners can work out the
  // next row — and whether to persist it — outside a setState updater. Updaters
  // must stay pure: React may run them twice (StrictMode) or late.
  const transfersRef = useRef<Record<string, TransferState>>({});
  const updateTransfers = useCallback(
    (next: (prev: Record<string, TransferState>) => Record<string, TransferState>) => {
      const updated = next(transfersRef.current);
      if (updated === transfersRef.current) return;
      transfersRef.current = updated;
      setTransfers(updated);
    },
    [],
  );
  // When each transfer (by row key) was last written to the queue.
  const lastPersistedAtRef = useRef<Map<string, number>>(new Map());

  // Load persisted transfers on mount
  useEffect(() => {
    const loadPersistedTransfers = async () => {
      try {
        const queue = await invoke<TransferQueueEntry[]>('restore_transfers');
        // Count only: the entries carry local paths and profile ids.
        if (import.meta.env.DEV) {
          console.debug('[TransferManager] Restored transfers:', queue.length);
        }
        if (queue.length > 0) {
          setRestoredCount(queue.length);
          updateTransfers(prev => {
            const updated = { ...prev };
            for (const entry of queue) {
              updated[entry.id] = {
                id: entry.id,
                remoteKey: entry.remote_key,
                bytesTransferred: entry.bytes_transferred,
                totalBytes: entry.total_bytes,
                percentage: entry.total_bytes > 0 ? (entry.bytes_transferred / entry.total_bytes * 100) : 0,
                bytesPerSecond: 0,
                status: entry.status as TransferState['status'],
                direction: entry.direction as 'upload' | 'download',
                error: entry.error || undefined,
                profileId: entry.profile_id,
                localPath: entry.local_path,
              };
            }
            return updated;
          });
        }
      } catch (err) {
        console.error('[TransferManager] Failed to restore transfers:', err);
      }
    };
    loadPersistedTransfers();
  }, [updateTransfers]);

  // Persist transfer to queue
  const persistTransfer = useCallback(async (transfer: TransferState) => {
    lastPersistedAtRef.current.set(transfer.id, Date.now());
    try {
      const entry: TransferQueueEntry = {
        id: transfer.id,
        direction: transfer.direction,
        remote_key: transfer.remoteKey,
        local_path: transfer.localPath || '',
        profile_id: transfer.profileId || '',
        status: transfer.status,
        bytes_transferred: transfer.bytesTransferred,
        total_bytes: transfer.totalBytes,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        error: transfer.error || null,
      };
      await invoke('update_transfer_queue_entry', { entry });
    } catch (err) {
      console.error('Failed to persist transfer:', err);
    }
  }, []);

  useEffect(() => {
    const unlistenStarted = listen<{
      id: string;
      remoteKey: string;
      localPath: string;
      direction: string;
      totalBytes: number;
      profileId: string;
    }>('transfer-started', (event) => {
      const p = event.payload;
      const existing = transfersRef.current[p.id];
      const updated: TransferState = {
        id: p.id,
        remoteKey: p.remoteKey,
        bytesTransferred: existing?.bytesTransferred ?? 0,
        totalBytes: p.totalBytes || existing?.totalBytes || 0,
        percentage: existing?.percentage ?? 0,
        bytesPerSecond: 0,
        status: 'active',
        direction: (p.direction as 'upload' | 'download') || 'download',
        profileId: p.profileId || existing?.profileId,
        localPath: p.localPath || existing?.localPath,
      };
      updateTransfers((prev) => ({ ...prev, [p.id]: updated }));
      persistTransfer(updated);
      setIsOpen(true);
    });

    const unlistenProgress = listen<{
      id?: string;
      remoteKey: string;
      bytesTransferred: number;
      totalBytes: number;
      percentage: number;
      bytesPerSecond: number;
      direction: string;
    }>('transfer-progress', (event) => {
      const payload = event.payload;
      const key = findTransferRow(transfersRef.current, payload.id, payload.remoteKey)
        ?? newRowKey(payload.id, payload.remoteKey);
      const existing = transfersRef.current[key];
      const updated: TransferState = {
        id: key,
        remoteKey: payload.remoteKey,
        bytesTransferred: payload.bytesTransferred,
        totalBytes: payload.totalBytes,
        percentage: payload.percentage,
        bytesPerSecond: payload.bytesPerSecond,
        status: 'active',
        direction: (payload.direction as 'upload' | 'download') || existing?.direction || 'download',
        profileId: existing?.profileId,
        localPath: existing?.localPath,
      };
      // A chunk in flight when pause was clicked still emits one progress
      // event after transfer-paused; don't let it flip the row back to active.
      if (existing?.status === 'paused') {
        updated.status = 'paused';
      }
      updateTransfers((prev) => ({ ...prev, [key]: updated }));
      // Progress is saved at most every few seconds per transfer, so a crash
      // resumes from a recent offset without writing the queue on every chunk.
      if (shouldPersistProgress(lastPersistedAtRef.current.get(key), Date.now())) {
        persistTransfer(updated);
      }
    });

    const unlistenComplete = listen<TransferStep>('transfer-complete', (event) => {
      const key = findTransferRow(transfersRef.current, event.payload.id, event.payload.remoteKey);
      const item = key ? transfersRef.current[key] : undefined;
      if (!item) return;
      const updated = { ...item, percentage: 100, status: 'completed' as const };
      updateTransfers((prev) => ({ ...prev, [item.id]: updated }));
      persistTransfer(updated);
    });

    const unlistenFailed = listen<{
      id?: string;
      remoteKey: string;
      error: string;
      localPath?: string;
      direction?: string;
    }>('transfer-failed', (event) => {
      const payload = event.payload;
      // A cancelled transfer also ends in transfer-failed ("Transfer
      // cancelled"); its row already says cancelled, or is gone.
      if (payload.error === 'Transfer cancelled') return;
      const key = findTransferRow(transfersRef.current, payload.id, payload.remoteKey)
        ?? newRowKey(payload.id, payload.remoteKey);
      const item = transfersRef.current[key];
      const updated: TransferState = {
        id: key,
        remoteKey: payload.remoteKey,
        bytesTransferred: item?.bytesTransferred || 0,
        totalBytes: item?.totalBytes || 0,
        percentage: item?.percentage || 0,
        bytesPerSecond: 0,
        status: 'failed',
        direction: (payload.direction as 'upload' | 'download') || item?.direction || 'download',
        error: payload.error,
        profileId: item?.profileId,
        localPath: payload.localPath || item?.localPath,
      };
      updateTransfers((prev) => ({ ...prev, [key]: updated }));
      persistTransfer(updated);
    });

    const unlistenRetrying = listen<{
      id: string;
      remoteKey: string;
      attempt: number;
      maxAttempts: number;
      nextDelayMs: number;
      message: string;
    }>('transfer-retrying', (event) => {
      const p = event.payload;
      updateTransfers((prev) => {
        const item = prev[p.id];
        if (!item) return prev;
        return {
          ...prev,
          [p.id]: {
            ...item,
            status: 'retrying',
            bytesPerSecond: 0,
            error: p.message,
            retryAttempt: p.attempt,
            retryMax: p.maxAttempts,
          },
        };
      });
    });

    // Paused / resumed / verifying / cancelled: set the status and save it.
    const setStatus = (item: TransferState | undefined, status: TransferState['status']) => {
      if (!item) return undefined;
      const updated = { ...item, status };
      updateTransfers((prev) => ({ ...prev, [item.id]: updated }));
      persistTransfer(updated);
      return updated;
    };
    const byId = (transferId: string) => transfersRef.current[transferId];

    const unlistenPaused = listen<string>('transfer-paused', (event) => {
      setStatus(byId(event.payload), 'paused');
    });

    const unlistenResumed = listen<string>('transfer-resumed', (event) => {
      setStatus(byId(event.payload), 'active');
    });

    const unlistenVerifying = listen<TransferStep>('transfer-verifying', (event) => {
      const key = findTransferRow(transfersRef.current, event.payload.id, event.payload.remoteKey);
      setStatus(key ? transfersRef.current[key] : undefined, 'verifying');
    });

    const unlistenCancelled = listen<string>('transfer-cancelled', (event) => {
      const updated = setStatus(byId(event.payload), 'cancelled');
      if (!updated) return;
      // Remove cancelled transfers after a short delay
      setTimeout(() => {
        updateTransfers((p) => withoutRow(p, updated.id));
        lastPersistedAtRef.current.delete(updated.id);
      }, 2000);
    });

    return () => {
      unlistenStarted.then((f) => f());
      unlistenProgress.then((f) => f());
      unlistenComplete.then((f) => f());
      unlistenFailed.then((f) => f());
      unlistenRetrying.then((f) => f());
      unlistenPaused.then((f) => f());
      unlistenResumed.then((f) => f());
      unlistenCancelled.then((f) => f());
      unlistenVerifying.then((f) => f());
    };
  }, [persistTransfer, updateTransfers]);

  const handlePause = async (transferId: string) => {
    try {
      await invoke('pause_transfer', { transferId });
    } catch (err) {
      console.error('Failed to pause transfer:', err);
    }
  };

  const handleCancel = async (transfer: TransferState) => {
    try {
      await invoke('cancel_transfer', { transferId: transfer.id });
    } catch {
      // No live worker (transfer restored from a previous session):
      // mark it cancelled in the queue and drop the row locally.
      persistTransfer({ ...transfer, status: 'cancelled' });
      updateTransfers((prev) => withoutRow(prev, transfer.id));
    }
  };

  const handleResume = async (transfer: TransferState) => {
    try {
      // Live worker parked on its pause gate: wake it in place.
      await invoke('resume_transfer', { transferId: transfer.id });
    } catch {
      // No live worker (restored from a previous session): re-initiate.
      // Downloads pick up from the .part file offset automatically.
      if (onRetry && transfer.localPath) {
        onRetry(transfer);
        updateTransfers((prev) => withoutRow(prev, transfer.id));
      }
    }
  };

  const handleClearCompleted = async () => {
    try {
      await invoke('clear_completed_transfers');
      updateTransfers(prev => {
        const updated: Record<string, TransferState> = {};
        for (const [key, transfer] of Object.entries(prev)) {
          if (transfer.status !== 'completed' && transfer.status !== 'cancelled') {
            updated[key] = transfer;
          }
        }
        return updated;
      });
    } catch (err) {
      console.error('Failed to clear completed transfers:', err);
    }
  };

  /** Unfinished rows a Cancel can stop (live workers, or restored rows with none). */
  const cancellable = (t: TransferState) =>
    t.status === 'active' || t.status === 'retrying' || t.status === 'paused' || t.status === 'queued';
  /** Failed rows that know both ends, so a retry can rebuild them. */
  const retryable = (t: TransferState) => t.status === 'failed' && !!t.localPath;

  const handleCancelAll = () => {
    setConfirmCancelAll(false);
    Object.values(transfersRef.current).filter(cancellable).forEach((t) => void handleCancel(t));
  };

  const handleRetry = (transfer: TransferState) => {
    if (!onRetry) return;
    onRetry(transfer);
    updateTransfers((prev) => withoutRow(prev, transfer.id));
  };

  const handleRetryFailed = () => {
    Object.values(transfersRef.current).filter(retryable).forEach(handleRetry);
  };

  const formatSpeed = (bps: number) => {
    if (bps === 0) return '0 B/s';
    const k = 1024;
    const sizes = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
    const i = Math.floor(Math.log(bps) / Math.log(k));
    return parseFloat((bps / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  const transferList = Object.values(transfers);

  // Only the rows in view are mounted, so a folder upload of thousands of
  // files keeps the drawer responsive. Rows vary in height (an error line, a
  // retry note), so each is measured once it renders.
  const listRef = useRef<HTMLDivElement | null>(null);
  const rowVirtualizer = useVirtualizer({
    count: isOpen ? transferList.length : 0,
    getScrollElement: () => listRef.current,
    estimateSize: () => ESTIMATED_ROW_HEIGHT,
    overscan: 6,
    getItemKey: (index) => transferList[index]?.id ?? index,
  });

  const activeCount = transferList.filter((t) => t.status === 'active').length;
  const completedCount = transferList.filter((t) => t.status === 'completed').length;
  const cancellableCount = transferList.filter(cancellable).length;
  const retryableCount = onRetry ? transferList.filter(retryable).length : 0;

  if (transferList.length === 0) return null;

  // One drain computation feeds both header segments: the live speed and the
  // "what's left / how long" readout.
  const drain = queueDrain(transferList);

  return (
    <div className={`relative shrink-0 max-h-[45dvh] bg-zinc-900 border-t border-zinc-800 flex flex-col ${isOpen ? 'h-80' : 'h-[42px]'}`}>
      {/* Restored transfers banner */}
      {restoredCount > 0 && (
        <div className="bg-status-warning/10 border-b border-status-warning/30 px-6 py-1.5 flex items-center justify-between shrink-0">
          <span className="text-xs text-status-warning font-mono metric-text">
            {restoredCount} interrupted transfer{restoredCount > 1 ? 's' : ''} restored from previous session
          </span>
          <button
            onClick={() => setRestoredCount(0)}
            className="text-xs text-status-warning hover:text-status-warning"
          >
            Dismiss
          </button>
        </div>
      )}
      
      <div
        onClick={() => setIsOpen(!isOpen)}
        className="flex items-center justify-between px-6 py-2 cursor-pointer hover:bg-zinc-800/60 transition-colors shrink-0"
      >
        <div className="flex items-center space-x-3">
          {activeCount > 0 ? (
            <span className="inline-flex items-center px-2 py-0.5 text-xs font-semibold rounded-full bg-doubloon/20 text-doubloon border border-doubloon/30">
              {activeCount} Active
            </span>
          ) : (
            <ArrowDownToLine className="w-4 h-4 text-gale-teal" />
          )}
          <span className="font-medium text-sm font-display">
            Transfers
          </span>
          <span className="text-xs text-zinc-500">({transferList.length} total)</span>
          {activeCount > 0 && drain.throughputBytes > 0 && (
            <span className="text-xs text-doubloon font-semibold font-mono metric-text ml-2">
              {formatSpeed(drain.throughputBytes)}
            </span>
          )}
          {drain.remainingBytes > 0 && (
            <span className="text-xs text-zinc-400 font-mono metric-text">
              {formatSize(drain.remainingBytes)} left
              {drain.etaSeconds !== null ? ` · ~${formatEta(drain.etaSeconds)}` : ''}
            </span>
          )}
        </div>
        <div className="flex items-center space-x-2">
          {retryableCount > 0 && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); handleRetryFailed(); }}
              className="text-xs bg-zinc-800 hover:bg-zinc-700 px-3 py-1 rounded-full font-medium transition-colors text-zinc-400 hover:text-zinc-200"
            >
              Retry failed ({retryableCount})
            </button>
          )}
          {cancellableCount > 0 && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); setConfirmCancelAll(true); }}
              className="text-xs bg-zinc-800 hover:bg-zinc-700 px-3 py-1 rounded-full font-medium transition-colors text-zinc-400 hover:text-status-danger"
            >
              Cancel all
            </button>
          )}
          {completedCount > 0 && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); handleClearCompleted(); }}
              className="text-xs bg-zinc-800 hover:bg-zinc-700 px-3 py-1 rounded-full font-medium transition-colors text-zinc-400 hover:text-zinc-200"
            >
              Clear completed
            </button>
          )}
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); setIsOpen(!isOpen); }}
            aria-expanded={isOpen}
            aria-controls={listId}
            className="text-xs bg-zinc-800 hover:bg-zinc-700 px-3 py-1 rounded-full font-medium transition-colors"
          >
            {isOpen ? 'Minimize' : 'Expand'}
            <span className="sr-only"> transfers</span>
          </button>
        </div>
      </div>

      {isOpen && (
        <div id={listId} ref={listRef} className="flex-1 overflow-y-auto px-6 pb-6 galeon-scrollbar">
          <div className="relative w-full" style={{ height: `${rowVirtualizer.getTotalSize()}px` }}>
          {rowVirtualizer.getVirtualItems().map((virtualRow) => {
            const transfer = transferList[virtualRow.index];
            return (
            <div
              key={transfer.id}
              data-index={virtualRow.index}
              ref={rowVirtualizer.measureElement}
              className={`absolute left-0 top-0 w-full pt-4 pb-4 flex flex-col space-y-2 ${virtualRow.index > 0 ? 'border-t border-zinc-800/50' : ''}`}
              style={{ transform: `translateY(${virtualRow.start}px)` }}
            >
              <div className="flex justify-between items-center text-xs">
                <div className="flex items-center space-x-2 max-w-md">
                  {transfer.direction === 'upload' ? (
                    <ArrowUpFromLine className="w-3.5 h-3.5 text-zinc-400 shrink-0" role="img" aria-label="Upload" />
                  ) : (
                    <ArrowDownToLine className="w-3.5 h-3.5 text-zinc-400 shrink-0" role="img" aria-label="Download" />
                  )}
                  <span className="font-medium truncate text-zinc-200">{transfer.remoteKey}</span>
                  {statusChip(transfer.status)}
                </div>
                <div className="flex items-center space-x-2">
                  {transfer.status === 'active' && (
                    <>
                      <Loader2 className="w-3 h-3 animate-spin text-doubloon" />
                      <span className="text-doubloon font-mono metric-text">{formatSpeed(transfer.bytesPerSecond)}</span>
                    </>
                  )}
                  {transfer.status === 'retrying' && (
                    <span className="text-status-warning text-[10px] max-w-[10rem] truncate" title={transfer.error}>
                      Retry {transfer.retryAttempt ?? '?'}/{transfer.retryMax ?? '?'}…
                    </span>
                  )}
                  {transfer.status === 'verifying' && (
                    <Loader2 className="w-3 h-3 animate-spin text-gale-teal" />
                  )}

                  {/* Control buttons */}
                  {(transfer.status === 'active' || transfer.status === 'retrying') && (
                    <div className="flex items-center space-x-1 ml-2">
                      {transfer.status === 'active' && (
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); handlePause(transfer.id); }}
                          className="p-1 hover:bg-zinc-700 rounded text-zinc-400 hover:text-zinc-200"
                          title="Pause"
                          aria-label={`Pause ${transfer.remoteKey}`}
                        >
                          <Pause className="w-3 h-3" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); handleCancel(transfer); }}
                        className="p-1 hover:bg-zinc-700 rounded text-zinc-400 hover:text-status-danger"
                        title="Cancel"
                        aria-label={`Cancel ${transfer.remoteKey}`}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  )}

                  {/* Paused: resume the live worker in place, or re-initiate if restored.
                      Queued: restored from a previous session with no worker yet. */}
                  {(transfer.status === 'paused' || transfer.status === 'queued') && (
                    <div className="flex items-center space-x-1 ml-2">
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); handleResume(transfer); }}
                        className="p-1 hover:bg-zinc-700 rounded text-zinc-400 hover:text-zinc-200"
                        title={transfer.status === 'queued' ? 'Start' : 'Resume'}
                        aria-label={`${transfer.status === 'queued' ? 'Start' : 'Resume'} ${transfer.remoteKey}`}
                      >
                        <Play className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); handleCancel(transfer); }}
                        className="p-1 hover:bg-zinc-700 rounded text-zinc-400 hover:text-status-danger"
                        title="Cancel"
                        aria-label={`Cancel ${transfer.remoteKey}`}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  )}

                  {onRetry && retryable(transfer) && (
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); handleRetry(transfer); }}
                      className="p-1 hover:bg-zinc-700 rounded text-zinc-400 hover:text-status-warning"
                      title="Retry"
                      aria-label={`Retry ${transfer.remoteKey}`}
                    >
                      <RotateCcw className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
              
              <div className="relative w-full h-2 bg-zinc-800 rounded-full overflow-hidden">
                <div
                  className={`absolute top-0 bottom-0 left-0 transition-all duration-100 ${progressBarColor(transfer.status)}`}
                  style={{ width: `${transfer.percentage}%` }}
                />
              </div>
              
              <div className="flex justify-between text-[10px] text-zinc-500 font-mono metric-text">
                <span>{transfer.percentage.toFixed(1)}%</span>
                <span>
                  {transfer.status === 'failed' && transfer.error ? (
                    <span className="text-status-danger truncate max-w-xs font-sans" title={transfer.error}>
                      {transfer.error}
                    </span>
                  ) : (
                    <>
                      {parseFloat((transfer.bytesTransferred / 1024 / 1024).toFixed(2))} MB /{' '}
                      {parseFloat((transfer.totalBytes / 1024 / 1024).toFixed(2))} MB
                    </>
                  )}
                </span>
              </div>
            </div>
            );
          })}
          </div>
        </div>
      )}

      {confirmCancelAll && (
        <ConfirmDialog
          title={`Cancel ${cancellableCount} transfer${cancellableCount === 1 ? '' : 's'}?`}
          tone="danger"
          confirmLabel="Cancel all"
          cancelLabel="Keep going"
          onCancel={() => setConfirmCancelAll(false)}
          onConfirm={handleCancelAll}
        >
          <p className="text-sm text-zinc-400 mb-4">
            Every active, paused and waiting transfer stops. Finished files are not touched.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
};
