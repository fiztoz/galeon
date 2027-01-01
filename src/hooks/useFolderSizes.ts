import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { GaleonObject } from '../types';
import type { TransferComplete } from './useRefreshAfterTransfers';

interface PrefixSizeProgress {
  jobId: string;
  prefix: string;
  totalBytes: number;
  fileCount: number;
  complete: boolean;
  cancelled: boolean;
  error?: string;
}

interface ComputePrefixSizeResponse {
  jobId: string;
  cached: boolean;
  totalBytes?: number;
  fileCount?: number;
}

type FolderSizeEntry = {
  status: 'loading' | 'ready' | 'error';
  totalBytes?: number;
  fileCount?: number;
};

const FOLDER_SIZE_CONCURRENCY = 2;

export function useFolderSizes(sessionId: string, prefix: string, isS3: boolean, loading: boolean, objects: GaleonObject[]) {
  // Prefix / folder size state (computed in background)
  const [prefixSizeBytes, setPrefixSizeBytes] = useState<number | null>(null);
  const [prefixFileCount, setPrefixFileCount] = useState<number | null>(null);
  const [prefixSizeLoading, setPrefixSizeLoading] = useState(false);
  const [prefixSizeError, setPrefixSizeError] = useState('');
  const [folderSizes, setFolderSizes] = useState<Record<string, FolderSizeEntry>>({});
  const prefixSizeJobRef = useRef<string | null>(null);
  const prefixSizeLocalCache = useRef<Record<string, { totalBytes: number; fileCount: number }>>({});
  const folderJobRefs = useRef<Map<string, string>>(new Map());
  const folderQueueRef = useRef<string[]>([]);
  const folderRunningRef = useRef(0);
  const folderGenerationRef = useRef(0);
  const folderSizesRef = useRef(folderSizes);
  folderSizesRef.current = folderSizes;
  // A scan of a small folder can finish before the reply that carries its job id.
  // Its result waits here until the reply claims it.
  const unclaimedResults = useRef<Map<string, PrefixSizeProgress>>(new Map());
  // Folders that received an upload since their total was computed.
  const changedFolders = useRef<Set<string>>(new Set());
  const prefixSizeCacheKey = (targetPrefix: string) => `${sessionId}:${targetPrefix}`;

  const savePrefixSizeToLocalCache = (targetPrefix: string, totalBytes: number, fileCount: number) => {
    prefixSizeLocalCache.current[prefixSizeCacheKey(targetPrefix)] = { totalBytes, fileCount };
  };

  const cancelPrefixSizeJob = (jobId: string | null) => {
    if (!jobId) return;
    unclaimedResults.current.delete(jobId);
    invoke('cancel_prefix_size', { jobId }).catch(() => {});
  };

  const applyComputePrefixSizeResponse = (
    res: ComputePrefixSizeResponse,
    targetPrefix: string,
    onCached: (totalBytes: number, fileCount: number) => void,
  ) => {
    if (res.cached && res.totalBytes != null) {
      const fileCount = res.fileCount ?? 0;
      savePrefixSizeToLocalCache(targetPrefix, res.totalBytes, fileCount);
      onCached(res.totalBytes, fileCount);
    }
  };

  const claimResult = (jobId: string) => {
    const result = unclaimedResults.current.get(jobId);
    if (!result) return;
    unclaimedResults.current.delete(jobId);
    applyProgress(result);
  };

  const startFolderSizeScan = (folderKey: string) => {
    const generation = folderGenerationRef.current;
    invoke<ComputePrefixSizeResponse>('compute_prefix_size', { sessionId, prefix: folderKey })
      .then((res) => {
        if (generation !== folderGenerationRef.current) {
          cancelPrefixSizeJob(res.jobId);
          return;
        }
        folderJobRefs.current.set(res.jobId, folderKey);
        if (res.cached && res.totalBytes != null) {
          folderJobRefs.current.delete(res.jobId);
          folderRunningRef.current = Math.max(0, folderRunningRef.current - 1);
          applyComputePrefixSizeResponse(res, folderKey, (totalBytes, fileCount) => {
            setFolderSizes((prev) => ({
              ...prev,
              [folderKey]: { status: 'ready', totalBytes, fileCount },
            }));
          });
          drainFolderSizeQueue();
          return;
        }
        setFolderSizes((prev) => ({
          ...prev,
          [folderKey]: { status: 'loading' },
        }));
        claimResult(res.jobId);
      })
      .catch(() => {
        if (generation !== folderGenerationRef.current) return;
        setFolderSizes((prev) => ({
          ...prev,
          [folderKey]: { status: 'error' },
        }));
        folderRunningRef.current = Math.max(0, folderRunningRef.current - 1);
        drainFolderSizeQueue();
      });
  };

  const drainFolderSizeQueue = () => {
    while (
      folderRunningRef.current < FOLDER_SIZE_CONCURRENCY &&
      folderQueueRef.current.length > 0
    ) {
      const folderKey = folderQueueRef.current.shift();
      if (!folderKey) break;
      const existing = folderSizesRef.current[folderKey];
      if (existing?.status === 'ready' || existing?.status === 'loading') {
        continue;
      }
      folderRunningRef.current += 1;
      startFolderSizeScan(folderKey);
    }
  };

  const cancelInFlightFolderSizeJobs = () => {
    folderGenerationRef.current += 1;
    for (const jobId of folderJobRefs.current.keys()) {
      cancelPrefixSizeJob(jobId);
    }
    folderJobRefs.current.clear();
    folderQueueRef.current = [];
    folderRunningRef.current = 0;
    // Cancelled scans must be eligible to run again when returning to a folder,
    // and so must folders that changed.
    folderSizesRef.current = Object.fromEntries(
      Object.entries(folderSizesRef.current).filter(
        ([folderKey, entry]) => entry.status === 'ready' && !changedFolders.current.has(folderKey),
      ),
    );
    setFolderSizes(folderSizesRef.current);
  };

  const applyProgress = (progress: PrefixSizeProgress) => {
    const {
      jobId,
      totalBytes,
      fileCount,
      complete,
      cancelled,
      error,
    } = progress;

    if (jobId === prefixSizeJobRef.current) {
      if (!complete) {
        setPrefixSizeLoading(true);
        setPrefixSizeBytes(totalBytes);
        setPrefixFileCount(fileCount);
        return;
      }
      if (cancelled) return;
      setPrefixSizeLoading(false);
      if (error) {
        setPrefixSizeError(error);
        setPrefixSizeBytes(null);
        setPrefixFileCount(null);
      } else {
        setPrefixSizeError('');
        setPrefixSizeBytes(totalBytes);
        setPrefixFileCount(fileCount);
        savePrefixSizeToLocalCache(progress.prefix, totalBytes, fileCount);
      }
      return;
    }

    const folderKey = folderJobRefs.current.get(jobId);
    if (!folderKey) {
      if (complete && !cancelled) unclaimedResults.current.set(jobId, progress);
      return;
    }

    if (!complete) {
      setFolderSizes((prev) => ({
        ...prev,
        [folderKey]: { status: 'loading', totalBytes, fileCount },
      }));
      return;
    }

    folderJobRefs.current.delete(jobId);
    folderRunningRef.current = Math.max(0, folderRunningRef.current - 1);

    if (cancelled) {
      drainFolderSizeQueue();
      return;
    }

    if (!error) {
      savePrefixSizeToLocalCache(folderKey, totalBytes, fileCount);
    }
    setFolderSizes((prev) => ({
      ...prev,
      [folderKey]: error
        ? { status: 'error' }
        : { status: 'ready', totalBytes, fileCount },
    }));
    drainFolderSizeQueue();
  };

  useEffect(() => {
    const unsubs = [
      listen<PrefixSizeProgress>('prefix-size-progress', (ev) => applyProgress(ev.payload)),
      listen<TransferComplete>('transfer-complete', ({ payload }) => {
        if (payload.direction !== 'upload') return;
        const parts = payload.remoteKey.split('/').slice(0, -1);
        parts.forEach((_, i) => changedFolders.current.add(`${parts.slice(0, i + 1).join('/')}/`));
      }),
    ];
    return () => {
      unsubs.forEach((unsub) => unsub.then((fn) => fn()).catch(() => {}));
    };
  }, []);

  useEffect(() => {
    if (!isS3) {
      cancelPrefixSizeJob(prefixSizeJobRef.current);
      prefixSizeJobRef.current = null;
      setPrefixSizeLoading(false);
      setPrefixSizeBytes(null);
      setPrefixFileCount(null);
      setPrefixSizeError('');
      return;
    }
    if (loading) return;

    cancelPrefixSizeJob(prefixSizeJobRef.current);
    prefixSizeJobRef.current = null;
    setPrefixSizeError('');

    const localCached = prefixSizeLocalCache.current[prefixSizeCacheKey(prefix)];
    if (localCached) {
      setPrefixSizeBytes(localCached.totalBytes);
      setPrefixFileCount(localCached.fileCount);
      setPrefixSizeLoading(false);
    } else {
      setPrefixSizeLoading(true);
      setPrefixSizeBytes(null);
      setPrefixFileCount(null);
    }

    let active = true;
    invoke<ComputePrefixSizeResponse>('compute_prefix_size', { sessionId, prefix })
      .then((res) => {
        if (!active) {
          cancelPrefixSizeJob(res.jobId);
          return;
        }
        prefixSizeJobRef.current = res.jobId;
        applyComputePrefixSizeResponse(res, prefix, (totalBytes, fileCount) => {
          setPrefixSizeLoading(false);
          setPrefixSizeBytes(totalBytes);
          setPrefixFileCount(fileCount);
        });
        claimResult(res.jobId);
      })
      .catch((err) => {
        if (!active) return;
        setPrefixSizeLoading(false);
        setPrefixSizeError(String(err));
      });
    return () => {
      active = false;
      cancelPrefixSizeJob(prefixSizeJobRef.current);
      prefixSizeJobRef.current = null;
    };
  }, [prefix, objects, loading, sessionId, isS3]);

  useEffect(() => {
    if (!isS3) {
      cancelInFlightFolderSizeJobs();
      setFolderSizes({});
      return;
    }
    if (loading) return;

    // This listing is newer than the uploads, so the scans below count them.
    cancelInFlightFolderSizeJobs();
    for (const folderKey of changedFolders.current) {
      delete prefixSizeLocalCache.current[prefixSizeCacheKey(folderKey)];
    }
    changedFolders.current.clear();

    const folders = objects
      .filter((obj) => obj.objectType === 'folder')
      .map((obj) => obj.fullKey);

    const restoredFromCache: Record<string, FolderSizeEntry> = {};
    const toScan: string[] = [];

    for (const folderKey of folders) {
      if (folderSizesRef.current[folderKey]?.status === 'ready') {
        continue;
      }
      const cached = prefixSizeLocalCache.current[prefixSizeCacheKey(folderKey)];
      if (cached) {
        restoredFromCache[folderKey] = {
          status: 'ready',
          totalBytes: cached.totalBytes,
          fileCount: cached.fileCount,
        };
      } else {
        toScan.push(folderKey);
      }
    }

    if (Object.keys(restoredFromCache).length > 0) {
      setFolderSizes((prev) => ({ ...prev, ...restoredFromCache }));
    }

    folderQueueRef.current = toScan;
    drainFolderSizeQueue();
    return cancelInFlightFolderSizeJobs;
  }, [prefix, objects, loading, sessionId, isS3]);

  useEffect(() => {
    return () => {
      cancelPrefixSizeJob(prefixSizeJobRef.current);
      cancelInFlightFolderSizeJobs();
    };
  }, []);

  return { prefixSizeBytes, prefixFileCount, prefixSizeLoading, prefixSizeError, folderSizes };
}
