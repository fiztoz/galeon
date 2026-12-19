import { test, expect, mock } from 'bun:test';

let listed: unknown[] = [];
const invoked: Array<{ command: string; args: unknown }> = [];

mock.module('@tauri-apps/api/core', () => ({
  invoke: (command: string, args?: unknown) => {
    invoked.push({ command, args });
    if (command === 'list_folder_files') return Promise.resolve(listed);
    return Promise.resolve(undefined);
  },
}));

const { folderDownloadRoot, folderDownloadTargets, planFolderDownload } = await import('../../src/folderDownload');

const files = [
  { remoteKey: 'photos/a.jpg', relativePath: 'a.jpg', sizeBytes: 1 },
  { remoteKey: 'photos/2024/b.jpg', relativePath: '2024/b.jpg', sizeBytes: 2 },
];

test('folderDownloadRoot puts the folder under the destination', () => {
  expect(folderDownloadRoot('/Users/me/Downloads', 'photos')).toBe('/Users/me/Downloads/photos');
  expect(folderDownloadRoot('/Users/me/Downloads/', 'photos/')).toBe('/Users/me/Downloads/photos');
  expect(folderDownloadRoot('C:\\Users\\me\\Downloads\\', 'photos')).toBe('C:\\Users\\me\\Downloads/photos');
});

test('folderDownloadTargets keeps each file under its subfolder', () => {
  expect(folderDownloadTargets('/dl', 'photos', files)).toEqual([
    { remoteKey: 'photos/a.jpg', localPath: '/dl/photos/a.jpg' },
    { remoteKey: 'photos/2024/b.jpg', localPath: '/dl/photos/2024/b.jpg' },
  ]);
});

test('planFolderDownload lists the folder by its key and skips checks for a new destination', async () => {
  listed = files;
  invoked.length = 0;
  const checked: string[] = [];
  const plan = await planFolderDownload('s1', { fullKey: 'photos/', name: 'photos' }, '/dl', async (path) => {
    checked.push(path);
    return false;
  });
  expect(invoked[0]).toEqual({ command: 'list_folder_files', args: { sessionId: 's1', prefix: 'photos/' } });
  expect(checked).toEqual(['/dl/photos']);
  expect(plan.ready.map((t) => t.localPath)).toEqual(['/dl/photos/a.jpg', '/dl/photos/2024/b.jpg']);
  expect(plan.conflicts).toEqual([]);
});

test('planFolderDownload reports files that already exist as conflicts', async () => {
  listed = files;
  const existing = new Set(['/dl/photos', '/dl/photos/a.jpg']);
  const plan = await planFolderDownload('s1', { fullKey: 'photos/', name: 'photos' }, '/dl', async (path) => existing.has(path));
  expect(plan.conflicts).toEqual([{ remoteKey: 'photos/a.jpg', localPath: '/dl/photos/a.jpg', direction: 'download' }]);
  expect(plan.ready).toEqual([{ remoteKey: 'photos/2024/b.jpg', localPath: '/dl/photos/2024/b.jpg' }]);
});

test('an empty folder plans nothing', async () => {
  listed = [];
  const plan = await planFolderDownload('s1', { fullKey: 'empty/', name: 'empty' }, '/dl', async () => false);
  expect(plan).toEqual({ ready: [], conflicts: [] });
});
