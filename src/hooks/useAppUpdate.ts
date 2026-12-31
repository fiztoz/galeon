/**
 * In-app updates: the daily check, and the check → install → restart flow.
 *
 * Not every build can update itself: a .deb belongs to the package manager. The
 * backend says so through `updatesSupported`, and everything here stays idle when
 * it is false.
 *
 * A check nobody asked for never reports a failure: being offline is not news.
 */

import { useEffect, useRef, useState } from 'react';
import { Channel, invoke } from '@tauri-apps/api/core';
import type { AppMetadata, AppSettings } from '../types';

export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export type UpdateState =
  | { phase: 'idle' }
  | { phase: 'checking' }
  | { phase: 'current' }
  | { phase: 'available'; version: string }
  /** `percent` is null until the server says how large the download is. */
  | { phase: 'installing'; version: string; percent: number | null }
  /** The next restart opens the new version. `interrupts` is set once the user
      asked to restart while that would stop something. */
  | { phase: 'ready'; version: string; interrupts: string | null }
  /** `version` is set when an install failed, so it can be tried again. */
  | { phase: 'failed'; message: string; version: string | null };

export interface UnfinishedWork {
  transfers: number;
  syncs: number;
  deletes: number;
  editors: number;
}

/** "2 transfers and 1 open editor", or null when a restart interrupts nothing. */
export function describeUnfinishedWork(work: UnfinishedWork): string | null {
  const parts = ([
    [work.transfers, 'transfer', 'transfers'],
    [work.syncs, 'sync', 'syncs'],
    [work.deletes, 'delete', 'deletes'],
    [work.editors, 'open editor', 'open editors'],
  ] as const)
    .filter(([count]) => count > 0)
    .map(([count, one, many]) => `${count} ${count === 1 ? one : many}`);
  if (parts.length < 2) return parts[0] ?? null;
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

export interface AppUpdate {
  supported: boolean;
  autoCheck: boolean;
  setAutoCheck: (enabled: boolean) => Promise<void>;
  state: UpdateState;
  /** "Later" hides the notice; Settings still shows the update. */
  noticeHidden: boolean;
  hideNotice: () => void;
  check: () => Promise<void>;
  install: (version: string) => Promise<void>;
  /** Asks first when work would be interrupted; call again to go ahead. */
  restart: () => Promise<void>;
}

export function useAppUpdate(): AppUpdate {
  const [supported, setSupported] = useState(false);
  const [autoCheck, setAutoCheckState] = useState(false);
  const [state, setRenderedState] = useState<UpdateState>({ phase: 'idle' });
  const [noticeHidden, setNoticeHidden] = useState(false);

  // The menu and the daily timer call in from closures older than this render,
  // so they read the phase from here.
  const stateRef = useRef<UpdateState>(state);
  const setState = (next: UpdateState) => {
    stateRef.current = next;
    setRenderedState(next);
  };

  // Set before `supported`, which is what lets the first check run.
  const firstLaunchRef = useRef(false);

  const runCheck = async (asked: boolean) => {
    // Never talk over a check or install in progress, or an update that only
    // needs a restart.
    if (['checking', 'installing', 'ready'].includes(stateRef.current.phase)) return;
    const before = stateRef.current;
    if (asked) setState({ phase: 'checking' });
    try {
      const version = await invoke<string | null>('check_for_update');
      // An install may have started while a quiet check was in flight.
      if (!asked && stateRef.current !== before) return;
      if (version) {
        setState({ phase: 'available', version });
        setNoticeHidden(false);
      } else {
        setState({ phase: 'current' });
      }
    } catch (err) {
      if (asked) setState({ phase: 'failed', message: String(err), version: null });
      else console.warn('Update check failed:', err);
    }
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [metadata, settings] = await Promise.all([
          invoke<AppMetadata>('get_app_metadata'),
          invoke<AppSettings>('get_app_settings'),
        ]);
        if (cancelled) return;
        // First launch contacts nobody: onboarding mentions the check, and
        // Settings can turn it off, before the first one happens.
        firstLaunchRef.current = !settings.onboardingComplete;
        setAutoCheckState(!settings.updateChecksDisabled);
        setSupported(metadata.updatesSupported);
      } catch (err) {
        console.error('Failed to load update settings:', err);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!supported || !autoCheck) return;
    if (!firstLaunchRef.current) runCheck(false);
    const timer = setInterval(() => runCheck(false), CHECK_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [supported, autoCheck]);

  const setAutoCheck = async (enabled: boolean) => {
    setAutoCheckState(enabled);
    try {
      const current = await invoke<AppSettings>('get_app_settings');
      await invoke('save_app_settings', { settings: { ...current, updateChecksDisabled: !enabled } });
    } catch (err) {
      console.error('Failed to save the update setting:', err);
      setAutoCheckState(!enabled);
    }
  };

  const install = async (version: string) => {
    if (stateRef.current.phase === 'installing') return;
    setState({ phase: 'installing', version, percent: null });
    setNoticeHidden(false);
    const onPercent = new Channel<number>();
    onPercent.onmessage = (percent) => {
      if (stateRef.current.phase === 'installing') setState({ phase: 'installing', version, percent });
    };
    try {
      const installed = await invoke<string>('install_update', { onPercent });
      setState({ phase: 'ready', version: installed, interrupts: null });
    } catch (err) {
      setState({ phase: 'failed', message: String(err), version });
    }
  };

  const restart = async () => {
    const current = stateRef.current;
    if (current.phase !== 'ready') return;
    try {
      if (!current.interrupts) {
        const interrupts = describeUnfinishedWork(await invoke<UnfinishedWork>('get_unfinished_work'));
        if (interrupts) {
          setState({ ...current, interrupts });
          return;
        }
      }
      await invoke('restart_app');
    } catch (err) {
      // On Windows the restart is what runs the installer, so it can still fail.
      setState({ phase: 'failed', message: String(err), version: current.version });
    }
  };

  const hideNotice = () => {
    setNoticeHidden(true);
    // The warning describes this moment; ask again on the next restart.
    if (stateRef.current.phase === 'ready') setState({ ...stateRef.current, interrupts: null });
  };

  return {
    supported,
    autoCheck,
    setAutoCheck,
    state,
    noticeHidden,
    hideNotice,
    check: () => runCheck(true),
    install,
    restart,
  };
}
