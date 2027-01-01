import { test, expect, mock, beforeEach, afterEach, setSystemTime } from 'bun:test';
import { hookHarness, flush } from './harness';
const harness = hookHarness();
let handler: ((event: { payload: any }) => void) | undefined;
mock.module('@tauri-apps/api/event', () => ({ listen: async (_: string, fn: any) => { handler = fn; return () => { handler = undefined; }; } }));
const { useRefreshAfterTransfers, isInsideFolder } = await import('../../src/hooks/useRefreshAfterTransfers');

// One timer at a time is all the hook uses, so a single slot is a faithful clock.
const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
let now = 0, timer: { at: number; fn: () => void } | undefined;
const advance = (ms: number) => {
  now += ms; setSystemTime(now);
  if (timer && timer.at <= now) { const { fn } = timer; timer = undefined; fn(); }
};
beforeEach(() => {
  now = 1_000_000; timer = undefined; setSystemTime(now);
  globalThis.setTimeout = ((fn: () => void, ms: number) => { timer = { at: now + ms, fn }; return 1; }) as any;
  globalThis.clearTimeout = (() => { timer = undefined; }) as any;
});
afterEach(() => { Object.assign(globalThis, real); setSystemTime(); });

const upload = (remoteKey: string) => handler!({ payload: { remoteKey, localPath: '/tmp/x', direction: 'upload' } });

test('a batch of uploads into the shown folder refreshes it once', () => {
  let refreshed = 0;
  harness.render(() => useRefreshAfterTransfers('upload', 'docs/', () => { refreshed++; }));
  upload('docs/a'); advance(200); upload('docs/sub/b'); advance(499);
  expect(refreshed).toBe(0);
  advance(1);
  expect(refreshed).toBe(1);
  harness.unmount();
});

test('a long run of small files still refreshes now and then', () => {
  let refreshed = 0;
  harness.render(() => useRefreshAfterTransfers('upload', '', () => { refreshed++; }));
  for (let i = 0; i < 60; i++) { upload(`f${i}`); advance(100); }
  expect(refreshed).toBe(1);
  harness.unmount();
});

test('other folders, other directions and a closed pane do not refresh', async () => {
  let refreshed = 0;
  harness.render(() => useRefreshAfterTransfers('upload', 'docs/', () => { refreshed++; }));
  upload('docs2/a'); upload('b');
  handler!({ payload: { remoteKey: 'docs/a', localPath: 'docs/a', direction: 'download' } });
  advance(10_000);
  upload('docs/a');
  harness.unmount(); await flush();
  advance(10_000);
  expect(refreshed).toBe(0);
  expect(handler).toBeUndefined();
});

test('a path belongs to a folder whatever the separators', () => {
  expect(isInsideFolder('/home/u', '/home/u/a.txt')).toBe(true);
  expect(isInsideFolder('/home/u/', '/home/u2/a.txt')).toBe(false);
  expect(isInsideFolder('/', '/a.txt')).toBe(true);
  expect(isInsideFolder('C:\\Users\\u', 'C:\\Users\\u/a.txt')).toBe(true);
});
