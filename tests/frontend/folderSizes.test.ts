import { test, expect, mock } from 'bun:test';
import { hookHarness, flush } from './harness';
const harness = hookHarness();
const requests: { prefix: string; resolve: (value: unknown) => void }[] = [];
const cancelled: string[] = [];
mock.module('@tauri-apps/api/core', () => ({ invoke: (command: string, args: any) => {
  if (command === 'cancel_prefix_size') { cancelled.push(args.jobId); return Promise.resolve(); }
  return new Promise(resolve => requests.push({ prefix: args.prefix, resolve }));
} }));
const handlers: Record<string, (event: { payload: any }) => void> = {};
mock.module('@tauri-apps/api/event', () => ({ listen: async (name: string, handler: any) => { handlers[name] = handler; return () => {}; } }));
const finish = (jobId: string, prefix: string, totalBytes: number, fileCount: number) =>
  handlers['prefix-size-progress']({ payload: { jobId, prefix, totalBytes, fileCount, complete: true, cancelled: false } });
const { useFolderSizes } = await import('../../src/hooks/useFolderSizes');
test('late size responses are cancelled after navigation and unmount', async () => {
  const objects = [{name: 'child', fullKey: 'old/child/', objectType: 'folder' as const, sizeBytes: null, lastModified: null}];
  harness.render(() => useFolderSizes('test', 'old/', true, false, objects));
  const oldRequests = requests.splice(0);
  harness.render(() => useFolderSizes('test', 'new/', true, true, objects));
  for (const [i, request] of oldRequests.entries()) request.resolve({jobId: `old-${i}`, cached: false});
  await flush();
  expect(cancelled.sort()).toEqual(oldRequests.map((_, i) => `old-${i}`).sort());
  harness.render(() => useFolderSizes('test', 'new/', true, false, []));
  const newRequests = requests.splice(0);
  harness.unmount();
  newRequests.forEach((request, i) => request.resolve({jobId: `new-${i}`, cached: false}));
  await flush();
  for (const [i] of newRequests.entries()) expect(cancelled).toContain(`new-${i}`);
});

test('a total that is ready before its job id arrives is still shown', async () => {
  const folders = [{name: 'child', fullKey: 'child/', objectType: 'folder' as const, sizeBytes: null, lastModified: null}];
  const render = () => harness.render(() => useFolderSizes('test', '', true, false, folders));
  render();
  const [bucket, child] = requests.splice(0);
  finish('bucket-job', '', 7, 2); finish('child-job', 'child/', 5, 1);
  bucket.resolve({jobId: 'bucket-job', cached: false}); child.resolve({jobId: 'child-job', cached: false});
  await flush();
  const hook = render();
  expect(hook.prefixSizeLoading).toBe(false);
  expect([hook.prefixSizeBytes, hook.prefixFileCount]).toEqual([7, 2]);
  expect(hook.folderSizes['child/']).toEqual({status: 'ready', totalBytes: 5, fileCount: 1});
  harness.unmount();
});

test('after an upload, a refreshed listing asks again for the totals that changed', async () => {
  const folder = (name: string) => ({name, fullKey: `${name}/`, objectType: 'folder' as const, sizeBytes: null, lastModified: null});
  let objects = [folder('a'), folder('b')];
  const render = () => harness.render(() => useFolderSizes('test', '', true, false, objects));
  const answer = async () => {
    const asked = requests.splice(0);
    asked.forEach(({prefix, resolve}) => resolve({jobId: '', cached: true, totalBytes: 0, fileCount: 0}));
    await flush();
    return asked.map(({prefix}) => prefix);
  };
  render();
  expect(await answer()).toEqual(['', 'a/', 'b/']);

  objects = [...objects]; render();
  expect(await answer()).toEqual(['']);

  handlers['transfer-complete']({ payload: { remoteKey: 'a/deep/new.bin', localPath: '/new.bin', direction: 'upload' } });
  objects = [...objects]; render();
  expect(await answer()).toEqual(['', 'a/']);
  harness.unmount();
});
