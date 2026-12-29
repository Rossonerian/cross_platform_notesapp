import type { SyncStatus } from '@pebble/core';
import type { IconName } from '@pebble/themes';
import { Icon } from './Icon';

export interface SyncStatusBadgeProps {
  status: SyncStatus;
  lastSyncAt: string | null;
  error: string | null;
  onClick: () => void;
}

interface StatusPresentation {
  label: string;
  ariaLabel: string;
  icon: IconName;
  className: string;
}

function getStatusPresentation(
  status: SyncStatus,
  lastSyncAt: string | null,
  error: string | null,
): StatusPresentation {
  switch (status) {
    case 'disabled':
      return {
        label: 'Local only',
        ariaLabel: 'Sync status: Local only. Open Sync and E2EE settings',
        icon: 'sync-off',
        className: 'sync-status-btn',
      };
    case 'idle':
      return {
        label: 'Sync ready',
        ariaLabel: 'Sync status: Ready. Click to sync now',
        icon: 'sync',
        className: 'sync-status-btn',
      };
    case 'syncing':
      return {
        label: 'Syncing...',
        ariaLabel: 'Sync status: Syncing in progress',
        icon: 'sync',
        className: 'sync-status-btn',
      };
    case 'synced':
      return {
        label: 'Synced',
        ariaLabel: lastSyncAt
          ? `Sync status: Synced at ${lastSyncAt}. Click to sync now`
          : 'Sync status: Synced. Click to sync now',
        icon: 'check',
        className: 'sync-status-btn',
      };
    case 'offline':
      return {
        label: 'Offline',
        ariaLabel: 'Sync status: Offline. Click to retry sync',
        icon: 'sync-off',
        className: 'sync-status-btn',
      };
    case 'locked':
      return {
        label: 'Sync locked',
        ariaLabel: 'Sync status: Locked. Open settings to unlock E2EE',
        icon: 'sync-off',
        className: 'sync-status-btn sync-status-danger',
      };
    case 'error':
      return {
        label: 'Sync error',
        ariaLabel: error
          ? `Sync status: Error (${error}). Open Sync settings`
          : 'Sync status: Error. Open Sync settings',
        icon: 'sync-off',
        className: 'sync-status-btn sync-status-danger',
      };
  }
}

export function SyncStatusBadge({ status, lastSyncAt, error, onClick }: SyncStatusBadgeProps) {
  const presentation = getStatusPresentation(status, lastSyncAt, error);
  const isSyncing = status === 'syncing';

  return (
    <button
      type="button"
      className={presentation.className}
      data-sync-status={status}
      aria-label={presentation.ariaLabel}
      title={error ?? presentation.ariaLabel}
      aria-disabled={isSyncing ? 'true' : undefined}
      onClick={() => {
        if (!isSyncing) {
          onClick();
        }
      }}
    >
      <span className="sync-status-icon" aria-hidden="true">
        <Icon name={presentation.icon} size={16} />
      </span>
      <span className="sync-status-label">{presentation.label}</span>
    </button>
  );
}
