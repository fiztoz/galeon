import { useId, useState } from 'react';
import { Cloud, Database, FolderSync, HardDrive, KeyRound, Server, ShieldCheck } from 'lucide-react';
import type { StorageProtocol } from '../types';
import { ModalSurface } from './ModalSurface';
import { credentialStoreName } from '../platformNames';
import { detectShortcutPlatform } from '../keyboardShortcuts';

export type OnboardingProtocol = StorageProtocol;

interface OnboardingWizardProps {
  onComplete: (selectedProtocol?: OnboardingProtocol) => void;
  onSkip: () => void;
}

const PROTOCOL_CHOICES: {
  protocol: OnboardingProtocol;
  title: string;
  examples: string;
  icon: typeof Database;
}[] = [
  { protocol: 's3', title: 'S3-compatible storage', examples: 'AWS S3, Cloudflare R2, MinIO, Wasabi, Backblaze B2', icon: Database },
  { protocol: 'sftp', title: 'SFTP server', examples: 'SSH key or password', icon: KeyRound },
  { protocol: 'ftp', title: 'FTP or FTPS server', examples: 'Plain FTP or TLS-secured FTPS', icon: Server },
  { protocol: 'webdav', title: 'WebDAV server', examples: 'Nextcloud, ownCloud, NAS boxes', icon: FolderSync },
  { protocol: 'azure', title: 'Azure Blob Storage', examples: 'Storage account and container', icon: Cloud },
  { protocol: 'gcs', title: 'Google Cloud Storage', examples: 'Bucket with a service-account key', icon: HardDrive },
];

/**
 * First-run screen: what Galeon is, one choice of where to connect, and how
 * credentials are kept. One screen, then straight into the connection form
 * with the chosen protocol selected. Escape or "Skip" opens the form as is.
 */
export function OnboardingWizard({ onComplete, onSkip }: OnboardingWizardProps) {
  const [selectedProtocol, setSelectedProtocol] = useState<OnboardingProtocol | null>(null);
  const titleId = useId();
  const nav = typeof navigator === 'undefined' ? null : navigator;
  const store = credentialStoreName(nav);
  // Only macOS builds check for updates; see hooks/useAppUpdate.
  const checksForUpdates = detectShortcutPlatform(nav) === 'mac';

  return (
    <ModalSurface
      labelledBy={titleId}
      onClose={onSkip}
      className="galeon-onboarding w-full max-w-2xl p-0 bg-zinc-900 border border-zinc-800 rounded-2xl shadow-2xl"
    >
      <div className="px-8 pt-8 pb-6 space-y-6">
        <div>
          <h1 id={titleId} className="text-2xl font-display font-medium text-zinc-100">
            Welcome to Galeon
          </h1>
          <p className="mt-2 text-sm text-zinc-400 leading-relaxed">
            A fast desktop client for your storage. Pick what to connect to first; you can add others later.
          </p>
        </div>

        <fieldset>
          <legend className="text-sm font-medium text-zinc-300 mb-3">Connect to</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {PROTOCOL_CHOICES.map(({ protocol, title, examples, icon: Icon }) => {
              const selected = selectedProtocol === protocol;
              return (
                <label
                  key={protocol}
                  className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-colors focus-within:ring-2 focus-within:ring-gale-teal ${
                    selected
                      ? 'border-gale-teal/60 bg-gale-teal/10'
                      : 'border-zinc-800 bg-zinc-950/40 hover:border-zinc-700 hover:bg-zinc-800/30'
                  }`}
                >
                  {/* A native radio group: arrow keys move the choice and screen readers announce it. */}
                  <input
                    type="radio"
                    name="onboarding-protocol"
                    value={protocol}
                    checked={selected}
                    onChange={() => setSelectedProtocol(protocol)}
                    className="sr-only"
                  />
                  <Icon className={`w-5 h-5 mt-0.5 shrink-0 ${selected ? 'text-gale-teal' : 'text-zinc-500'}`} aria-hidden="true" />
                  <span>
                    <span className="block text-sm font-medium text-zinc-100">{title}</span>
                    <span className="block text-xs text-zinc-500 mt-0.5">{examples}</span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>

        <p className="flex items-start gap-2 text-xs text-zinc-400 leading-relaxed">
          <ShieldCheck className="w-4 h-4 mt-px shrink-0 text-gale-teal" aria-hidden="true" />
          <span>
            Passwords and keys you save go to {store}, never to a file. Galeon sends no telemetry and connects
            only to the places you set up{checksForUpdates && ', plus a daily update check you can turn off in Settings'}.
          </span>
        </p>
      </div>

      <div className="px-8 py-5 border-t border-zinc-800 flex items-center justify-end gap-2">
        <button type="button" onClick={onSkip} className="ui-button ui-button-ghost">
          Skip
        </button>
        <button
          type="button"
          onClick={() => onComplete(selectedProtocol ?? undefined)}
          disabled={!selectedProtocol}
          className="ui-button ui-button-primary"
        >
          Continue
        </button>
      </div>
    </ModalSurface>
  );
}
