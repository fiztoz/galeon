import { X as CloseIcon } from 'lucide-react';
import { Dialog } from './Dialogs';
import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  Folder,
  File,
  ChevronRight,
  Upload,
  Plus,
  Loader2,
  AlertTriangle,
  Eye,
  EyeOff,
  ArrowUpToLine,
  Search,
  RotateCw,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
} from 'lucide-react';
import { formatSize } from './Explorer';
import { useMultiSelect } from '../hooks/useMultiSelect';
import { useRefreshAfterTransfers } from '../hooks/useRefreshAfterTransfers';
import { useFileListKeyboardNav, isInteractiveTarget, initialTypeAhead, measurePageSize } from '../hooks/useFileListKeyboard';
import { PaneChrome } from './PaneChrome';
import { initialPathHistory, moveWithinHistory, pushPath } from '../pathHistory';
import {
  GALEON_LOCAL_PATHS_MIME,
  GALEON_REMOTE_KEYS_MIME,
  dragHasType,
  readDragJson,
} from './paneDrag';

// ─── Types ────────────────────────────────────────────────────────────────────

/** Mirrors the Rust `LocalEntry` struct from src-tauri/src/commands/local.rs. */
interface LocalEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number | null;
  modifiedMs: number | null;
  isHidden: boolean;
  parentPath: string | null;
}

export interface LocalPaneProps {
  initialPath?: string;
  /** The remote pane's current prefix, used as the upload destination hint. */
  remotePrefix: string;
  onUploadToRemote: (paths: string[], targetPrefix: string) => void;
  /** In-app drag from the remote pane: download these keys into `targetDir`. */
  onDownloadToLocal?: (remoteKeys: string[], targetDir: string) => void;
  onRegisterCommands?: (cmds: { refresh: () => void; newFolder: () => void }) => void;
  active?: boolean;
  /** Called when the local pane navigates to a new directory. */
  onPathChange?: (path: string) => void;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

type SortKey = 'name' | 'size' | 'date';

const sortEntries = (
  entries: LocalEntry[],
  sortKey: SortKey,
  sortDir: 'asc' | 'desc',
): LocalEntry[] => {
  const sorted = [...entries].sort((a, b) => {
    // Dirs always first
    if (a.isDir && !b.isDir) return -1;
    if (!a.isDir && b.isDir) return 1;

    let cmp = 0;
    switch (sortKey) {
      case 'name':
        cmp = a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
        break;
      case 'size':
        cmp = (a.size ?? 0) - (b.size ?? 0);
        break;
      case 'date':
        cmp = (a.modifiedMs ?? 0) - (b.modifiedMs ?? 0);
        break;
    }
    return sortDir === 'asc' ? cmp : -cmp;
  });
  return sorted;
};

// ─── Component ────────────────────────────────────────────────────────────────

export const LocalPane: React.FC<LocalPaneProps> = ({
  initialPath,
  remotePrefix,
  onUploadToRemote,
  onDownloadToLocal,
  onRegisterCommands,
  onPathChange,
}) => {
  // ── State ──────────────────────────────────────────────────────────────────
  const [currentPath, setCurrentPath] = useState(() => {
    return initialPath || '/';
  });
  const [entries, setEntries] = useState<LocalEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [listFailed, setListFailed] = useState(false);

  // Sort & filter
  const [searchQuery, setSearchQuery] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('name');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc');

  // Hidden files toggle (default OFF — macOS convention)
  const [showHidden, setShowHidden] = useState(false);

  // New folder modal
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');

  // ── In-app drag state (remote → local) ───────────────────────────────────
  // HTML5 only, additive over Tauri's native OS drop: we only preventDefault
  // when the remote pane's MIME is present, so OS file drags still reach the
  // window-level `tauri://drag-drop` listener untouched.
  const [dragOverRemote, setDragOverRemote] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const tbodyRef = useRef<HTMLTableSectionElement | null>(null);
  const listNonceRef = useRef(0);

  // ── Fetch directory ────────────────────────────────────────────────────────
  /** `quiet` keeps the current rows on screen, and keeps them if it fails. */
  const fetchDirectory = useCallback(async (path: string, quiet = false) => {
    const nonce = ++listNonceRef.current;
    if (!quiet) {
      setLoading(true);
      setError('');
      setListFailed(false);
    }
    try {
      const res = await invoke<LocalEntry[]>('list_local_directory', { path });
      if (nonce !== listNonceRef.current) return;
      setEntries(res);
    } catch (err: unknown) {
      if (quiet || nonce !== listNonceRef.current) return;
      const msg = typeof err === 'string' ? err : err instanceof Error ? err.message : String(err);
      setError(msg.replace(/^Error:\s*/i, '') || 'Failed to list directory.');
      setListFailed(true);
    } finally {
      if (nonce === listNonceRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchDirectory(currentPath);
    // The parent owns persistence and mirrors this back as `initialPath`, so the
    // pane keeps exactly one source of truth for the current directory.
    onPathChange?.(currentPath);
  }, [currentPath, fetchDirectory, onPathChange]);

  // A pane that is loading, or that shows an error, gets a normal refresh.
  useRefreshAfterTransfers('download', currentPath, () => fetchDirectory(currentPath, !loading && !listFailed));

  // ── Register commands with parent ──────────────────────────────────────────
  const refresh = useCallback(() => fetchDirectory(currentPath), [currentPath, fetchDirectory]);

  const handleNewFolder = useCallback(() => {
    setShowNewFolder(true);
    setNewFolderName('');
  }, []);

  useEffect(() => {
    onRegisterCommands?.({ refresh, newFolder: handleNewFolder });
  }, [refresh, handleNewFolder, onRegisterCommands]);

  // ── Filtered + sorted entries ──────────────────────────────────────────────
  const filteredEntries = useMemo(() => {
    let result = entries;

    // Hidden filter
    if (!showHidden) {
      result = result.filter((e) => !e.isHidden);
    }

    // Search filter
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      result = result.filter((e) => e.name.toLowerCase().includes(q));
    }

    return sortEntries(result, sortKey, sortDirection);
  }, [entries, showHidden, searchQuery, sortKey, sortDirection]);

  // ── Selection ──────────────────────────────────────────────────────────────
  // The same gesture model as the remote pane: a plain click replaces the
  // selection, Cmd/Ctrl-click toggles, Shift extends.
  const localRows = useMemo(() => filteredEntries.map(e => ({ fullKey: e.path })), [filteredEntries]);
  const { selectedItems, cursorIndex, handleSelectItem, handleSelectAll, clearSelection } =
    useMultiSelect(localRows);

  // Dragging a selected row drags the whole selection.
  const localDragPaths = (entry: LocalEntry): string[] => {
    if (selectedItems.has(entry.path) && selectedItems.size > 0) return [...selectedItems];
    return [entry.path];
  };

  // ── Navigation history ─────────────────────────────────────────────────────
  // The local pane keeps its own stack of directories. Back and Forward walk
  // it; every other move — path segment, folder, Up — records a new entry.
  const [history, setHistory] = useState(() => initialPathHistory(currentPath));

  /** Move to another directory. `record` is false for back/forward moves. */
  const goTo = (next: string, record: boolean = true) => {
    setHistory(h => (record ? pushPath(h, next) : moveWithinHistory(h, next)));
    setCurrentPath(next);
    clearSelection();
  };

  const goBack = () => {
    const previous = history.past[history.past.length - 1];
    if (previous === undefined) return;
    goTo(previous, false);
  };

  const goForward = () => {
    const next = history.future[0];
    if (next === undefined) return;
    goTo(next, false);
  };

  // ── Sort handler ───────────────────────────────────────────────────────────
  const handleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      setSortKey(key);
      setSortDirection('asc');
    }
  };

  // ── Navigation ─────────────────────────────────────────────────────────────
  const handleDoubleClick = (entry: LocalEntry) => {
    if (entry.isDir) {
      goTo(entry.path);
    }
  };

  // ── Keyboard navigation ────────────────────────────────────────────────────
  // The pane owns its keys: arrows walk the rows, Enter opens, Cmd+A selects
  // everything, Escape clears. The listener stays on the pane so dialogs and
  // the command palette keep their own shortcuts.
  const paneRef = useRef<HTMLDivElement | null>(null);

  const typeAheadRef = useRef(initialTypeAhead());

  const handlePaneKeyDown = useFileListKeyboardNav({
    count: filteredEntries.length,
    cursor: cursorIndex,
    onMove: (index, extend) => {
      const entry = filteredEntries[index];
      if (!entry) return;
      // A shift move extends from the anchor; the anchor itself must not
      // move, or the next shift move would range from the wrong row.
      handleSelectItem(entry.path, index, extend ? { shift: true } : {});
    },
    onOpen: (index) => {
      const entry = filteredEntries[index];
      if (entry) handleDoubleClick(entry);
    },
    onSelectAll: () => {
      // Select-all is idempotent: pressing it twice must not deselect.
      if (selectedItems.size !== filteredEntries.length) handleSelectAll();
    },
    onClear: clearSelection,
    // Every row is rendered, so there are no windowed offsets to compute.
    onScrollTo: (index) => {
      tbodyRef.current?.querySelector(`[data-row-index="${index}"]`)?.scrollIntoView({ block: 'nearest' });
    },
    // The list scrolls inside `.pane-content`, not the pane itself.
    pageSize: () => measurePageSize(tbodyRef.current?.closest('.pane-content')),
    typeAhead: { names: filteredEntries.map((entry) => entry.name), state: typeAheadRef },
  });

  const navigateUp = () => {
    // Derive parent from path string (no invoke needed)
    const parts = currentPath.split('/');
    // Remove trailing empty segment from trailing slash
    if (parts.length > 1 && parts[parts.length - 1] === '') parts.pop();
    if (parts.length > 1) {
      parts.pop();
      const parent = parts.join('/') || '/';
      goTo(parent);
    }
  };

  // ── Create folder ──────────────────────────────────────────────────────────
  const handleCreateFolder = async () => {
    const name = newFolderName.trim();
    if (!name) return;
    const sep = currentPath.endsWith('/') ? '' : '/';
    const fullPath = currentPath + sep + name;
    try {
      await invoke('create_local_folder', { path: fullPath });
      setShowNewFolder(false);
      fetchDirectory(currentPath);
    } catch (err: unknown) {
      const msg = typeof err === 'string' ? err : err instanceof Error ? err.message : String(err);
      setError(msg.replace(/^Error:\s*/i, '') || 'Failed to create folder.');
    }
  };

  // ── Upload to remote ───────────────────────────────────────────────────────
  const handleUploadSelected = () => {
    if (selectedItems.size === 0) return;
    const paths = [...selectedItems];
    onUploadToRemote(paths, remotePrefix);
    clearSelection();
  };

  // ── Format helpers ─────────────────────────────────────────────────────────
  const formatDate = (ms: number | null) => {
    if (ms === null) return '-';
    return new Date(ms).toLocaleString();
  };

  // ── Path bar segments ──────────────────────────────────────────────────────
  const pathSegments = useMemo(() => {
    const trimmed = currentPath.replace(/\/+$/, '');
    if (!trimmed) return [];
    return trimmed.split('/').filter(Boolean);
  }, [currentPath]);

  const navigateToSegment = (index: number) => {
    const joined = '/' + pathSegments.slice(0, index + 1).join('/');
    goTo(joined);
  };

  // ── Render ─────────────────────────────────────────────────────────────────
  const hasSelection = selectedItems.size > 0;

  return (
    <div
      ref={paneRef}
      className="file-pane flex flex-col h-full bg-zinc-950 text-zinc-100"
      tabIndex={0}
      onKeyDown={handlePaneKeyDown}
      onDragOver={(e) => {
        if (dragHasType(e, GALEON_REMOTE_KEYS_MIME)) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          setDragOverRemote(true);
        }
      }}
      onDragLeave={() => setDragOverRemote(false)}
      onDrop={(e) => {
        if (!dragHasType(e, GALEON_REMOTE_KEYS_MIME)) return;
        e.preventDefault();
        setDragOverRemote(false);
        const keys = readDragJson<string[]>(e, GALEON_REMOTE_KEYS_MIME);
        if (keys && keys.length > 0) onDownloadToLocal?.(keys, currentPath);
      }}
    >
      {/* Chrome row */}
      <PaneChrome
        navigation={
          <>
            <button
              onClick={goBack}
              disabled={history.past.length === 0}
              aria-label="Back"
              title="Back"
              className="ui-button ui-button-ghost disabled:opacity-30"
            >
              <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            </button>
            <button
              onClick={goForward}
              disabled={history.future.length === 0}
              aria-label="Forward"
              title="Forward"
              className="ui-button ui-button-ghost disabled:opacity-30"
            >
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
            <button
              onClick={navigateUp}
              disabled={pathSegments.length === 0}
              aria-label="Go up"
              title="Go up one level"
              className="ui-button ui-button-ghost disabled:opacity-30"
            >
              <ArrowUp className="w-4 h-4" aria-hidden="true" />
            </button>
          </>
        }
        path={
          <nav aria-label="Local path" className="flex items-center space-x-1 min-w-0 galeon-scrollbar">
            <span className="text-xs bg-zinc-800 text-zinc-400 px-2 py-0.5 rounded font-medium mr-1 shrink-0">
              LOCAL
            </span>
            <button
              onClick={() => goTo('/')}
              className="text-gale-teal hover:text-deep-current font-medium"
            >
              /
            </button>
            {pathSegments.map((seg, idx) => (
              <React.Fragment key={idx}>
                <ChevronRight className="w-4 h-4 text-zinc-500 flex-shrink-0" />
                <button
                  onClick={() => navigateToSegment(idx)}
                  className="text-gale-teal hover:text-deep-current truncate font-medium"
                >
                  {seg}
                </button>
              </React.Fragment>
            ))}
          </nav>
        }
        search={
          <div className="pane-search">
            <Search size={14} aria-hidden="true" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              aria-label="Search local files"
              placeholder="Search local files…"
              className="connection-field text-zinc-100 placeholder:text-zinc-500"
              autoCapitalize="off"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        }
        actions={
          <div className="pane-actions">
            <button
              onClick={handleUploadSelected}
              disabled={!hasSelection}
              className="ui-button ui-button-primary"
            >
              <ArrowUpToLine className="w-4 h-4" />
              <span>Upload selected</span>
            </button>
            <button
              onClick={() => setShowNewFolder(true)}
              className="ui-button ui-button-secondary"
            >
              <Plus className="w-4 h-4" />
              <span>New folder</span>
            </button>
            <button
              onClick={() => fetchDirectory(currentPath)}
              className="ui-button ui-button-ghost"
              aria-label="Refresh files"
              title="Refresh files"
            >
              <RotateCw size={14} aria-hidden="true" />
            </button>
          </div>
        }
        filters={
          <div className="pane-filters">
            <button
              onClick={() => setShowHidden(!showHidden)}
              aria-pressed={showHidden}
              className="pane-filter-button flex items-center gap-1.5"
            >
              {showHidden ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
              Hidden
            </button>
            <span className="text-xs text-zinc-500">Sort:</span>
            {(['name', 'size', 'date'] as SortKey[]).map((key) => (
              <button
                key={key}
                onClick={() => handleSort(key)}
                aria-pressed={sortKey === key}
                className="pane-filter-button"
              >
                {key === 'name' ? 'Name' : key === 'size' ? 'Size' : 'Date'}
                {sortKey === key && (sortDirection === 'asc' ? ' ↑' : ' ↓')}
              </button>
            ))}
            {(searchQuery || showHidden) && (
              <button
                onClick={() => { setSearchQuery(''); setShowHidden(false); }}
                className="px-2 py-1 text-xs text-zinc-400 hover:text-zinc-200"
              >
                Clear
              </button>
            )}
          </div>
        }
      />

      {/* Content area */}
      <div className={`pane-content flex-1 overflow-auto galeon-scrollbar ${dragOverRemote ? 'ring-2 ring-inset ring-gale-teal/60 bg-gale-teal/5' : ''}`}>
        {dragOverRemote && (
          <div className="mb-2 text-xs text-gale-teal font-medium px-1">Drop to download here</div>
        )}
        {error && (
          <div role="alert" className="p-3 mb-4 text-sm bg-status-danger/10 border border-status-danger/30 text-status-danger rounded-lg flex items-start justify-between gap-3">
            <span className="min-w-0 break-words">{error}</span>
            <button
              type="button"
              onClick={() => setError('')}
              className="shrink-0 text-status-danger hover:text-status-danger text-lg leading-none"
              aria-label="Dismiss error"
            >
              <CloseIcon size={16} aria-hidden="true" />
            </button>
          </div>
        )}

        {loading ? (
          <div className="flex flex-col justify-center items-center h-48 gap-3">
            <Loader2 className="w-6 h-6 text-gale-teal animate-spin" />
            <span className="text-zinc-400 text-sm">Loading…</span>
          </div>
        ) : (
          <div className="file-list">
            <table className="file-table text-left border-collapse">
              <thead>
                <tr className="border-b border-zinc-800 bg-zinc-900 text-zinc-400 text-xs font-medium">
                  <th className="px-4 py-3 w-10">
                    <input
                      type="checkbox"
                      aria-label="Select all visible local items"
                      checked={filteredEntries.length > 0 && selectedItems.size === filteredEntries.length}
                      onChange={handleSelectAll}
                      className="w-4 h-4 rounded border-zinc-600 bg-zinc-800 text-gale-teal focus:ring-gale-teal focus:ring-1 accent-gale-teal"
                    />
                  </th>
                  <th
                    aria-sort={sortKey === 'name' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}
                    className="px-6 py-3 cursor-pointer hover:text-zinc-200 select-none"
                  >
                    <button type="button" onClick={() => handleSort('name')}>Name {sortKey === 'name' && (sortDirection === 'asc' ? '↑' : '↓')}</button>
                  </th>
                  <th
                    aria-sort={sortKey === 'size' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}
                    className="px-6 py-3 w-40 cursor-pointer hover:text-zinc-200 select-none"
                  >
                    <button type="button" onClick={() => handleSort('size')}>Size {sortKey === 'size' && (sortDirection === 'asc' ? '↑' : '↓')}</button>
                  </th>
                  <th
                    aria-sort={sortKey === 'date' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}
                    className="px-6 py-3 w-60 cursor-pointer hover:text-zinc-200 select-none"
                  >
                    <button type="button" onClick={() => handleSort('date')}>Modified {sortKey === 'date' && (sortDirection === 'asc' ? '↑' : '↓')}</button>
                  </th>
                </tr>
              </thead>
              <tbody ref={tbodyRef} className="divide-y divide-zinc-800/50 text-sm text-zinc-200">
                {filteredEntries.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-6 py-14 text-center text-zinc-500">
                      <div className="flex flex-col items-center gap-3 max-w-sm mx-auto">
                        {listFailed ? (
                          <>
                            <AlertTriangle className="w-10 h-10 text-status-danger" />
                            <p className="text-sm text-zinc-300">Couldn&apos;t load this folder</p>
                            <p className="text-xs text-zinc-500">
                              Its contents are unknown — this is not an empty folder.
                            </p>
                            <button
                              type="button"
                              onClick={() => fetchDirectory(currentPath)}
                              className="mt-1 px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 rounded-lg text-xs font-medium text-zinc-200"
                            >
                              Try again
                            </button>
                          </>
                        ) : searchQuery || showHidden ? (
                          <>
                            <Folder className="w-10 h-10 text-zinc-600 opacity-70" />
                            <p className="text-sm text-zinc-400">No matching items</p>
                            <button
                              type="button"
                              onClick={() => { setSearchQuery(''); setShowHidden(false); }}
                              className="text-xs text-gale-teal hover:text-deep-current"
                            >
                              Clear search / filter
                            </button>
                          </>
                        ) : (
                          <>
                            <Folder className="w-10 h-10 text-zinc-600 opacity-70" />
                            <p className="text-sm text-zinc-300">This folder is empty</p>
                            <p className="text-xs text-zinc-500">
                              Create a folder, or download files from the remote pane.
                            </p>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ) : (
                  filteredEntries.map((entry, index) => (
                    <tr
                      key={entry.path}
                      data-row-index={index}
                      draggable={!entry.isDir}
                      aria-selected={selectedItems.has(entry.path)}
                      onDragStart={(e) => {
                        if (entry.isDir) { e.preventDefault(); return; }
                        e.dataTransfer.setData(GALEON_LOCAL_PATHS_MIME, JSON.stringify(localDragPaths(entry)));
                        e.dataTransfer.effectAllowed = 'copy';
                      }}
                      onClick={(e) => {
                        if (isInteractiveTarget(e.target)) return;
                        // The pane takes the focus so the arrow keys keep
                        // walking the rows straight after a click.
                        paneRef.current?.focus();
                        handleSelectItem(entry.path, index, {
                          shift: e.shiftKey,
                          toggle: e.metaKey || e.ctrlKey,
                        });
                      }}
                      onDoubleClick={() => handleDoubleClick(entry)}
                      className={`hover:bg-zinc-800/40 cursor-pointer transition-colors ${
                        selectedItems.has(entry.path) ? 'bg-gale-teal/10 border-l-2 border-gale-teal' : ''
                      } ${entry.isHidden ? 'opacity-50' : ''} ${index === cursorIndex ? 'is-cursor' : ''}`}
                    >
                      <td className="px-4 py-3">
                        <input
                          type="checkbox"
                          aria-label={`Select ${entry.name}`}
                          checked={selectedItems.has(entry.path)}
                          onChange={() => {}}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleSelectItem(entry.path, index, {
                              toggle: !e.shiftKey,
                              shift: e.shiftKey,
                            });
                          }}
                          className="w-4 h-4 rounded border-zinc-600 bg-zinc-800 text-gale-teal focus:ring-gale-teal focus:ring-1 accent-gale-teal"
                        />
                      </td>
                      <td className="px-6 py-3">
                        <div className="file-name">
                        {entry.isDir ? (
                          <Folder className="w-5 h-5 text-gale-teal flex-shrink-0" />
                        ) : (
                          <File className="w-5 h-5 text-zinc-400 flex-shrink-0" />
                        )}
                        <div className="min-w-0">
                          <button type="button" onClick={(event) => { event.stopPropagation(); handleSelectItem(entry.path, index, { shift: event.shiftKey, toggle: event.metaKey || event.ctrlKey }); }}
                            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); handleDoubleClick(entry); } }} title={entry.name} className="block max-w-full hover:text-gale-teal">{entry.name}</button>
                          <span className="compact-date">{formatDate(entry.modifiedMs)}</span>
                        </div>
                        </div>
                      </td>
                      <td className="px-6 py-3 text-zinc-400 metric-text">
                        {entry.isDir ? '—' : formatSize(entry.size)}
                      </td>
                      <td className="px-6 py-3 text-zinc-400 metric-text">
                        {formatDate(entry.modifiedMs)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Floating Batch Toolbar */}
      {hasSelection && (
        <div className="pane-selection">
          <div className="text-sm">
            <span className="text-sm text-zinc-300">
              <span className="font-semibold">{selectedItems.size}</span> selected
            </span>
            <div className="h-6 w-px bg-zinc-700" />
            <button
              onClick={clearSelection}
              className="text-sm text-zinc-400 hover:text-zinc-200"
            >
              Deselect All
            </button>
            <button
              onClick={handleUploadSelected}
              className="flex items-center space-x-1 px-3 py-1.5 bg-gale-teal text-on-accent hover:bg-deep-current hover:text-white rounded-lg text-sm font-semibold transition-colors"
            >
              <Upload className="w-4 h-4" />
              <span>Upload selected</span>
            </button>
          </div>
        </div>
      )}

      {/* New Folder Modal */}
      {showNewFolder && (
        <Dialog title="New Folder" onClose={() => setShowNewFolder(false)}>
            <input
              ref={inputRef}
              aria-label="Folder name"
              type="text"
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleCreateFolder()}
              placeholder="Folder name"
              className="w-full px-4 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-zinc-100 focus:outline-none focus:border-gale-teal focus:ring-1 focus:ring-gale-teal transition-all mb-4"
              autoFocus
              autoCapitalize="off"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
            />
            <div className="flex justify-end space-x-2">
              <button
                onClick={() => setShowNewFolder(false)}
                className="px-4 py-2 text-sm text-zinc-400 hover:text-zinc-200"
              >
                Cancel
              </button>
              <button
                onClick={handleCreateFolder}
                disabled={!newFolderName.trim()}
                className="px-4 py-2 bg-gale-teal hover:bg-deep-current hover:text-white text-on-accent rounded-lg text-sm font-medium disabled:opacity-40 disabled:cursor-not-allowed"
              >
                Create
              </button>
            </div>
        </Dialog>
      )}
    </div>
  );
};
