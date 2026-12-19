/**
 * Downloading a remote folder as a tree.
 *
 * The backend's `list_folder_files` walks the folder (no listing cap) and
 * returns every file with its path relative to the folder. This module maps
 * those onto a local destination — `<destination>/<folder name>/<relative path>`
 * — and splits them into ready downloads and ones that would overwrite a file.
 */
import { invoke } from '@tauri-apps/api/core';
import type { PendingConflict } from './hooks/useUploadPipeline';

/** Mirrors `FolderFile` in `src-tauri/src/types.rs`. */
export interface FolderFile {
  remoteKey: string;
  relativePath: string;
  sizeBytes: number;
}

export interface DownloadTarget {
  remoteKey: string;
  localPath: string;
}

/** Join path parts with `/`, without doubling separators at the seams. */
const joinLocal = (base: string, ...parts: string[]) =>
  [base.replace(/[/\\]+$/, ''), ...parts.map((p) => p.replace(/^[/\\]+|[/\\]+$/g, ''))]
    .filter((p, i) => i === 0 || p !== '')
    .join('/');

/** The local folder a remote folder lands in: `<destination>/<folder name>`. */
export const folderDownloadRoot = (destination: string, folderName: string) =>
  joinLocal(destination, folderName);

/** Where each file of the folder goes on disk, keeping its subfolders. */
export const folderDownloadTargets = (
  destination: string,
  folderName: string,
  files: FolderFile[],
): DownloadTarget[] => {
  const root = folderDownloadRoot(destination, folderName);
  return files.map((file) => ({ remoteKey: file.remoteKey, localPath: joinLocal(root, file.relativePath) }));
};

export interface FolderDownloadPlan {
  ready: DownloadTarget[];
  conflicts: PendingConflict[];
}

/**
 * List a remote folder and plan its download under `destination`.
 *
 * Files are checked for an existing local copy only when the folder already
 * exists locally; a fresh destination cannot conflict, and skipping the checks
 * keeps a large folder from costing one round trip per file.
 */
export const planFolderDownload = async (
  sessionId: string,
  folder: { fullKey: string; name: string },
  destination: string,
  fileExists: (path: string) => Promise<boolean>,
): Promise<FolderDownloadPlan> => {
  const files = await invoke<FolderFile[]>('list_folder_files', { sessionId, prefix: folder.fullKey });
  const targets = folderDownloadTargets(destination, folder.name, files);
  if (!(await fileExists(folderDownloadRoot(destination, folder.name)))) {
    return { ready: targets, conflicts: [] };
  }
  const plan: FolderDownloadPlan = { ready: [], conflicts: [] };
  for (const target of targets) {
    if (await fileExists(target.localPath)) {
      plan.conflicts.push({ ...target, direction: 'download' });
    } else {
      plan.ready.push(target);
    }
  }
  return plan;
};
