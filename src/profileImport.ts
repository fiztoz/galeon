/**
 * Importing one or more profile files in a single action.
 *
 * Each file stays its own import: previewed on its own, then applied with the
 * content hash from that preview (AGENTS.md §3.6). Files are applied one after
 * another, so a name used in two files goes through the same conflict rule as a
 * name that was already saved. A bad file never stops the others.
 */

export interface ProfileImportResult {
  imported: number;
  skipped: number;
  renamed: number;
  overwritten: number;
  totalInFile: number;
  messages: string[];
}

export interface ProfileImportPreview {
  includesSecrets: boolean;
  total: number;
  profileNames: string[];
  dangerSslBypassCount: number;
  profilesWithSecrets: number;
  contentHash: string;
}

/** A chosen file that parsed and can be imported. */
export interface ReadyFile {
  path: string;
  name: string;
  preview: ProfileImportPreview;
}

/** A chosen file that could not be read, or whose import failed. */
export interface FailedFile {
  path: string;
  name: string;
  error: string;
}

export interface AppliedFile {
  name: string;
  result: ProfileImportResult;
}

export interface ImportSummary {
  message: string;
  details: string[];
  /** True when at least one chosen file was left out. */
  incomplete: boolean;
}

/** Notes shown after an import. Files that failed are always listed in full. */
const MAX_NOTES = 8;

export const fileNameOf = (path: string): string => path.split(/[/\\]/).pop() || path;

/** Preview every file, in file-name order so conflicts between files resolve predictably. */
export async function previewFiles(
  paths: string[],
  preview: (path: string) => Promise<ProfileImportPreview>,
): Promise<{ ready: ReadyFile[]; failed: FailedFile[] }> {
  const files = paths
    .map((path) => ({ path, name: fileNameOf(path) }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const ready: ReadyFile[] = [];
  const failed: FailedFile[] = [];
  for (const file of files) {
    try {
      ready.push({ ...file, preview: await preview(file.path) });
    } catch (err: unknown) {
      failed.push({ ...file, error: String(err) });
    }
  }
  return { ready, failed };
}

/** Secrets need a yes from the user, and a bad file should be seen before the rest go in. */
export const needsReview = (ready: ReadyFile[], unreadable: FailedFile[]): boolean =>
  unreadable.length > 0 || ready.some((file) => file.preview.includesSecrets);

/** Apply files one at a time; a failure is recorded and the rest still run. */
export async function applyFiles(
  files: ReadyFile[],
  apply: (file: ReadyFile) => Promise<ProfileImportResult>,
): Promise<{ applied: AppliedFile[]; failed: FailedFile[] }> {
  const applied: AppliedFile[] = [];
  const failed: FailedFile[] = [];
  for (const file of files) {
    try {
      applied.push({ name: file.name, result: await apply(file) });
    } catch (err: unknown) {
      failed.push({ path: file.path, name: file.name, error: String(err) });
    }
  }
  return { applied, failed };
}

/** One line per failed file. The name is left out when only one file was chosen. */
export const describeFailures = (failed: FailedFile[], chosenCount: number): string[] =>
  failed.map((file) => (chosenCount === 1 ? file.error : `${file.name}: ${file.error}`));

export function summarizeImport(applied: AppliedFile[], failed: FailedFile[]): ImportSummary {
  const chosenCount = applied.length + failed.length;
  const sum = (pick: (result: ProfileImportResult) => number) =>
    applied.reduce((total, file) => total + pick(file.result), 0);

  const parts = (
    [
      [sum((r) => r.imported), 'new'],
      [sum((r) => r.overwritten), 'overwritten'],
      [sum((r) => r.renamed), 'renamed'],
      [sum((r) => r.skipped), 'skipped'],
    ] as const
  )
    .filter(([count]) => count > 0)
    .map(([count, label]) => `${count} ${label}`);
  const source = `${sum((r) => r.totalInFile)} in ${
    applied.length === 1 ? 'file' : `${applied.length} files`
  }`;
  const outcome =
    parts.length === 0
      ? `No profiles applied (${source}).`
      : `Imported ${parts.join(', ')} (${source}).`;
  const missed =
    failed.length === 0
      ? ''
      : ` ${failed.length} file${failed.length === 1 ? ' was' : 's were'} not imported.`;

  const notes = applied.flatMap((file) =>
    file.result.messages.map((note) => (chosenCount === 1 ? note : `${file.name}: ${note}`)),
  );
  const hiddenNotes = notes.length - MAX_NOTES;
  return {
    message: outcome + missed,
    incomplete: failed.length > 0,
    details: [
      ...describeFailures(failed, chosenCount),
      ...notes.slice(0, MAX_NOTES),
      ...(hiddenNotes > 0 ? [`…and ${hiddenNotes} more`] : []),
    ],
  };
}
