import { Select } from './Select';
import React, { useState } from 'react';
import { ModalSurface } from './ModalSurface';
import { invoke } from '@tauri-apps/api/core';
import { save, open } from '@tauri-apps/plugin-dialog';
import { ConnectionProfile } from '../types';
import { AlertTriangle, Download, Upload } from 'lucide-react';
import {
  applyFiles,
  describeFailures,
  needsReview,
  previewFiles,
  summarizeImport,
  type FailedFile,
  type ImportSummary,
  type ProfileImportPreview,
  type ProfileImportResult,
  type ReadyFile,
} from '../profileImport';

type CollisionStrategy = 'skip' | 'overwrite' | 'rename';

/** Modal + in-flight state for export/import (avoids a boolean soup). */
type IoState =
  | { kind: 'idle' }
  | {
      kind: 'export';
      selectedIds: ReadonlySet<string>;
      /** One combined file, or one file per profile in a chosen folder. */
      layout: 'combined' | 'separate';
      includeSecrets: boolean;
      busy: boolean;
      error: string;
    }
  | {
      kind: 'import';
      phase: 'options';
      strategy: CollisionStrategy;
      busy: boolean;
      error: string;
    }
  | {
      /** Shown when a chosen file holds secrets or could not be read. */
      kind: 'import';
      phase: 'review';
      strategy: CollisionStrategy;
      ready: ReadyFile[];
      unreadable: FailedFile[];
      busy: boolean;
      error: string;
    };

export interface ProfileImportExportProps {
  profiles: ConnectionProfile[];
  selectedProfileId: string | null;
  onReloadProfiles?: () => Promise<void>;
  /** Parent clears form after import so stale fields cannot clobber imported profiles. */
  onImportComplete?: () => void;
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

/** Save one file with every chosen profile. Null when the user closes the picker. */
const exportCombined = async (
  profileIds: string[],
  includeSecrets: boolean,
): Promise<string[] | null> => {
  const stamp = new Date().toISOString().slice(0, 10);
  const path = await save({
    defaultPath: `galeon-profile${profileIds.length === 1 ? '' : 's'}-${stamp}.json`,
    filters: [{ name: 'JSON', extensions: ['json'] }],
    title: 'Export connection profiles',
  });
  if (!path) return null;
  await invoke('export_profiles', { path, profileIds, includeSecrets });
  return [path];
};

/** Save one file per profile into a folder. Null when the user closes the picker. */
const exportSeparately = async (
  profileIds: string[],
  includeSecrets: boolean,
): Promise<string[] | null> => {
  const folder = await open({
    directory: true,
    multiple: false,
    title: 'Choose a folder for the export files',
  });
  if (!folder) return null;
  return invoke<string[]>('export_profiles_separately', { folder, profileIds, includeSecrets });
};

const MAX_NAMES_PER_FILE = 20;

/** What the chosen files hold, and which of them cannot be imported. */
const ImportReview: React.FC<{ ready: ReadyFile[]; unreadable: FailedFile[] }> = ({
  ready,
  unreadable,
}) => {
  const sum = (pick: (preview: ProfileImportPreview) => number) =>
    ready.reduce((total, file) => total + pick(file.preview), 0);
  const total = sum((p) => p.total);
  const withSecrets = sum((p) => p.profilesWithSecrets);
  const sslBypassed = sum((p) => p.dangerSslBypassCount);
  const hasSecrets = ready.some((file) => file.preview.includesSecrets);

  return (
    <div className="mb-4 space-y-3">
      {(hasSecrets || sslBypassed > 0) && (
        <div className="flex items-start gap-2 p-3 bg-status-warning/10 border border-status-warning/30 rounded-lg">
          <AlertTriangle className="w-4 h-4 text-status-warning mt-0.5 flex-shrink-0" />
          <div className="text-xs text-status-warning space-y-1">
            {hasSecrets && (
              <>
                <p className="font-medium">
                  {withSecrets} of {plural(total, 'profile')} include secrets
                </p>
                <p>Only import files from people and machines you trust.</p>
              </>
            )}
            {sslBypassed > 0 && (
              <p>
                {plural(sslBypassed, 'profile')} had SSL verify disabled; bypass will be cleared on
                import.
              </p>
            )}
          </div>
        </div>
      )}
      {unreadable.length > 0 && (
        <div className="p-3 text-xs bg-status-danger/10 border border-status-danger/30 text-status-danger rounded-lg">
          <p className="font-medium mb-1">{plural(unreadable.length, 'file')} can’t be imported</p>
          <ul className="space-y-1 max-h-24 overflow-y-auto galeon-scrollbar">
            {unreadable.map((file) => (
              <li key={file.path} className="break-words" title={file.path}>
                {file.name}: {file.error}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="max-h-48 overflow-y-auto galeon-scrollbar space-y-3">
        {ready.map(({ path, name, preview }) => (
          <section key={path} aria-label={name}>
            <h4 className="flex items-baseline gap-2 text-xs font-semibold text-zinc-400 mb-1">
              <span className="truncate" title={path}>
                {name}
              </span>
              {preview.includesSecrets && (
                <span className="shrink-0 font-normal text-status-warning">has secrets</span>
              )}
            </h4>
            <ul className="text-sm text-zinc-300 space-y-0.5">
              {preview.profileNames.slice(0, MAX_NAMES_PER_FILE).map((profileName, i) => (
                <li key={`${i}-${profileName}`} className="truncate">
                  • {profileName}
                </li>
              ))}
              {preview.profileNames.length > MAX_NAMES_PER_FILE && (
                <li className="text-zinc-500 text-xs">
                  …and {preview.profileNames.length - MAX_NAMES_PER_FILE} more
                </li>
              )}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
};

export const ProfileImportExport: React.FC<ProfileImportExportProps> = ({
  profiles,
  selectedProfileId,
  onReloadProfiles,
  onImportComplete,
}) => {
  const [io, setIo] = useState<IoState>({ kind: 'idle' });
  const [banner, setBanner] = useState<ImportSummary | null>(null);

  const openExportModal = () => {
    setIo({
      kind: 'export',
      selectedIds: new Set(selectedProfileId ? [selectedProfileId] : profiles.map((p) => p.id)),
      layout: 'combined',
      includeSecrets: false,
      busy: false,
      error: '',
    });
  };

  const openImportModal = () => {
    setBanner(null);
    setIo({
      kind: 'import',
      phase: 'options',
      strategy: 'rename',
      busy: false,
      error: '',
    });
  };

  const closeModal = () => {
    if (io.kind !== 'idle' && io.busy) return;
    setIo({ kind: 'idle' });
  };

  // What is ticked, in sidebar order. Ids that left the list drop out here.
  const exportIds =
    io.kind === 'export' ? profiles.filter((p) => io.selectedIds.has(p.id)).map((p) => p.id) : [];
  const allChosen = exportIds.length === profiles.length;

  const toggleExportProfile = (id: string) => {
    if (io.kind !== 'export') return;
    const selectedIds = new Set(io.selectedIds);
    if (!selectedIds.delete(id)) selectedIds.add(id);
    setIo({ ...io, selectedIds });
  };

  const handleExportProfiles = async () => {
    if (io.kind !== 'export' || exportIds.length === 0) return;

    const { includeSecrets, layout } = io;
    setIo({ ...io, busy: true, error: '' });
    try {
      const files =
        layout === 'separate'
          ? await exportSeparately(exportIds, includeSecrets)
          : await exportCombined(exportIds, includeSecrets);
      if (!files) {
        setIo((prev) => (prev.kind === 'export' ? { ...prev, busy: false } : prev));
        return;
      }
      setIo({ kind: 'idle' });
      const what =
        layout === 'separate'
          ? `${plural(exportIds.length, 'profile')} exported to ${plural(files.length, 'file')}`
          : `${plural(exportIds.length, 'profile')} exported`;
      setBanner({
        message: includeSecrets
          ? `${what} (includes secrets — handle ${files.length > 1 ? 'the files' : 'the file'} carefully).`
          : `${what} (metadata only; secrets not included).`,
        details: layout === 'separate' ? files : [],
        incomplete: false,
      });
    } catch (err: unknown) {
      setIo((prev) =>
        prev.kind === 'export' ? { ...prev, busy: false, error: String(err) } : prev
      );
    }
  };

  /**
   * `secretsConfirmed` is true only from the review step, after the user has seen
   * which files hold secrets. Each file carries the hash from its own preview.
   */
  const runImport = async (
    ready: ReadyFile[],
    unreadable: FailedFile[],
    strategy: CollisionStrategy,
    secretsConfirmed: boolean,
  ) => {
    const { applied, failed } = await applyFiles(ready, (file) =>
      invoke<ProfileImportResult>('import_profiles', {
        path: file.path,
        collisionStrategy: strategy,
        confirmSecrets: secretsConfirmed && file.preview.includesSecrets,
        expectedContentHash: file.preview.contentHash,
      }),
    );
    // Even a failed file may have changed the config in rare partial-failure
    // paths, so always reload the list and drop the stale form.
    await onReloadProfiles?.();
    onImportComplete?.();

    if (applied.length === 0) {
      throw describeFailures(failed, ready.length + unreadable.length).join('\n');
    }
    setBanner(summarizeImport(applied, [...unreadable, ...failed]));
    setIo({ kind: 'idle' });
  };

  const handleImportProfiles = async () => {
    if (io.kind !== 'import') return;

    const { strategy } = io;
    setIo({ ...io, busy: true, error: '' });
    try {
      if (io.phase === 'review') {
        await runImport(io.ready, io.unreadable, strategy, true);
        return;
      }

      const paths = await open({
        multiple: true,
        filters: [{ name: 'JSON', extensions: ['json'] }],
        title: 'Import connection profiles',
      });
      if (!paths || paths.length === 0) {
        setIo((prev) => (prev.kind === 'import' ? { ...prev, busy: false } : prev));
        return;
      }

      const { ready, failed: unreadable } = await previewFiles(paths, (path) =>
        invoke<ProfileImportPreview>('preview_profile_import', { path }),
      );
      if (ready.length === 0) {
        throw describeFailures(unreadable, paths.length).join('\n');
      }
      if (needsReview(ready, unreadable)) {
        setIo({
          kind: 'import',
          phase: 'review',
          strategy,
          ready,
          unreadable,
          busy: false,
          error: '',
        });
        return;
      }

      await runImport(ready, [], strategy, false);
    } catch (err: unknown) {
      setIo((prev) =>
        prev.kind === 'import' ? { ...prev, busy: false, error: String(err) } : prev
      );
    }
  };

  const exportBusy = io.kind === 'export' && io.busy;
  const importBusy = io.kind === 'import' && io.busy;
  const review = io.kind === 'import' && io.phase === 'review' ? io : null;
  const hasSecrets = review?.ready.some((file) => file.preview.includesSecrets) ?? false;
  const importTitle = hasSecrets
    ? 'Confirm secret import'
    : review
      ? 'Review import'
      : 'Import profiles';

  return (
    <>
      <div className="space-y-2">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={openExportModal}
            disabled={profiles.length === 0}
            className="flex-1 flex items-center justify-center gap-1.5 px-2 py-2 text-xs font-medium rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            title="Export profiles to JSON"
          >
            <Download className="w-3.5 h-3.5" />
            Export
          </button>
          <button
            type="button"
            onClick={openImportModal}
            className="flex-1 flex items-center justify-center gap-1.5 px-2 py-2 text-xs font-medium rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 transition-colors"
            title="Import profiles from one or more JSON files"
          >
            <Upload className="w-3.5 h-3.5" />
            Import
          </button>
        </div>
        {banner && (
          <div className="space-y-1">
            <p
              className={`text-[11px] leading-snug ${
                banner.incomplete ? 'text-status-warning' : 'text-status-success'
              }`}
            >
              {banner.message}
            </p>
            {banner.details.length > 0 && (
              <ul className="text-[10px] text-zinc-500 space-y-0.5 max-h-20 overflow-y-auto">
                {banner.details.map((msg, i) => (
                  <li key={`${i}-${msg.slice(0, 24)}`} className="truncate" title={msg}>
                    {msg}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {/* Export Profiles Modal */}
      {io.kind === 'export' && (
        <ModalSurface label="Export profiles" onClose={closeModal} className="bg-zinc-900 border border-zinc-800 galeon-modal-panel rounded-xl p-6 w-[26rem] max-w-[95vw] shadow-2xl">
          <div>
            <h3 className="text-lg font-semibold mb-1">Export profiles</h3>
            <p className="text-xs text-zinc-500 mb-4">
              Share connection settings across machines. Secrets are omitted by default.
            </p>

            {io.error && (
              <div className="p-3 mb-4 text-sm bg-status-danger/10 border border-status-danger/30 text-status-danger rounded-lg">
                {io.error}
              </div>
            )}

            <div className="space-y-3 mb-4">
              <fieldset disabled={exportBusy}>
                <legend className="text-xs font-semibold text-zinc-400 uppercase tracking-wider mb-2">
                  Profiles
                </legend>
                <div className="border border-zinc-800 rounded-lg">
                  <label className="flex items-center gap-2 px-3 py-2 text-sm text-zinc-300 cursor-pointer border-b border-zinc-800">
                    <input
                      type="checkbox"
                      checked={allChosen}
                      ref={(el) => {
                        if (el) el.indeterminate = exportIds.length > 0 && !allChosen;
                      }}
                      onChange={() =>
                        setIo({
                          ...io,
                          selectedIds: new Set(allChosen ? [] : profiles.map((p) => p.id)),
                        })
                      }
                    />
                    <span className="flex-1">All profiles</span>
                    <span className="text-xs text-zinc-500 metric-text">
                      {exportIds.length} of {profiles.length} selected
                    </span>
                  </label>
                  <ul className="max-h-56 overflow-y-auto galeon-scrollbar py-1">
                    {profiles.map((profile) => (
                      <li key={profile.id}>
                        <label className="flex items-center gap-2 px-3 py-1.5 text-sm text-zinc-300 cursor-pointer hover:bg-zinc-800/60">
                          <input
                            type="checkbox"
                            checked={io.selectedIds.has(profile.id)}
                            onChange={() => toggleExportProfile(profile.id)}
                          />
                          <span className="truncate" title={profile.name}>
                            {profile.name}
                          </span>
                          <span className="ml-auto max-w-[45%] truncate text-xs text-zinc-500">
                            {profile.bucket || profile.host || profile.endpoint}
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </div>
              </fieldset>

              <fieldset disabled={exportBusy}>
                <legend className="text-xs font-semibold text-zinc-400 uppercase tracking-wider mb-2">
                  Save as
                </legend>
                <div className="space-y-2">
                  {(
                    [
                      ['combined', 'One file with all chosen profiles'],
                      ['separate', 'A separate file for each profile'],
                    ] as const
                  ).map(([layout, label]) => (
                    <label
                      key={layout}
                      className="flex items-center gap-2 text-sm text-zinc-300 cursor-pointer"
                    >
                      <input
                        type="radio"
                        name="exportLayout"
                        checked={io.layout === layout}
                        onChange={() => setIo({ ...io, layout })}
                        className="text-gale-teal bg-zinc-800 border-zinc-600 focus:ring-gale-teal"
                      />
                      {label}
                    </label>
                  ))}
                </div>
                {io.layout === 'separate' && (
                  <p className="mt-2 text-xs text-zinc-500">
                    You choose a folder. Files already in it are never replaced.
                  </p>
                )}
              </fieldset>

              <label className="flex items-start gap-2 text-sm text-zinc-300 cursor-pointer pt-2">
                <input
                  type="checkbox"
                  checked={io.includeSecrets}
                  onChange={(e) => setIo({ ...io, includeSecrets: e.target.checked })}
                  className="mt-0.5 w-4 h-4 text-gale-teal bg-zinc-800 border-zinc-600 rounded focus:ring-gale-teal"
                />
                <span>
                  Include secrets (access keys / passwords)
                  <span className="block text-xs text-status-warning mt-1">
                    Warning: the file will contain plaintext credentials. Only share it over a
                    trusted channel and delete it when done.
                  </span>
                </span>
              </label>
            </div>

            <div className="flex justify-end space-x-2">
              <button
                type="button"
                onClick={closeModal}
                disabled={exportBusy}
                className="px-4 py-2 text-sm text-zinc-400 hover:text-zinc-200"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleExportProfiles}
                disabled={exportBusy || exportIds.length === 0}
                className="px-4 py-2 bg-gale-teal text-on-accent hover:bg-deep-current hover:text-white rounded-lg text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {exportBusy ? 'Exporting…' : `Export ${plural(exportIds.length, 'profile')}…`}
              </button>
            </div>
          </div>
        </ModalSurface>
      )}

      {/* Import Profiles Modal */}
      {io.kind === 'import' && (
        <ModalSurface label={importTitle} onClose={closeModal} className="bg-zinc-900 border border-zinc-800 galeon-modal-panel rounded-xl p-6 w-[26rem] max-w-[95vw] shadow-2xl">
          <div>
            <h3 className="text-lg font-semibold mb-1">{importTitle}</h3>
            <p className="text-xs text-zinc-500 mb-4">
              {hasSecrets
                ? 'Credentials found. Confirm to store them in the system keyring.'
                : review
                  ? 'Some files can’t be imported. You can still import the rest.'
                  : 'Load one or more Galeon profile export JSON files. Secrets (if present) require a second confirmation.'}
            </p>

            {io.error && (
              <div className="p-3 mb-4 text-sm bg-status-danger/10 border border-status-danger/30 text-status-danger rounded-lg whitespace-pre-line break-words">
                {io.error}
              </div>
            )}

            {review ? (
              <ImportReview ready={review.ready} unreadable={review.unreadable} />
            ) : (
              <div className="mb-4 space-y-3">
                <div>
                  <label className="block text-xs font-semibold text-zinc-400 uppercase tracking-wider mb-2">
                    On name conflict
                  </label>
                  <Select aria-label="On name conflict"
                    value={io.strategy}
                    onValueChange={(value) =>
                      setIo({ ...io, strategy: value as CollisionStrategy })
                    }
                    className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-zinc-100 focus:outline-none focus:border-gale-teal focus:ring-1 focus:ring-gale-teal"
                  >
                    <option value="rename">Rename imported (recommended)</option>
                    <option value="skip">Skip existing names</option>
                    <option value="overwrite">Overwrite existing</option>
                  </Select>
                  <p className="mt-2 text-xs text-zinc-500">
                    With several files, this also covers a name that appears in more than one.
                    Files are imported in file-name order.
                  </p>
                </div>
                {io.strategy === 'overwrite' && (
                  <div className="p-3 bg-status-warning/10 border border-status-warning/30 rounded-lg text-xs text-status-warning">
                    Overwrite keeps the existing profile id. If the file has no secrets and the
                    connection target (host/endpoint/bucket/protocol) changes, saved credentials
                    for that profile are cleared so they are not reused against a new target.
                    Secrets in the file replace keyring entries.
                  </div>
                )}
              </div>
            )}

            <div className="flex justify-end space-x-2">
              <button
                type="button"
                onClick={closeModal}
                disabled={importBusy}
                className="px-4 py-2 text-sm text-zinc-400 hover:text-zinc-200"
              >
                Cancel
              </button>
              {review ? (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      setIo({
                        kind: 'import',
                        phase: 'options',
                        strategy: io.strategy,
                        busy: false,
                        error: '',
                      })
                    }
                    disabled={importBusy}
                    className="px-4 py-2 text-sm text-zinc-400 hover:text-zinc-200"
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    onClick={handleImportProfiles}
                    disabled={importBusy}
                    className="px-4 py-2 bg-gale-teal text-on-accent hover:bg-deep-current hover:text-white rounded-lg text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {importBusy
                      ? 'Importing…'
                      : hasSecrets
                        ? 'Import with secrets'
                        : `Import ${plural(review.ready.length, 'file')}`}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={handleImportProfiles}
                  disabled={importBusy}
                  className="px-4 py-2 bg-gale-teal text-on-accent hover:bg-deep-current hover:text-white rounded-lg text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {importBusy ? 'Importing…' : 'Choose files…'}
                </button>
              )}
            </div>
          </div>
        </ModalSurface>
      )}
    </>
  );
};
