import { expect, test } from 'bun:test';
import {
  applyFiles,
  describeFailures,
  fileNameOf,
  needsReview,
  previewFiles,
  summarizeImport,
  type ProfileImportPreview,
  type ProfileImportResult,
  type ReadyFile,
} from '../../src/profileImport';

const preview = (patch: Partial<ProfileImportPreview> = {}): ProfileImportPreview => ({
  includesSecrets: false,
  total: 1,
  profileNames: ['Prod'],
  dangerSslBypassCount: 0,
  profilesWithSecrets: 0,
  contentHash: 'hash',
  ...patch,
});

const result = (patch: Partial<ProfileImportResult> = {}): ProfileImportResult => ({
  imported: 0,
  skipped: 0,
  renamed: 0,
  overwritten: 0,
  totalInFile: 0,
  messages: [],
  ...patch,
});

const ready = (name: string, hash = 'hash'): ReadyFile => ({
  path: `/exports/${name}`,
  name,
  preview: preview({ contentHash: hash }),
});

test('file names come from both path styles', () => {
  expect(fileNameOf('/Users/me/work.json')).toBe('work.json');
  expect(fileNameOf('C:\\Users\\me\\work.json')).toBe('work.json');
});

test('a file that cannot be read does not stop the others', async () => {
  const { ready: files, failed } = await previewFiles(
    ['/x/c.json', '/x/a.json', '/x/b.json'],
    async (path) => {
      if (path === '/x/b.json') throw 'Export file is empty.';
      return preview({ contentHash: path });
    },
  );
  expect(files.map((f) => [f.name, f.preview.contentHash])).toEqual([
    ['a.json', '/x/a.json'],
    ['c.json', '/x/c.json'],
  ]);
  expect(failed).toEqual([{ path: '/x/b.json', name: 'b.json', error: 'Export file is empty.' }]);
});

test('files are handled in file-name order, whatever order the picker returned', async () => {
  const seen: string[] = [];
  await previewFiles(['/z/team 10.json', '/a/team 2.json', '/m/team 1.json'], async (path) => {
    seen.push(fileNameOf(path));
    return preview();
  });
  expect(seen).toEqual(['team 1.json', 'team 2.json', 'team 10.json']);
});

test('secrets or an unreadable file ask for a review; clean files do not', () => {
  const secret: ReadyFile = { ...ready('b.json'), preview: preview({ includesSecrets: true }) };
  const bad = { path: '/x/bad.json', name: 'bad.json', error: 'Export file is empty.' };
  expect(needsReview([ready('a.json'), ready('c.json')], [])).toBe(false);
  expect(needsReview([ready('a.json'), secret], [])).toBe(true);
  expect(needsReview([ready('a.json')], [bad])).toBe(true);
});

test('files are applied one at a time, each with its own preview hash', async () => {
  const log: string[] = [];
  const { applied, failed } = await applyFiles([ready('a.json', 'h1'), ready('b.json', 'h2')], async (file) => {
    log.push(`start ${file.name} ${file.preview.contentHash}`);
    await Promise.resolve();
    log.push(`end ${file.name}`);
    return result({ imported: 1, totalInFile: 1 });
  });
  expect(log).toEqual(['start a.json h1', 'end a.json', 'start b.json h2', 'end b.json']);
  expect(applied.map((f) => f.name)).toEqual(['a.json', 'b.json']);
  expect(failed).toEqual([]);
});

test('a file that fails to import is recorded and the rest still run', async () => {
  const { applied, failed } = await applyFiles(
    [ready('a.json'), ready('b.json'), ready('c.json')],
    async (file) => {
      if (file.name === 'b.json') throw 'Import file changed since preview.';
      return result({ imported: 1, totalInFile: 1 });
    },
  );
  expect(applied.map((f) => f.name)).toEqual(['a.json', 'c.json']);
  expect(failed.map((f) => [f.name, f.error])).toEqual([
    ['b.json', 'Import file changed since preview.'],
  ]);
});

test('one file reads as it always has', () => {
  expect(
    summarizeImport(
      [{ name: 'a.json', result: result({ imported: 2, renamed: 1, totalInFile: 2, messages: ['Renamed "A" → "A (imported)".'] }) }],
      [],
    ),
  ).toEqual({
    message: 'Imported 2 new, 1 renamed (2 in file).',
    incomplete: false,
    details: ['Renamed "A" → "A (imported)".'],
  });
  expect(summarizeImport([{ name: 'a.json', result: result({ totalInFile: 1 }) }], []).message)
    .toBe('No profiles applied (1 in file).');
});

test('several files add up, and notes say which file they are about', () => {
  expect(
    summarizeImport(
      [
        { name: 'a.json', result: result({ imported: 2, totalInFile: 2 }) },
        { name: 'b.json', result: result({ imported: 1, skipped: 1, totalInFile: 2, messages: ['Skipped existing profile "Prod".'] }) },
      ],
      [],
    ),
  ).toEqual({
    message: 'Imported 3 new, 1 skipped (4 in 2 files).',
    incomplete: false,
    details: ['b.json: Skipped existing profile "Prod".'],
  });
});

test('files that failed are counted and listed before any notes are cut', () => {
  const messages = Array.from({ length: 10 }, (_, i) => `note ${i}`);
  const { message, details, incomplete } = summarizeImport(
    [{ name: 'a.json', result: result({ imported: 10, totalInFile: 10, messages }) }],
    [{ path: '/x/bad.json', name: 'bad.json', error: 'Export file is empty.' }],
  );
  expect(message).toBe('Imported 10 new (10 in file). 1 file was not imported.');
  expect(incomplete).toBe(true);
  expect(details[0]).toBe('bad.json: Export file is empty.');
  expect(details).toHaveLength(10);
  expect(details[9]).toBe('…and 2 more');
});

test('a lone failure shows the error without the file name', () => {
  const failed = [{ path: '/x/bad.json', name: 'bad.json', error: 'Export file is empty.' }];
  expect(describeFailures(failed, 1)).toEqual(['Export file is empty.']);
  expect(describeFailures(failed, 3)).toEqual(['bad.json: Export file is empty.']);
});
