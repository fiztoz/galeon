import { expect, test } from 'bun:test';
import { findTransferRow, newRowKey, withoutRow } from '../../src/transferRows';
import type { TransferState } from '../../src/components/TransferManager';

const row = (id: string, remoteKey: string, status: TransferState['status'] = 'active'): TransferState => ({
  id,
  remoteKey,
  bytesTransferred: 0,
  totalBytes: 0,
  percentage: 0,
  bytesPerSecond: 0,
  status,
  direction: 'upload',
});

test('two transfers of the same key are two rows, found by id', () => {
  const rows = { t1: row('t1', 'docs/a.txt'), t2: row('t2', 'docs/a.txt') };
  expect(findTransferRow(rows, 't1', 'docs/a.txt')).toBe('t1');
  expect(findTransferRow(rows, 't2', 'docs/a.txt')).toBe('t2');
});

test('an id that has no row yet matches nothing, even if the key does', () => {
  // A new transfer of a key already in the drawer must not overwrite the old row.
  const rows = { t1: row('t1', 'docs/a.txt', 'completed') };
  expect(findTransferRow(rows, 't9', 'docs/a.txt')).toBeUndefined();
});

test('an event without an id goes to the newest unfinished row for its key', () => {
  const rows = {
    t1: row('t1', 'docs/a.txt', 'completed'),
    t2: row('t2', 'docs/a.txt', 'active'),
    t3: row('t3', 'docs/b.txt', 'active'),
  };
  expect(findTransferRow(rows, undefined, 'docs/a.txt')).toBe('t2');
});

test('an event without an id falls back to a finished row, then to nothing', () => {
  const rows = { t1: row('t1', 'docs/a.txt', 'completed') };
  expect(findTransferRow(rows, undefined, 'docs/a.txt')).toBe('t1');
  expect(findTransferRow(rows, undefined, 'docs/z.txt')).toBeUndefined();
});

test('a new row is keyed by id, or by remote key when there is none', () => {
  expect(newRowKey('t1', 'docs/a.txt')).toBe('t1');
  expect(newRowKey(undefined, 'docs/a.txt')).toBe('docs/a.txt');
});

test('removing a row leaves the others alone', () => {
  const rows = { t1: row('t1', 'a'), t2: row('t2', 'a') };
  expect(Object.keys(withoutRow(rows, 't1'))).toEqual(['t2']);
  expect(withoutRow(rows, 'missing')).toBe(rows);
});
