import { openUrl } from '@tauri-apps/plugin-opener';
import { Download } from 'lucide-react';
import type { AppUpdate, UpdateState } from '../hooks/useAppUpdate';

const releaseNotesUrl = (version: string) => `https://github.com/fiztoz/galeon/releases/tag/v${version}`;

function statusText(state: UpdateState): string {
  switch (state.phase) {
    case 'idle': return 'Not checked yet.';
    case 'checking': return 'Checking for updates…';
    case 'current': return 'You have the latest version.';
    case 'available': return `Galeon ${state.version} is available.`;
    case 'installing':
      return state.percent === null || state.percent < 100
        ? `Downloading Galeon ${state.version}…`
        : `Installing Galeon ${state.version}…`;
    case 'ready':
      return state.interrupts
        ? `Restarting now will interrupt ${state.interrupts}.`
        : `Galeon ${state.version} is installed. Restart to use it.`;
    case 'failed': return state.message;
  }
}

/** Status, progress and the one action that moves an update forward. */
function UpdateStatus({ updates }: { updates: AppUpdate }) {
  const { state } = updates;
  const offered = state.phase === 'available' ? state.version : state.phase === 'failed' ? state.version : null;
  return (
    <div className="space-y-3">
      <p
        role={state.phase === 'failed' ? 'alert' : 'status'}
        className={`text-sm leading-relaxed ${
          state.phase === 'failed' ? 'text-status-danger'
            : state.phase === 'ready' && state.interrupts ? 'text-status-warning'
              : 'text-zinc-200'
        }`}
      >
        {statusText(state)}
      </p>
      {state.phase === 'installing' && (
        <div className="flex items-center gap-3">
          <div
            role="progressbar"
            aria-label="Update download"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={state.percent ?? undefined}
            className="flex-1 h-1.5 rounded-full bg-zinc-800 overflow-hidden"
          >
            <div className="h-full bg-doubloon transition-all duration-200" style={{ width: `${state.percent ?? 0}%` }} />
          </div>
          <span className="w-9 text-right text-xs text-doubloon metric-text">
            {state.percent === null ? '' : `${state.percent}%`}
          </span>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {offered && (
          <button type="button" className="ui-button ui-button-primary" onClick={() => updates.install(offered)}>
            {state.phase === 'failed' ? 'Try again' : 'Update'}
          </button>
        )}
        {state.phase === 'available' && (
          <button
            type="button"
            className="ui-button ui-button-secondary"
            onClick={() => openUrl(releaseNotesUrl(state.version)).catch((err) => console.error('Failed to open release notes:', err))}
          >
            Release notes
          </button>
        )}
        {state.phase === 'ready' && (
          <button type="button" className="ui-button ui-button-primary" onClick={updates.restart}>
            {state.interrupts ? 'Restart anyway' : 'Restart now'}
          </button>
        )}
      </div>
    </div>
  );
}

/** Corner notice for an update that needs a decision. Checks report in Settings only. */
export function UpdateNotice({ updates }: { updates: AppUpdate }) {
  const { state } = updates;
  const needsUser = ['available', 'installing', 'ready'].includes(state.phase)
    || (state.phase === 'failed' && state.version !== null);
  if (!needsUser || updates.noticeHidden) return null;
  return (
    <section
      aria-label="Galeon update"
      className="fixed bottom-14 right-6 z-40 w-80 max-w-[calc(100vw-48px)] p-4 rounded-xl border border-zinc-700 bg-zinc-900 shadow-2xl"
    >
      <UpdateStatus updates={updates} />
      {state.phase !== 'installing' && (
        <button type="button" className="ui-button ui-button-ghost absolute bottom-4 right-4" onClick={updates.hideNotice}>
          Later
        </button>
      )}
    </section>
  );
}

export function UpdateSettings({ updates }: { updates: AppUpdate }) {
  const { phase } = updates.state;
  const canCheck = phase === 'idle' || phase === 'current' || phase === 'available' || phase === 'failed';
  return (
    <section>
      <div className="flex items-center justify-between gap-4 mb-3">
        <div className="flex items-center gap-2">
          <Download className="w-4 h-4 text-zinc-400" />
          <h3 className="text-sm font-semibold text-zinc-200">Updates</h3>
        </div>
        <button type="button" className="ui-button ui-button-secondary" disabled={!canCheck} onClick={updates.check}>
          Check for updates
        </button>
      </div>
      <UpdateStatus updates={updates} />
      <label className="mt-3 flex items-start gap-2 text-sm text-zinc-300 cursor-pointer">
        <input
          type="checkbox"
          checked={updates.autoCheck}
          onChange={(e) => updates.setAutoCheck(e.target.checked)}
          className="mt-0.5 w-4 h-4 text-gale-teal bg-zinc-800 border-zinc-600 rounded focus:ring-gale-teal"
        />
        <span>
          Check automatically once a day
          <span className="block mt-1 text-xs text-zinc-500 leading-relaxed">
            Asks GitHub which version is newest. GitHub sees your IP address, as with any download;
            nothing about you or your storage is sent.
          </span>
        </span>
      </label>
    </section>
  );
}
