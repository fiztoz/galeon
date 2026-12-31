import { ModalSurface } from './ModalSurface';
import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { X, Lock, Shield, Info, RotateCcw, Key, Sun, Moon, Monitor } from 'lucide-react';
import { THEME_LABELS, THEME_MODES, type ThemeMode } from '../theme';
import type { AppMetadata } from '../types';
import { credentialStoreName } from '../platformNames';
import type { AppUpdate } from '../hooks/useAppUpdate';
import { UpdateSettings } from './AppUpdate';

export interface AppSettings {
  onboardingComplete: boolean;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface CredentialUnlockStatus {
  cachedSecretCount: number;
  unlockedForSession: boolean;
}

export interface CredentialMigrationResult {
  migratedProfileCount: number;
  skippedProfileCount: number;
  missingProfileCount: number;
}

interface SettingsPanelProps {
  open: boolean;
  onClose: () => void;
  onShowOnboarding: () => void;
  themeMode: ThemeMode;
  onThemeModeChange: (mode: ThemeMode) => void;
  updates: AppUpdate;
}

export function SettingsPanel({ open, onClose, onShowOnboarding, themeMode, onThemeModeChange, updates }: SettingsPanelProps) {
  const [metadata, setMetadata] = useState<AppMetadata | null>(null);
  const [credentialStatus, setCredentialStatus] = useState<CredentialUnlockStatus | null>(null);
  const [locking, setLocking] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [lockError, setLockError] = useState<string | null>(null);
  const [onboardingError, setOnboardingError] = useState<string | null>(null);
  const [migratingCredentials, setMigratingCredentials] = useState(false);
  const [migrationResult, setMigrationResult] = useState<CredentialMigrationResult | null>(null);
  const [migrationError, setMigrationError] = useState<string | null>(null);

  const refreshStatus = async () => {
    try {
      const [meta, status] = await Promise.all([
        invoke<AppMetadata>('get_app_metadata'),
        invoke<CredentialUnlockStatus>('get_credential_unlock_status'),
      ]);
      setMetadata(meta);
      setCredentialStatus(status);
    } catch (err) {
      console.error('Failed to load settings:', err);
    }
  };

  useEffect(() => {
    if (open) refreshStatus();
  }, [open]);

  const handleLockCredentials = async () => {
    setLocking(true);
    setLockError(null);
    try {
      await invoke('lock_credentials_now');
      await refreshStatus();
    } catch (err) {
      console.error('Failed to lock credentials:', err);
      setLockError(`Couldn't lock credentials: ${String(err)}`);
    } finally {
      setLocking(false);
    }
  };

  const handleShowOnboarding = async () => {
    setResetting(true);
    setOnboardingError(null);
    try {
      await invoke('reset_onboarding');
      onClose();
      onShowOnboarding();
    } catch (err) {
      console.error('Failed to reset onboarding:', err);
      setOnboardingError(`Couldn't reset onboarding: ${String(err)}`);
    } finally {
      setResetting(false);
    }
  };

  const handleMigrateCredentials = async () => {
    setMigratingCredentials(true);
    setMigrationResult(null);
    setMigrationError(null);
    try {
      const result = await invoke<CredentialMigrationResult>('migrate_legacy_credentials_to_vault');
      setMigrationResult(result);
      await refreshStatus();
    } catch (err) {
      setMigrationError(String(err));
    } finally {
      setMigratingCredentials(false);
    }
  };

  if (!open) return null;

  return (
    <ModalSurface label="Settings" onClose={onClose} className="w-full max-w-lg p-0 bg-zinc-900 border border-zinc-800 rounded-xl shadow-2xl">
      <div className="max-h-[calc(100dvh-104px)] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-zinc-800">
          <h2 className="text-lg font-semibold text-zinc-100">Settings</h2>
          <button
            type="button"
            aria-label="Close settings"
            onClick={onClose}
            className="p-1 rounded-lg text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto galeon-scrollbar px-6 py-5 space-y-6">
          {/* About */}
          <section>
            <div className="flex items-center gap-2 mb-3">
              <Info className="w-4 h-4 text-gale-teal" />
              <h3 className="text-sm font-semibold text-zinc-200">About Galeon</h3>
            </div>
            {metadata ? (
              <dl className="space-y-2 text-sm">
                <div className="flex justify-between gap-4">
                  <dt className="text-zinc-500">Product</dt>
                  <dd className="text-zinc-300">{metadata.productName}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-zinc-500">Version</dt>
                  <dd className="text-zinc-300 metric-text">{metadata.version}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-zinc-500">Bundle ID</dt>
                  <dd className="text-zinc-300 tech-text text-xs">{metadata.identifier}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-zinc-500">Platform</dt>
                  <dd className="text-zinc-300 capitalize">{metadata.platform}</dd>
                </div>
              </dl>
            ) : (
              <p className="text-sm text-zinc-500">Loading…</p>
            )}
          </section>

          {updates.supported && <UpdateSettings updates={updates} />}

          {/* Privacy */}
          <section className="p-4 rounded-lg bg-zinc-950/50 border border-zinc-800">
            <div className="flex items-center gap-2 mb-2">
              <Shield className="w-4 h-4 text-zinc-400" />
              <h3 className="text-sm font-semibold text-zinc-200">Privacy</h3>
            </div>
            <p className="text-sm text-zinc-400 leading-relaxed">
              No tracking. No telemetry. No crash reports sent. Galeon connects only to storage
              locations you configure{updates.supported && ', and to GitHub for updates'}.
            </p>
          </section>

          {/* Credentials */}
          <section>
            <div className="flex items-center gap-2 mb-3">
              <Lock className="w-4 h-4 text-gale-teal" />
              <h3 className="text-sm font-semibold text-zinc-200">Credentials</h3>
            </div>
            <p className="text-sm text-zinc-400 mb-3 leading-relaxed">
              Saved credentials are kept in {credentialStoreName(navigator)}.
            </p>
            <div className="flex items-center justify-between gap-3 p-3 rounded-lg bg-zinc-950/50 border border-zinc-800">
              <div>
                <div className="text-xs text-zinc-500 uppercase tracking-wider">Session status</div>
                <div className="text-sm text-zinc-200 mt-0.5">
                  {credentialStatus?.unlockedForSession
                    ? 'Unlocked for this session'
                    : 'Locked'}
                </div>
                {credentialStatus && credentialStatus.cachedSecretCount > 0 && (
                  <div className="text-xs text-zinc-500 mt-0.5">
                    {credentialStatus.cachedSecretCount} profile
                    {credentialStatus.cachedSecretCount === 1 ? '' : 's'} cached in memory
                  </div>
                )}
                <div className="text-xs text-zinc-500 mt-1 leading-relaxed">
                  Drops cached secrets and disconnects open sessions, so in-flight transfers stop.
                </div>
              </div>
              <button
                type="button"
                onClick={handleLockCredentials}
                disabled={locking || !credentialStatus?.unlockedForSession}
                className="px-3 py-1.5 text-xs rounded-lg border border-zinc-700 text-zinc-300 hover:bg-zinc-800 disabled:opacity-40 disabled:pointer-events-none transition-colors whitespace-nowrap"
              >
                {locking ? 'Locking…' : 'Lock credentials now'}
              </button>
            </div>
            {lockError && <p role="alert" className="mt-2 text-xs text-status-danger">{lockError}</p>}
            <div className="mt-3 p-3 rounded-lg bg-zinc-950/50 border border-zinc-800">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="text-sm text-zinc-200">Legacy credential migration</div>
                  <p className="text-xs text-zinc-500 mt-1 leading-relaxed">
                    Copy old per-profile credentials into the current vault. Your system may ask
                    for the old items during this one-time migration.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleMigrateCredentials}
                  disabled={migratingCredentials}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border border-zinc-700 text-zinc-300 hover:bg-zinc-800 disabled:opacity-40 disabled:pointer-events-none transition-colors whitespace-nowrap"
                >
                  <Key className="w-3.5 h-3.5" />
                  {migratingCredentials ? 'Migrating…' : 'Migrate'}
                </button>
              </div>
              {migrationResult && (
                <div className="mt-3 text-xs text-zinc-500 leading-relaxed">
                  {migrationResult.migratedProfileCount > 0
                    ? `${migrationResult.migratedProfileCount} profile${migrationResult.migratedProfileCount === 1 ? '' : 's'} migrated.`
                    : 'No legacy credentials migrated.'}
                  {migrationResult.skippedProfileCount > 0 && (
                    <span> {migrationResult.skippedProfileCount} already in the vault.</span>
                  )}
                  {migrationResult.missingProfileCount > 0 && (
                    <span> {migrationResult.missingProfileCount} had no old credentials.</span>
                  )}
                </div>
              )}
              {migrationError && (
                <div className="mt-3 text-xs text-status-danger leading-relaxed">{migrationError}</div>
              )}
            </div>
          </section>

          {/* Appearance */}
          <section>
            <div className="flex items-center gap-2 mb-3">
              <Sun className="w-4 h-4 text-zinc-400" />
              <h3 className="text-sm font-semibold text-zinc-200">Appearance</h3>
            </div>
            <div
              role="radiogroup"
              aria-label="Theme"
              className="inline-flex rounded-lg border border-zinc-700 bg-zinc-950/50 p-1"
            >
              {/* Roving focus, as a radio group expects: Tab lands on the chosen theme and the arrow keys move the choice. */}
              {THEME_MODES.map((mode) => {
                const Icon = mode === 'light' ? Sun : mode === 'dark' ? Moon : Monitor;
                const selected = mode === themeMode;
                return (
                  <button
                    key={mode}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => onThemeModeChange(mode)}
                    onKeyDown={(e) => {
                      const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1
                        : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
                      if (!step) return;
                      e.preventDefault();
                      const index = THEME_MODES.indexOf(mode);
                      const nextIndex = (index + step + THEME_MODES.length) % THEME_MODES.length;
                      onThemeModeChange(THEME_MODES[nextIndex]);
                      e.currentTarget.parentElement
                        ?.querySelectorAll<HTMLButtonElement>('[role="radio"]')
                        [nextIndex]?.focus();
                    }}
                    className={`flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-md transition-colors ${
                      selected
                        ? 'bg-gale-teal/15 text-gale-teal'
                        : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {THEME_LABELS[mode]}
                  </button>
                );
              })}
            </div>
            <p className="mt-2 text-xs text-zinc-500">
              System follows your operating system's light or dark setting and updates while Galeon is open.
            </p>
          </section>

          {/* Onboarding */}
          <section>
            <div className="flex items-center gap-2 mb-3">
              <RotateCcw className="w-4 h-4 text-zinc-400" />
              <h3 className="text-sm font-semibold text-zinc-200">Onboarding</h3>
            </div>
            <button
              type="button"
              onClick={handleShowOnboarding}
              disabled={resetting}
              className="px-4 py-2 text-sm rounded-lg border border-zinc-700 text-zinc-300 hover:bg-zinc-800 disabled:opacity-50 transition-colors"
            >
              {resetting ? 'Resetting…' : 'Show onboarding again'}
            </button>
            {onboardingError && <p role="alert" className="mt-2 text-xs text-status-danger">{onboardingError}</p>}
          </section>
        </div>
      </div>
    </ModalSurface>
  );
}
