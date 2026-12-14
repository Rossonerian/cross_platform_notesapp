import type { DocStore } from '@pebble/core';
import { applyTheme, THEME_IDS, type Mode, type ThemeId } from '@pebble/themes';
import { useCallback, useEffect, useState } from 'react';
import { BackupBanner } from '../components/BackupBanner';
import { CommandPalette } from '../components/CommandPalette';
import { Icon } from '../components/Icon';
import { SettingsModal } from '../components/SettingsModal';
import type { PlatformBridge } from '../platform/bridge';
import { useUiStore } from '../state/uiStore';
import { useVault } from '../vault/context';
import { BoardView } from '../views/BoardView';
import { CanvasView } from '../views/CanvasView';
import { TodayView } from '../views/TodayView';

const THEME_KV_KEY = 'ui:themeId';
const MODE_KV_KEY = 'ui:mode';
const SEED_COLOR_KV_KEY = 'ui:seedColor';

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
  const showToast = useUiStore((s) => s.showToast);
  const clearToast = useUiStore((s) => s.clearToast);

  const [ready, setReady] = useState(false);
  const [firstLaunchAt, setFirstLaunchAt] = useState('');

  useEffect(() => {
    let cancelled = false;

    const bootstrap = async () => {
      await vault.init();
      const [storedTheme, storedMode, storedSeed] = await Promise.all([
        kv.get(THEME_KV_KEY),
        kv.get(MODE_KV_KEY),
        kv.get(SEED_COLOR_KV_KEY),
      ]);

      if (cancelled) return;

      const resolvedTheme = isThemeId(storedTheme) ? storedTheme : useUiStore.getState().themeId;
      const resolvedMode = isMode(storedMode) ? storedMode : useUiStore.getState().mode;
      const resolvedSeed =
        storedSeed !== null && /^#[0-9a-fA-F]{6}$/.test(storedSeed)
          ? storedSeed
          : useUiStore.getState().seedColor;

      setThemeId(resolvedTheme);
      setMode(resolvedMode);
      setSeedColor(resolvedSeed);
      applyTheme(document.documentElement, resolvedTheme, resolvedMode, resolvedSeed);

      setLastBackupAt(vault.getLastBackupAt());
      setFirstLaunchAt(vault.getFirstLaunchAt());
      setReady(true);
    };

    void bootstrap();

    return () => {
      cancelled = true;
    };
  }, [vault, kv, setThemeId, setMode, setSeedColor, setLastBackupAt]);

  useEffect(() => {
    applyTheme(document.documentElement, themeId, mode, seedColor);
  }, [themeId, mode, seedColor]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen(!useUiStore.getState().paletteOpen);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [setPaletteOpen]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        void vault.flush();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [vault]);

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
    },
    [setThemeId, kv],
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
      const { count, exportedAt } = await vault.exportBackupZip();
      setLastBackupAt(exportedAt);
      showToast({
        kind: 'info',
        text: `Exported ${count} ${count === 1 ? 'note' : 'notes'} to backup.`,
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
          <button
            type="button"
            className="btn"
            aria-label="Open command palette"
            onClick={() => setPaletteOpen(true)}
          >
            <Icon name="search" size={16} />
            <span>Search</span>
            <span className="badge">⌘K</span>
          </button>
          <button
            type="button"
            className="btn"
            aria-label="Open settings"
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

      <main className="main-content">
        {!ready ? (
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
        onClose={() => setSettingsOpen(false)}
        onSelectTheme={handleSelectTheme}
        onSelectMode={handleSelectMode}
        onSelectSeedColor={handleSelectSeedColor}
        onExportBackup={() => void handleExportBackup()}
        onImportFiles={() => void handleImport(false)}
        onImportFolder={() => void handleImport(true)}
        onClearDemoNotes={() => void handleClearDemoNotes()}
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
