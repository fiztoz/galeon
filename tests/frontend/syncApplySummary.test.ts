import { expect, test } from 'bun:test';
import { summary } from '../../src/components/SyncApplyStatus';
import type { SyncRunOutcome } from '../../src/types';

const outcome = (patch: Partial<SyncRunOutcome> = {}): SyncRunOutcome => ({
  uploads: 0,
  downloads: 0,
  deletes: 0,
  deletedPaths: [],
  failures: [],
  cancelled: false,
  notRun: 0,
  ...patch,
});

test('a clean run says what it did', () => {
  expect(summary(outcome({ uploads: 3, deletes: 1 }))).toBe('Synced: 3 uploaded, 1 deleted');
});

test('a cancelled run says what ran and what did not', () => {
  expect(summary(outcome({ uploads: 2, cancelled: true, notRun: 5 })))
    .toBe("Sync cancelled: 2 uploaded; 5 items didn't run");
});

test('a run cancelled before anything moved says nothing changed', () => {
  expect(summary(outcome({ cancelled: true, notRun: 1 })))
    .toBe("Sync cancelled: nothing changed; 1 item didn't run");
});

test('a cancelled run with failures counts them too', () => {
  expect(summary(outcome({ downloads: 1, cancelled: true, notRun: 2, failures: ['a: x'] })))
    .toBe("Sync cancelled: 1 downloaded; 2 items didn't run; 1 failed");
});
