import { useUiStore } from '../state/uiStore';
import { Icon } from './Icon';

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export interface BackupBannerProps {
  firstLaunchAt: string;
  onExportBackup: () => void;
  nowMs?: number;
  lastSyncAt?: string | null;
}

function pickLaterIso(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  const aMs = Date.parse(a);
  const bMs = Date.parse(b);
  if (Number.isNaN(aMs)) return b;
  if (Number.isNaN(bMs)) return a;
  return aMs >= bMs ? a : b;
}

export function BackupBanner({
  firstLaunchAt,
  onExportBackup,
  nowMs,
  lastSyncAt: lastSyncAtProp,
}: BackupBannerProps) {
  const lastBackupAt = useUiStore((s) => s.lastBackupAt);
  const storeLastSyncAt = useUiStore((s) => s.lastSyncAt);
  const bannerDismissedSession = useUiStore((s) => s.bannerDismissedSession);
  const dismissBannerSession = useUiStore((s) => s.dismissBannerSession);

  if (bannerDismissedSession) {
    return null;
  }

  const effectiveLastSyncAt = lastSyncAtProp !== undefined ? lastSyncAtProp : storeLastSyncAt;
  const anchorIso = pickLaterIso(lastBackupAt, effectiveLastSyncAt) ?? firstLaunchAt;
  if (anchorIso.length === 0) {
    return null;
  }

  const anchorMs = Date.parse(anchorIso);
  if (Number.isNaN(anchorMs)) {
    return null;
  }

  const currentMs = nowMs ?? Date.now();
  if (currentMs - anchorMs <= SEVEN_DAYS_MS) {
    return null;
  }

  return (
    <aside className="card banner" role="region" aria-label="Backup reminder">
      <div>
        <strong>Backup recommended</strong>
        <p className="view-subtitle">
          It has been over 7 days since your last backup or sync. Export a .zip archive to keep your
          notes safe.
        </p>
      </div>
      <div className="view-toolbar">
        <button type="button" className="btn-primary" onClick={onExportBackup}>
          <Icon name="export" size={16} />
          <span>Export Backup</span>
        </button>
        <button type="button" className="btn" onClick={dismissBannerSession}>
          Dismiss
        </button>
      </div>
    </aside>
  );
}
