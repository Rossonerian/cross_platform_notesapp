import type { DocStore } from '@pebble/core';
import { applyTheme, THEME_IDS, type Mode, type ThemeId } from '@pebble/themes';
import { useCallback, useEffect, useState } from 'react';
import { BackupBanner } from '../components/BackupBanner';
import { CommandPalette } from '../components/CommandPalette';
import { Icon } from '../components/Icon';
import { QuickCaptureModal } from '../components/QuickCaptureModal';
import { SettingsModal } from '../components/SettingsModal';
import { SyncStatusBadge } from '../components/SyncStatusBadge';
import type { PlatformBridge } from '../platform/bridge';
import { useUiStore } from '../state/uiStore';
import { useVault } from '../vault/context';
import { BoardView } from '../views/BoardView';
import { CanvasView } from '../views/CanvasView';
import { TodayView } from '../views/TodayView';

const THEME_KV_KEY = 'ui:themeId';
const MODE_KV_KEY = 'ui:mode';
const SEED_COLOR_KV_KEY = 'ui:seedColor';
const QUICK_CAPTURE_SHORTCUT_KV_KEY = 'ui:quickCaptureShortcut';

export interface AppProps {
  bridge: PlatformBridge;
  kv: DocStore['kv'];
}

function isThemeId(value: string | null): value is ThemeId {
  return value !== null && (THEME_IDS as readonly string[]).includes(value);
}

function isMode(value: string | null): value is Mode {
  return value === 'light' || value === 'dark';
}

export function App({ bridge, kv }: AppProps) {
  const vault = useVault();

  const view = useUiStore((s) => s.view);
  const activeNoteId = useUiStore((s) => s.activeNoteId);
  const paletteOpen = useUiStore((s) => s.paletteOpen);
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const themeId = useUiStore((s) => s.themeId);
  const mode = useUiStore((s) => s.mode);
  const seedColor = useUiStore((s) => s.seedColor);
  const syncStatus = useUiStore((s) => s.syncStatus);
  const lastSyncAt = useUiStore((s) => s.lastSyncAt);
  const syncError = useUiStore((s) => s.syncError);
  const toast = useUiStore((s) => s.toast);

  const setView = useUiStore((s) => s.setView);
  const openNoteView = useUiStore((s) => s.openNoteView);
  const setSelectedTag = useUiStore((s) => s.setSelectedTag);
  const setPaletteOpen = useUiStore((s) => s.setPaletteOpen);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const setThemeId = useUiStore((s) => s.setThemeId);
  const setMode = useUiStore((s) => s.setMode);
  const setSeedColor = useUiStore((s) => s.setSeedColor);
  const setLastBackupAt = useUiStore((s) => s.setLastBackupAt);
  const setSyncStatus = useUiStore((s) => s.setSyncStatus);
  const setLastSyncAt = useUiStore((s) => s.setLastSyncAt);
  const setSyncError = useUiStore((s) => s.setSyncError);
  const showToast = useUiStore((s) => s.showToast);
  const clearToast = useUiStore((s) => s.clearToast);

  const [ready, setReady] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [startAttempt, setStartAttempt] = useState(0);
  const [saveError, setSaveError] = useState(() => vault.getSaveError());
  const [firstLaunchAt, setFirstLaunchAt] = useState('');
  const [focusSyncSection, setFocusSyncSection] = useState(false);
  const [syncSnapshot, setSyncSnapshot] = useState(() => vault.getSyncSnapshot());
  const [quickCaptureOpen, setQuickCaptureOpen] = useState(false);
  const [quickCaptureInitialText, setQuickCaptureInitialText] = useState('');

  useEffect(() => {
    let cancelled = false;

    const bootstrap = async () => {
      await vault.init();
      const [storedTheme, storedMode, storedSeed, storedShortcut] = await Promise.all([
        kv.get(THEME_KV_KEY),
        kv.get(MODE_KV_KEY),
        kv.get(SEED_COLOR_KV_KEY),
        kv.get(QUICK_CAPTURE_SHORTCUT_KV_KEY),
      ]);

      if (cancelled) return;

      const resolvedTheme = isThemeId(storedTheme) ? storedTheme : useUiStore.getState().themeId;
      const resolvedMode = isMode(storedMode) ? storedMode : useUiStore.getState().mode;
      let resolvedSeed =
        storedSeed !== null && /^#[0-9a-fA-F]{6}$/.test(storedSeed)
          ? storedSeed
          : useUiStore.getState().seedColor;

      if (resolvedTheme === 'material-you' && storedSeed === null) {
        const sysSeed = await bridge.getSystemAccentSeed().catch(() => null);
        if (!cancelled && sysSeed !== null && /^#[0-9a-fA-F]{6}$/.test(sysSeed)) {
          resolvedSeed = sysSeed;
        }
      }

      if (storedShortcut !== null && storedShortcut.length > 0 && bridge.setGlobalShortcut) {
        try {
          await bridge.setGlobalShortcut(storedShortcut);
        } catch {
          // Conflict-checked Rust default remains fallback
        }
      }

      if (cancelled) return;

      setThemeId(resolvedTheme);
      setMode(resolvedMode);
      setSeedColor(resolvedSeed);
      document.documentElement.setAttribute('data-platform', bridge.platform);
      document.documentElement.setAttribute('data-material', bridge.capabilities.windowMaterial);
      applyTheme(document.documentElement, resolvedTheme, resolvedMode, resolvedSeed);

      setLastBackupAt(vault.getLastBackupAt());
      setFirstLaunchAt(vault.getFirstLaunchAt());
      const syncSnap = vault.getSyncSnapshot();
      setSyncSnapshot(syncSnap);
      setSyncStatus(syncSnap.status);
      setLastSyncAt(syncSnap.lastSyncAt);
      setSyncError(syncSnap.error);
      setStartError(null);
      setReady(true);

      const pendingCapture = await bridge.takePendingQuickCapture?.();
      if (!cancelled && pendingCapture !== null && pendingCapture !== undefined) {
        setQuickCaptureInitialText(pendingCapture);
        setQuickCaptureOpen(true);
      }
    };

    const unsubscribeSync = vault.subscribeSyncStatus((snapshot) => {
      if (!cancelled) {
        setSyncSnapshot(snapshot);
        setSyncStatus(snapshot.status);
        setLastSyncAt(snapshot.lastSyncAt);
        setSyncError(snapshot.error);
      }
    });

    const unsubscribeQuickCapture = bridge.registerQuickCapture?.((initialText) => {
      if (!cancelled) {
        setQuickCaptureInitialText(initialText ?? '');
        setQuickCaptureOpen(true);
      }
    });

    const unsubscribeSaveError = vault.subscribeSaveError(setSaveError);

    bootstrap().catch((err: unknown) => {
      if (!cancelled) {
        setStartError(err instanceof Error ? err.message : String(err));
      }
    });

    return () => {
      cancelled = true;
      unsubscribeSync();
      unsubscribeSaveError();
      unsubscribeQuickCapture?.();
    };
  }, [startAttempt, vault, bridge, kv, setThemeId, setMode, setSeedColor, setLastBackupAt, setSyncStatus, setLastSyncAt, setSyncError]);

  useEffect(() => {
    document.documentElement.setAttribute('data-platform', bridge.platform);
    document.documentElement.setAttribute('data-material', bridge.capabilities.windowMaterial);
    applyTheme(document.documentElement, themeId, mode, seedColor);
    void bridge.setWindowMaterial(bridge.capabilities.windowMaterial);
  }, [bridge, themeId, mode, seedColor]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (settingsOpen || quickCaptureOpen) {
          return;
        }
        setPaletteOpen(!useUiStore.getState().paletteOpen);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [setPaletteOpen, settingsOpen, quickCaptureOpen]);

  useEffect(() => {
    const drain = () => {
      void vault.drainInbox().catch(() => {
        // Leave unacked for next retry
      });
    };
    const flush = () => {
      void vault.flush().catch(() => {
        // Shown by the save-error banner
      });
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flush();
      } else if (document.visibilityState === 'visible') {
        drain();
        void vault.syncNow().catch(() => {
          // SyncEngine records error status
        });
      }
    };
    const onFocus = () => {
      drain();
    };
    const onOnline = () => {
      void vault.syncNow().catch(() => {
        // SyncEngine records error status
      });
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', flush);
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onOnline);
    const unsubscribeInbox = bridge.onInboxUpdated?.(() => {
      drain();
    });
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onOnline);
      unsubscribeInbox?.();
    };
  }, [vault, bridge]);

  useEffect(() => {
    if (toast === null) return;
    const timer = setTimeout(() => {
      clearToast();
    }, 5000);
    return () => {
      clearTimeout(timer);
    };
  }, [toast, clearToast]);

  const handleSelectTheme = useCallback(
    (nextTheme: ThemeId) => {
      setThemeId(nextTheme);
      void kv.set(THEME_KV_KEY, nextTheme);
      if (nextTheme === 'material-you') {
        void bridge.getSystemAccentSeed().then((sysSeed) => {
          if (sysSeed !== null && /^#[0-9a-fA-F]{6}$/.test(sysSeed)) {
            setSeedColor(sysSeed);
          }
        });
      }
    },
    [bridge, setThemeId, setSeedColor, kv],
  );

  const handleSelectMode = useCallback(
    (nextMode: Mode) => {
      setMode(nextMode);
      void kv.set(MODE_KV_KEY, nextMode);
    },
    [setMode, kv],
  );

  const handleSelectSeedColor = useCallback(
    (nextSeed: string) => {
      setSeedColor(nextSeed);
      void kv.set(SEED_COLOR_KV_KEY, nextSeed);
    },
    [setSeedColor, kv],
  );

  const handleExportBackup = useCallback(async () => {
    try {
      const result = await vault.exportBackupZip();
      if (result === null) {
        return;
      }
      setLastBackupAt(result.exportedAt);
      showToast({
        kind: 'info',
        text:
          `Exported ${result.count} ${result.count === 1 ? 'note' : 'notes'} to backup.` +
          (result.unreadable > 0 ? ` ${result.unreadable} could not be read.` : ''),
      });
    } catch {
      showToast({
        kind: 'error',
        text: 'Export failed. Please try again.',
      });
    }
  }, [vault, setLastBackupAt, showToast]);

  const handleImport = useCallback(
    async (directory: boolean) => {
      try {
        const files = await bridge.pickImport(directory ? { directory: true } : undefined);
        if (files === null) {
          return;
        }
        if (files.length === 0) {
          showToast({
            kind: 'error',
            text: 'No .md or .zip files found to import.',
          });
          return;
        }

        const { imported, skipped } = await vault.importFiles(files);
        if (imported > 0) {
          showToast({
            kind: 'info',
            text: `Imported ${imported} ${imported === 1 ? 'note' : 'notes'}${skipped > 0 ? ` (${skipped} skipped)` : ''}`,
          });
        } else {
          showToast({
            kind: 'error',
            text: 'Import failed: no valid notes found.',
          });
        }
      } catch {
        showToast({
          kind: 'error',
          text: 'Import failed: invalid or unreadable file.',
        });
      }
    },
    [bridge, vault, showToast],
  );

  const handleClearDemoNotes = useCallback(async () => {
    const cleared = await vault.clearDemoNotes();
    showToast({
      kind: 'info',
      text:
        cleared > 0
          ? `Cleared ${cleared} demo ${cleared === 1 ? 'note' : 'notes'}.`
          : 'No demo notes to clear.',
    });
  }, [vault, showToast]);

  const handleCreateNote = useCallback(
    (kind: 'card' | 'note') => {
      void vault.createNote(kind).then((id) => {
        openNoteView(id);
      });
    },
    [vault, openNoteView],
  );

  const handleSelectTag = useCallback(
    (tag: string) => {
      setSelectedTag(tag);
      setView('board');
    },
    [setSelectedTag, setView],
  );

  const handleSyncBadgeClick = useCallback(() => {
    if (syncStatus === 'idle' || syncStatus === 'synced' || syncStatus === 'offline') {
      void vault.syncNow().catch(() => {
        // SyncEngine records error status
      });
      return;
    }
    if (syncStatus === 'disabled' || syncStatus === 'locked' || syncStatus === 'error') {
      setFocusSyncSection(true);
      setSettingsOpen(true);
    }
  }, [syncStatus, vault, setSettingsOpen]);

  return (
    <div className="app-shell">
      <header className="app-chrome">
        <nav className="app-chrome-nav" aria-label="Primary navigation">
          <button
            type="button"
            className={view === 'today' ? 'btn-primary' : 'btn'}
            aria-current={view === 'today' ? 'page' : undefined}
            onClick={() => setView('today')}
          >
            <Icon name="today" size={16} />
            <span>Today</span>
          </button>
          <button
            type="button"
            className={view === 'board' ? 'btn-primary' : 'btn'}
            aria-current={view === 'board' ? 'page' : undefined}
            onClick={() => setView('board')}
          >
            <Icon name="board" size={16} />
            <span>Board</span>
          </button>
          {activeNoteId !== null && (
            <button
              type="button"
              className={view === 'canvas' ? 'btn-primary' : 'btn'}
              aria-current={view === 'canvas' ? 'page' : undefined}
              onClick={() => setView('canvas')}
            >
              <Icon name="canvas" size={16} />
              <span>Canvas</span>
            </button>
          )}
        </nav>

        <div className="app-chrome-actions">
          <SyncStatusBadge
            status={syncStatus}
            lastSyncAt={lastSyncAt}
            error={syncError}
            onClick={handleSyncBadgeClick}
          />
          <button
            type="button"
            className="btn"
            aria-keyshortcuts="Meta+K Control+K"
            onClick={() => setPaletteOpen(true)}
          >
            <Icon name="search" size={16} />
            <span>Search</span>
            <span className="badge" aria-hidden="true">⌘K</span>
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => setSettingsOpen(true)}
          >
            <Icon name="settings" size={16} />
            <span>Settings</span>
          </button>
        </div>
      </header>

      {ready && (
        <BackupBanner
          firstLaunchAt={firstLaunchAt}
          onExportBackup={() => void handleExportBackup()}
        />
      )}

      {saveError !== null && (
        <aside className="card banner" role="alert">
          <div>
            <strong>Some changes are not saved</strong>
            <p className="view-subtitle">
              Keep Pebble open. Free up storage and try again, or export a backup now. ({saveError})
            </p>
          </div>
          <div className="view-toolbar">
            <button
              type="button"
              className="btn-primary"
              onClick={() => void vault.flush().catch(() => undefined)}
            >
              Try again
            </button>
            <button type="button" className="btn" onClick={() => void handleExportBackup()}>
              Export Backup
            </button>
          </div>
        </aside>
      )}

      <main className="main-content">
        {startError !== null && !ready ? (
          <div className="editor-surface" role="alert">
            <div className="editor-body">
              <h2>Pebble could not open your notes</h2>
              <p>Nothing has been deleted. ({startError})</p>
              <div className="view-toolbar">
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => {
                    setStartError(null);
                    setStartAttempt((n) => n + 1);
                  }}
                >
                  Try again
                </button>
                <button type="button" className="btn" onClick={() => void handleExportBackup()}>
                  Export readable notes
                </button>
              </div>
            </div>
          </div>
        ) : !ready ? (
          <div className="editor-surface">
            <div className="editor-body">Loading vault...</div>
          </div>
        ) : view === 'today' ? (
          <TodayView onOpenNote={openNoteView} onSelectTag={handleSelectTag} />
        ) : view === 'canvas' && activeNoteId !== null ? (
          <CanvasView
            noteId={activeNoteId}
            onBackToBoard={() => setView('board')}
            onOpenNote={openNoteView}
            onSelectTag={handleSelectTag}
          />
        ) : (
          <BoardView onOpenNote={openNoteView} />
        )}
      </main>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onJumpToToday={() => setView('today')}
        onOpenNote={openNoteView}
        onCreateNote={handleCreateNote}
        onFilterTag={handleSelectTag}
        onSelectTheme={handleSelectTheme}
        onToggleMode={handleSelectMode}
        onExportBackup={() => void handleExportBackup()}
        onImportFiles={() => void handleImport(false)}
        onImportFolder={() => void handleImport(true)}
        onClearDemoNotes={() => void handleClearDemoNotes()}
      />

      <SettingsModal
        open={settingsOpen}
        focusSyncSection={focusSyncSection}
        bridge={bridge}
        kv={kv}
        onClose={() => {
          setFocusSyncSection(false);
          setSettingsOpen(false);
        }}
        onSelectTheme={handleSelectTheme}
        onSelectMode={handleSelectMode}
        onSelectSeedColor={handleSelectSeedColor}
        onExportBackup={() => void handleExportBackup()}
        onImportFiles={() => void handleImport(false)}
        onImportFolder={() => void handleImport(true)}
        onClearDemoNotes={() => void handleClearDemoNotes()}
        syncConfig={syncSnapshot.syncConfig}
        e2eeEnabled={syncSnapshot.e2eeEnabled}
        e2eeUnlocked={syncSnapshot.e2eeUnlocked}
        onSyncNow={() => vault.syncNow()}
        onBootstrapEdge={(url, secret, deviceName) => vault.bootstrapEdge(url, secret, deviceName)}
        onPairEdge={(url, code, deviceName) => vault.pairEdge(url, code, deviceName)}
        onCreateEdgePairingCode={() => vault.createEdgePairingCode()}
        onListEdgeDevices={() => vault.listEdgeDevices()}
        onRevokeEdgeDevice={(deviceId) => vault.revokeEdgeDevice(deviceId)}
        onSendSupabaseOtp={(url, anonKey, email) => vault.sendSupabaseOtp(url, anonKey, email)}
        onVerifySupabaseOtp={(url, anonKey, email, token) =>
          vault.verifySupabaseOtp(url, anonKey, email, token)
        }
        onEnableE2ee={(passphrase) => vault.enableE2ee(passphrase)}
        onUnlockE2ee={(passphrase) => vault.unlockE2ee(passphrase)}
        onUnlockE2eeWithRecoveryFile={(json) => vault.unlockE2eeWithRecoveryFile(json)}
        onDisconnectSync={() => vault.disconnectSync()}
      />

      <QuickCaptureModal
        open={quickCaptureOpen}
        initialText={quickCaptureInitialText}
        onSubmit={(text) => vault.appendQuickCapture(text)}
        onClose={() => {
          setQuickCaptureOpen(false);
          setQuickCaptureInitialText('');
        }}
      />

      <div role="status" aria-live="polite">
        {toast !== null && (
          <div className={toast.kind === 'error' ? 'card toast toast-error' : 'card toast'}>
            <div className="view-header">
              <span>{toast.text}</span>
              <button
                type="button"
                className="btn btn-sm"
                aria-label="Dismiss notification"
                onClick={clearToast}
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
