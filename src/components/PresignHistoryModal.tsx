import { X as CloseIcon } from 'lucide-react';
import { openUrl } from '@tauri-apps/plugin-opener';
import { useEffect, useId, useState } from 'react';
import { Check, Clock, Copy, ExternalLink, Link, Trash2 } from 'lucide-react';
import type { PresignHistoryEntry } from '../types';
import { ModalSurface } from './ModalSurface';
import { ConfirmDialog } from './Dialogs';
import { formatTimeLeft, presignExpiry } from '../presignExpiry';

/** The current time, refreshed every 30 seconds so "time left" stays honest while open. */
const useNow = () => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
};

const HistoryItem: React.FC<{
  entry: PresignHistoryEntry;
  now: number;
  onDelete: (id: string) => void;
}> = ({ entry, now, onDelete }) => {
  const [copied, setCopied] = useState(false);

  const createdAt = new Date(entry.createdAt);
  const { expiresAt, secondsLeft, expired: isExpired } = presignExpiry(entry.createdAt, entry.expiresInSeconds, now);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(entry.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error('Failed to copy:', err);
    }
  };

  const handleOpen = async () => {
    if (isExpired) return;
    try {
      await openUrl(entry.url);
    } catch (err) {
      console.error('Failed to open URL:', err);
    }
  };

  return (
    <div className={`p-3 rounded-lg border ${isExpired ? 'bg-zinc-900/50 border-zinc-800' : 'bg-zinc-800/50 border-zinc-700'}`}>
      <div className="flex items-center justify-between">
        <div className="flex items-center space-x-2 min-w-0">
          <span className={`text-sm font-medium truncate ${isExpired ? 'text-zinc-500' : ''}`}>{entry.fileName}</span>
          {(entry.operation === 'upload') && (
            <span className="text-[10px] uppercase tracking-wider bg-status-warning/10 text-status-warning px-1.5 py-0.5 rounded font-semibold">Upload</span>
          )}
          {isExpired && <span className="text-xs text-status-danger">Expired</span>}
        </div>
        <div className="flex items-center space-x-1">
          <button
            type="button"
            onClick={handleCopy}
            aria-label={copied ? `Copied link to ${entry.fileName}` : `Copy link to ${entry.fileName}`}
            title="Copy link"
            className="p-1 hover:bg-zinc-700 rounded text-zinc-400 hover:text-zinc-200"
          >
            {copied ? <Check className="w-4 h-4 text-status-success" /> : <Copy className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={handleOpen}
            disabled={isExpired}
            title={isExpired ? 'Link expired' : 'Open in browser'}
            aria-label={`Open link to ${entry.fileName} in browser`}
            className="p-1 hover:bg-zinc-700 rounded text-zinc-400 hover:text-zinc-200 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <ExternalLink className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => onDelete(entry.id)}
            aria-label={`Remove ${entry.fileName} from history`}
            title="Remove from history"
            className="p-1 hover:bg-zinc-700 rounded text-zinc-400 hover:text-status-danger"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </div>
      <div className="flex items-center space-x-3 mt-1 text-xs text-zinc-500 metric-text">
        <span className="flex items-center space-x-1">
          <Clock className="w-3 h-3" />
          <span>
            {isExpired ? 'Expired' : `${formatTimeLeft(secondsLeft)} left`}
            {' · '}
            <time dateTime={expiresAt.toISOString()}>
              {isExpired ? '' : 'until '}{expiresAt.toLocaleString()}
            </time>
          </span>
        </span>
        <span>•</span>
        <span>Created {createdAt.toLocaleDateString()} {createdAt.toLocaleTimeString()}</span>
      </div>
    </div>
  );
};

export interface PresignHistoryModalProps {
  entries: PresignHistoryEntry[];
  onClearAll: () => void;
  onDelete: (entryId: string) => void;
  onClose: () => void;
}

/**
 * "Shared Links History" dialog, lifted out of App.tsx so the shell stays a
 * shell. The parent decides *whether* it is open; this owns what it shows.
 */
export const PresignHistoryModal: React.FC<PresignHistoryModalProps> = ({
  entries,
  onClearAll,
  onDelete,
  onClose,
}) => {
  const titleId = useId();
  const now = useNow();
  const [confirmClear, setConfirmClear] = useState(false);
  return (
    <ModalSurface
      labelledBy={titleId}
      onClose={onClose}
      className="bg-zinc-900 border border-zinc-800 galeon-modal-panel rounded-xl p-6 w-[600px] shadow-2xl"
    >
      <div className="flex items-center justify-between mb-4">
        <h3 id={titleId} className="text-lg font-semibold flex items-center space-x-2">
          <Link className="w-5 h-5 text-gale-teal" aria-hidden="true" />
          <span>Shared links history</span>
        </h3>
        <div className="flex items-center space-x-2">
          {entries.length > 0 && (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              className="flex items-center space-x-1 text-xs text-status-danger hover:text-status-danger"
            >
              <Trash2 className="w-3 h-3" aria-hidden="true" />
              <span>Clear all</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="text-zinc-400 hover:text-zinc-200 text-xl"
            aria-label="Close shared links history"
          >
            <CloseIcon size={16} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="space-y-2">
        {entries.length === 0 ? (
          <div className="text-center py-8 text-zinc-500">
            <Link className="w-8 h-8 mx-auto mb-2 opacity-50" aria-hidden="true" />
            <p>No shared links yet</p>
            <p className="text-xs mt-1">Generate a share link from the file context menu</p>
          </div>
        ) : (
          entries.map((entry) => (
            <HistoryItem
              key={entry.id}
              entry={entry}
              now={now}
              onDelete={onDelete}
            />
          ))
        )}
      </div>

      {confirmClear && (
        <ConfirmDialog
          title="Clear shared links history?"
          tone="danger"
          confirmLabel="Clear all"
          onCancel={() => setConfirmClear(false)}
          onConfirm={() => {
            setConfirmClear(false);
            onClearAll();
          }}
        >
          <p className="text-sm text-zinc-400 mb-4">
            All {entries.length} saved link{entries.length === 1 ? '' : 's'} are removed from this list.
            Links you already shared keep working until they expire.
          </p>
        </ConfirmDialog>
      )}
    </ModalSurface>
  );
};

export default PresignHistoryModal;
