import { describe, expect, test } from 'bun:test';
import { runAgeLabel, summarizeRun, filterSyncRuns, isRiskyRun } from '../../src/components/SyncRunHistory';
import type { SyncRunRecord } from '../../src/types';

const NOW = 1_700_000_000_000;

const record = (patch: Partial<SyncRunRecord> = {}): SyncRunRecord => ({
  id: 'run-1',
  profileId: 'profile-1',
  profileName: 'Nightly backup',
  direction: 'localToRemote',
  trigger: 'manual',
  startedAtMs: NOW - 60_000,
  finishedAtMs: NOW,
  succeeded: true,
  uploads: 3,
  downloads: 0,
  deletes: 0,
  failures: 0,
  deletedPaths: [],
  errors: [],
  ...patch,
});

// The unattended case is the reason this log exists: a scheduled run that
// removed files has to be unmistakable in the list.
test('a scheduled run that deleted files is flagged unattended and deleting', () => {
  const flags = summarizeRun(record({
    trigger: 'schedule',
    deletes: 2,
    deletedPaths: ['old/a.bin', 'old/b.bin'],
  }));
  expect(flags.unattended).toBe(true);
  expect(flags.hasDeletions).toBe(true);
  expect(flags.failed).toBe(false);
});

test('a manual clean run is neither unattended nor deleting', () => {
  const flags = summarizeRun(record());
  expect(flags.unattended).toBe(false);
  expect(flags.hasDeletions).toBe(false);
  expect(flags.failed).toBe(false);
});

test('a run with failures is flagged failed', () => {
  const flags = summarizeRun(record({ succeeded: false, failures: 1, errors: ['a.bin: timeout'] }));
  expect(flags.failed).toBe(true);
  expect(flags.errorsCapped).toBe(false);
});

// The backend caps the detail lists at 200 while the counts stay exact, so the
// UI must know the list is partial instead of presenting it as everything.
test('a capped path list is reported as capped, an exact one is not', () => {
  expect(summarizeRun(record({ deletes: 500, deletedPaths: ['a', 'b'] })).pathsCapped).toBe(true);
  expect(summarizeRun(record({ deletes: 2, deletedPaths: ['a', 'b'] })).pathsCapped).toBe(false);
  expect(summarizeRun(record({ deletes: 0, deletedPaths: [] })).pathsCapped).toBe(false);
});

test('a capped error list is reported as capped', () => {
  expect(summarizeRun(record({ failures: 300, errors: ['e1'], succeeded: false })).errorsCapped).toBe(true);
  expect(summarizeRun(record({ failures: 1, errors: ['e1'], succeeded: false })).errorsCapped).toBe(false);
  expect(summarizeRun(record({ failures: 0, errors: [] })).errorsCapped).toBe(false);
});

// A scheduled run that hit its delete budget performed NO deletions. Reviewing
// it later must not read like an empty, quiet sync: the flag is the only place
// the row can know "0" meant "refused" rather than "nothing to do".
test('a scheduled run over budget is flagged deletes-skipped, a normal one is not', () => {
  const refused = summarizeRun(record({
    trigger: 'schedule',
    deletes: 0,
    deletedPaths: [],
    deletesBlocked: { planned: 412, cap: 25 },
  }));
  expect(refused.deletesSkipped).toBe(true);
  expect(refused.unattended).toBe(true);

  // Uncapped runs — including scheduled ones that deleted freely.
  expect(summarizeRun(record()).deletesSkipped).toBe(false);
  expect(summarizeRun(record({ deletes: 2, deletedPaths: ['a', 'b'] })).deletesSkipped).toBe(false);
});

test('run age labels cover each unit and fall back to a date when old', () => {
  expect(runAgeLabel(NOW - 2_000, NOW)).toBe('just now');
  expect(runAgeLabel(NOW - 30_000, NOW)).toBe('30s ago');
  expect(runAgeLabel(NOW - 5 * 60_000, NOW)).toBe('5m ago');
  expect(runAgeLabel(NOW - 3 * 3_600_000, NOW)).toBe('3h ago');
  expect(runAgeLabel(NOW - 2 * 86_400_000, NOW)).toBe('2d ago');
  expect(runAgeLabel(NOW - 400 * 86_400_000, NOW)).toBe(new Date(NOW - 400 * 86_400_000).toLocaleDateString());
});

describe('filterSyncRuns — the risky view', () => {
  test('deletions, failures, or withheld deletes make a run risky', () => {
    expect(isRiskyRun(record({ deletes: 1, deletedPaths: ['old' ] }))).toBe(true);
    expect(isRiskyRun(record({ failures: 1, errors: ['a.bin: timeout' ], succeeded: false }))).toBe(true);
    expect(isRiskyRun(record({ deletesBlocked: { planned: 40, cap: 5 } }))).toBe(true);
    expect(isRiskyRun(record())).toBe(false);
  });

  test('"all" returns every run in order; "risky" keeps only the risky ones', () => {
    const clean = record({ id: 'run-clean' });
    const deleting = record({ id: 'run-deleting', deletes: 2, deletedPaths: ['old'] });
    const blocked = record({ id: 'run-blocked', deletesBlocked: { planned: 40, cap: 0 } });
    const failed = record({ id: 'run-failed', failures: 1, succeeded: false, errors: ['x'] });
    const runs = [clean, deleting, blocked, failed];

    expect(filterSyncRuns(runs, 'all')).toEqual(runs);
    expect(filterSyncRuns(runs, 'risky').map((r) => r.id)).toEqual([
      'run-deleting',
      'run-blocked',
      'run-failed',
    ]);
  });

  test('the risky view of a fully clean log is empty', () => {
    const runs = [record({ id: 'a' }), record({ id: 'b' })];
    expect(filterSyncRuns(runs, 'risky')).toEqual([]);
  });
});

// A cancel is the user's choice, not a failure: the row says cancelled.
test('a cancelled run without failures is cancelled, not failed', () => {
  const flags = summarizeRun(record({ succeeded: false, cancelled: true }));
  expect(flags.cancelled).toBe(true);
  expect(flags.failed).toBe(false);
});

test('a cancelled run that also had failures still reads as failed', () => {
  const flags = summarizeRun(record({ succeeded: false, cancelled: true, failures: 1, errors: ['a.bin: timeout'] }));
  expect(flags.cancelled).toBe(true);
  expect(flags.failed).toBe(true);
});
