import { useEffect, useRef } from 'react';
import { listen } from '@tauri-apps/api/event';

/** Payload of `transfer-complete` (Rust `TransferCompletePayload`). */
export interface TransferComplete {
  id?: string;
  remoteKey: string;
  localPath: string;
  direction: 'upload' | 'download';
}

/** Refresh once transfers pause for this long… */
const SETTLE_MS = 500;
/** …but during a long run of small files, at least this often. */
const MAX_WAIT_MS = 5000;

const normalize = (path: string) => path.replace(/[\\/]+/g, '/').replace(/\/$/, '');

/** Whether `path` is somewhere inside `folder`. An empty folder is the root. */
export function isInsideFolder(folder: string, path: string): boolean {
  const parent = normalize(folder);
  return parent === '' || normalize(path).startsWith(`${parent}/`);
}

/**
 * Refresh a file pane when a transfer changes the folder it shows: uploads for
 * the remote pane, downloads for the local one.
 */
export function useRefreshAfterTransfers(
  direction: TransferComplete['direction'],
  folder: string,
  refresh: () => void,
) {
  const paneRef = useRef({ folder, refresh });
  paneRef.current = { folder, refresh };

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let waitingSince: number | null = null;
    const unsub = listen<TransferComplete>('transfer-complete', ({ payload }) => {
      if (payload.direction !== direction) return;
      const path = direction === 'upload' ? payload.remoteKey : payload.localPath;
      if (!isInsideFolder(paneRef.current.folder, path)) return;

      const now = Date.now();
      waitingSince ??= now;
      clearTimeout(timer);
      timer = setTimeout(() => {
        waitingSince = null;
        paneRef.current.refresh();
      }, Math.max(0, Math.min(SETTLE_MS, waitingSince + MAX_WAIT_MS - now)));
    });
    return () => {
      clearTimeout(timer);
      unsub.then((fn) => fn()).catch(() => {});
    };
  }, [direction]);
}
