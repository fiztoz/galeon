import { test, expect, mock, beforeEach, afterAll } from 'bun:test';
import { hookHarness, flush } from './harness';

const harness = hookHarness();

/** Command name → what the backend answers. A thrown value is a rejection. */
type Backend = Record<string, (args?: any) => unknown>;
let backend: Backend = {};
let calls: string[] = [];

mock.module('@tauri-apps/api/core', () => ({
  Channel: class { onmessage: (value: number) => void = () => {}; },
  invoke: async (command: string, args?: unknown) => {
    calls.push(command);
    return backend[command]?.(args);
  },
}));

// The daily timer must neither keep the test process alive nor go unnoticed.
let timers: { fn: () => void; ms: number }[] = [];
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = ((fn: () => void, ms: number) => { timers.push({ fn, ms }); return 0; }) as any;
afterAll(() => { globalThis.setInterval = realSetInterval; });

const { useAppUpdate, describeUnfinishedWork, CHECK_INTERVAL_MS } = await import('../../src/hooks/useAppUpdate');

const idleWork = { transfers: 0, syncs: 0, deletes: 0, editors: 0 };
const render = () => harness.render(() => useAppUpdate());

/** Mount the hook and let settings load, then let any automatic check finish. */
async function mount(over: Backend = {}) {
  backend = {
    get_app_metadata: () => ({ updatesSupported: true }),
    get_app_settings: () => ({ onboardingComplete: true }),
    check_for_update: () => null,
    get_unfinished_work: () => idleWork,
    ...over,
  };
  render();
  await flush();
  render();
  await flush();
  return render();
}

beforeEach(() => { harness.unmount(); calls = []; timers = []; });

test('an automatic check that finds a release offers it', async () => {
  const updates = await mount({ check_for_update: () => '2.0.0' });
  expect(updates.state).toEqual({ phase: 'available', version: '2.0.0' });
  expect(timers.map((t) => t.ms)).toEqual([CHECK_INTERVAL_MS]);
});

test('no request is made when checks are off, unsupported, or on first launch', async () => {
  for (const over of [
    { get_app_settings: () => ({ onboardingComplete: true, updateChecksDisabled: true }) },
    { get_app_metadata: () => ({ updatesSupported: false }) },
    { get_app_settings: () => ({ onboardingComplete: false }) },
  ] as Backend[]) {
    harness.unmount();
    calls = [];
    await mount(over);
    expect(calls).not.toContain('check_for_update');
  }
});

test('only a check the user asked for reports a failure', async () => {
  const offline = { check_for_update: () => { throw 'offline'; } };
  const quiet = await mount(offline);
  expect(quiet.state).toEqual({ phase: 'idle' });

  await quiet.check();
  expect(render().state).toEqual({ phase: 'failed', message: 'offline', version: null });

  backend.check_for_update = () => null;
  await render().check();
  expect(render().state).toEqual({ phase: 'current' });
});

test('an automatic check that finds nothing still counts as checked', async () => {
  expect((await mount()).state).toEqual({ phase: 'current' });
});

test('installing reports progress, then waits for a restart', async () => {
  const updates = await mount({
    check_for_update: () => '2.0.0',
    install_update: ({ onPercent }: any) => {
      onPercent.onmessage(40);
      expect(render().state).toEqual({ phase: 'installing', version: '2.0.0', percent: 40 });
      return '2.0.0';
    },
  });
  await updates.install('2.0.0');
  expect(render().state).toEqual({ phase: 'ready', version: '2.0.0', interrupts: null });

  // The daily check must not replace "restart to finish" with a new offer.
  timers[0].fn();
  await flush();
  expect(render().state.phase).toBe('ready');
});

test('a failed install keeps the version so it can be retried', async () => {
  const updates = await mount({ install_update: () => { throw 'read-only'; } });
  await updates.install('2.0.0');
  expect(render().state).toEqual({ phase: 'failed', message: 'read-only', version: '2.0.0' });
});

test('restart goes ahead when idle and asks once when work is running', async () => {
  const updates = await mount({ install_update: () => '2.0.0' });
  await updates.install('2.0.0');
  await render().restart();
  expect(calls).toContain('restart_app');

  calls = [];
  backend.get_unfinished_work = () => ({ ...idleWork, transfers: 2 });
  await render().restart();
  expect(calls).not.toContain('restart_app');
  expect(render().state).toMatchObject({ phase: 'ready', interrupts: '2 transfers' });

  // "Later" drops the warning, so the next restart asks about that moment.
  render().hideNotice();
  expect(render().state).toMatchObject({ interrupts: null });
  await render().restart();
  await render().restart();
  expect(calls.filter((c) => c === 'restart_app')).toHaveLength(1);
});

test('a restart that fails can be retried', async () => {
  const updates = await mount({ install_update: () => '2.0.0', restart_app: () => { throw 'blocked'; } });
  await updates.install('2.0.0');
  await render().restart();
  expect(render().state).toEqual({ phase: 'failed', message: 'blocked', version: '2.0.0' });
});

test('turning checks off is saved without dropping other settings', async () => {
  let saved: any;
  const updates = await mount({
    get_app_settings: () => ({ onboardingComplete: true, theme: 'dark' }),
    save_app_settings: ({ settings }: any) => { saved = settings; },
  });
  await updates.setAutoCheck(false);
  expect(saved).toEqual({ onboardingComplete: true, theme: 'dark', updateChecksDisabled: true });
  expect(render().autoCheck).toBe(false);
});

test('unfinished work reads as a sentence', () => {
  expect(describeUnfinishedWork(idleWork)).toBeNull();
  expect(describeUnfinishedWork({ ...idleWork, transfers: 1 })).toBe('1 transfer');
  expect(describeUnfinishedWork({ transfers: 2, syncs: 1, deletes: 0, editors: 1 }))
    .toBe('2 transfers, 1 sync and 1 open editor');
});
