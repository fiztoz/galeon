import { expect, test } from 'bun:test';
import { syncDiffRows } from '../../src/syncDiffRows';
import type { SyncPlanEntry } from '../../src/syncModel';

const entry = (relativePath: string, action: SyncPlanEntry['action']): SyncPlanEntry => ({
  relativePath,
  action,
  reason: 'new',
  localSize: 1,
  remoteSize: null,
  localModified: null,
  remoteModified: null,
  direction: 'localToRemote',
});

test('groups come in a fixed order, each opened by a header with its count', () => {
  const rows = syncDiffRows([
    entry('c.txt', 'skip'),
    entry('a.txt', 'upload'),
    entry('old.txt', 'deleteRemote'),
    entry('b.txt', 'upload'),
  ]);
  expect(rows.map((r) => (r.kind === 'header' ? `[${r.action} ${r.count}]` : r.entry.relativePath))).toEqual([
    '[upload 2]', 'a.txt', 'b.txt',
    '[deleteRemote 1]', 'old.txt',
    '[skip 1]', 'c.txt',
  ]);
});

test('entry rows know where their group box starts and ends', () => {
  const rows = syncDiffRows([entry('a', 'upload'), entry('b', 'upload'), entry('c', 'upload')]);
  const entries = rows.filter((r) => r.kind === 'entry');
  expect(entries.map((r) => r.kind === 'entry' && [r.first, r.last])).toEqual([
    [true, false],
    [false, false],
    [false, true],
  ]);
});

test('row keys are unique, so the windowed list keeps rows apart', () => {
  const rows = syncDiffRows([entry('a', 'upload'), entry('a', 'skip'), entry('b', 'upload')]);
  expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
});

test('an empty plan has no rows', () => {
  expect(syncDiffRows([])).toEqual([]);
});
