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
        className: 'btn',
      };
    case 'idle':
      return {
        label: 'Sync ready',
        ariaLabel: 'Sync status: Ready. Click to sync now',
        icon: 'sync',
        className: 'btn',
      };
    case 'syncing':
      return {
        label: 'Syncing...',
        ariaLabel: 'Sync status: Syncing in progress',
        icon: 'sync',
        className: 'btn',
      };
    case 'synced':
      return {
        label: 'Synced',
        ariaLabel: lastSyncAt
          ? `Sync status: Synced at ${lastSyncAt}. Click to sync now`
          : 'Sync status: Synced. Click to sync now',
        icon: 'check',
        className: 'btn',
      };
    case 'offline':
      return {
        label: 'Offline',
        ariaLabel: 'Sync status: Offline. Click to retry sync',
        icon: 'sync-off',
        className: 'btn',
      };
    case 'locked':
      return {
        label: 'Sync locked',
        ariaLabel: 'Sync status: Locked. Open settings to unlock E2EE',
        icon: 'sync-off',
        className: 'btn btn-danger',
      };
    case 'error':
      return {
        label: 'Sync error',
        ariaLabel: error
          ? `Sync status: Error (${error}). Open Sync settings`
          : 'Sync status: Error. Open Sync settings',
        icon: 'sync-off',
        className: 'btn btn-danger',
      };
  }
}

export function SyncStatusBadge({ status, lastSyncAt, error, onClick }: SyncStatusBadgeProps) {
  const presentation = getStatusPresentation(status, lastSyncAt, error);

  return (
    <button
      type="button"
      className={presentation.className}
      data-sync-status={status}
      aria-label={presentation.ariaLabel}
      title={error ?? presentation.ariaLabel}
      disabled={status === 'syncing'}
      onClick={onClick}
    >
      <Icon name={presentation.icon} size={16} />
      <span>{presentation.label}</span>
    </button>
  );
}
