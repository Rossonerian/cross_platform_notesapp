import { THEME_IDS, THEMES, type Mode, type ThemeId } from '@pebble/themes';
import { useEffect, useRef } from 'react';
import { useUiStore } from '../state/uiStore';
import { Icon } from './Icon';

export interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  onSelectTheme: (themeId: ThemeId) => void;
  onSelectMode: (mode: Mode) => void;
  onSelectSeedColor: (seedColor: string) => void;
  onExportBackup: () => void;
  onImportFiles: () => void;
  onImportFolder: () => void;
  onClearDemoNotes: () => void;
}

const MATERIAL_YOU_PRESETS: ReadonlyArray<{ label: string; hex: string }> = [
  { label: 'Violet', hex: '#6750a4' },
  { label: 'Ocean', hex: '#0061a4' },
  { label: 'Forest', hex: '#006e1c' },
  { label: 'Rose', hex: '#984061' },
  { label: 'Amber', hex: '#8f4c00' },
];

export function SettingsModal({
  open,
  onClose,
  onSelectTheme,
  onSelectMode,
  onSelectSeedColor,
  onExportBackup,
  onImportFiles,
  onImportFolder,
  onClearDemoNotes,
}: SettingsModalProps) {
  const themeId = useUiStore((s) => s.themeId);
  const mode = useUiStore((s) => s.mode);
  const seedColor = useUiStore((s) => s.seedColor);
  const lastBackupAt = useUiStore((s) => s.lastBackupAt);

  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (open) {
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      requestAnimationFrame(() => {
        closeBtnRef.current?.focus();
      });
    } else if (previousFocusRef.current) {
      const target = previousFocusRef.current;
      previousFocusRef.current = null;
      target.focus();
    }
  }, [open]);

  if (!open) {
    return null;
  }

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="palette"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          }
        }}
      >
        <div className="view-header">
          <h2 className="view-title">Settings</h2>
          <button
            ref={closeBtnRef}
            type="button"
            className="btn"
            aria-label="Close settings"
            onClick={onClose}
          >
            <Icon name="close" size={16} />
            <span>Close</span>
          </button>
        </div>

        <section className="card" aria-label="Theme settings">
          <div className="view-header">
            <h3 className="board-card-title">Theme</h3>
            <span className="badge">{THEMES[themeId].label}</span>
          </div>

          <div className="view-toolbar" role="group" aria-label="Theme pack">
            {THEME_IDS.map((id) => (
              <button
                key={id}
                type="button"
                className={themeId === id ? 'btn-primary' : 'btn'}
                aria-pressed={themeId === id}
                onClick={() => onSelectTheme(id)}
              >
                {THEMES[id].label}
              </button>
            ))}
          </div>

          <div className="view-toolbar" role="group" aria-label="Color mode">
            <button
              type="button"
              className={mode === 'light' ? 'btn-primary' : 'btn'}
              aria-pressed={mode === 'light'}
              onClick={() => onSelectMode('light')}
            >
              Light
            </button>
            <button
              type="button"
              className={mode === 'dark' ? 'btn-primary' : 'btn'}
              aria-pressed={mode === 'dark'}
              onClick={() => onSelectMode('dark')}
            >
              Dark
            </button>
          </div>

          {themeId === 'material-you' && (
            <div className="view-toolbar" role="group" aria-label="Material You seed color">
              <label className="chip">
                <span>Seed</span>
                <input
                  type="color"
                  aria-label="Material You seed color picker"
                  value={seedColor}
                  onChange={(e) => onSelectSeedColor(e.target.value)}
                />
              </label>
              {MATERIAL_YOU_PRESETS.map((preset) => (
                <button
                  key={preset.hex}
                  type="button"
                  className="btn btn-sm"
                  aria-pressed={seedColor.toLowerCase() === preset.hex.toLowerCase()}
                  onClick={() => onSelectSeedColor(preset.hex)}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="card" aria-label="Vault backup and import">
          <div className="view-header">
            <h3 className="board-card-title">Backup &amp; Import</h3>
            {lastBackupAt !== null && (
              <span className="badge">{`Last backup: ${lastBackupAt.slice(0, 10)}`}</span>
            )}
          </div>

          <div className="view-toolbar">
            <button type="button" className="btn-primary" onClick={onExportBackup}>
              <Icon name="export" size={16} />
              <span>Export Backup (.zip)</span>
            </button>
            <button type="button" className="btn" onClick={onImportFiles}>
              <Icon name="import" size={16} />
              <span>Import .md / .zip</span>
            </button>
            <button type="button" className="btn" onClick={onImportFolder}>
              <Icon name="import" size={16} />
              <span>Import Folder</span>
            </button>
            <button type="button" className="btn btn-danger" onClick={onClearDemoNotes}>
              <Icon name="trash" size={16} />
              <span>Clear Demo Notes</span>
            </button>
          </div>

          <p className="view-subtitle">
            Notes are stored locally in this browser&apos;s IndexedDB. Clearing browser site data
            removes local notes unless you export a .zip backup.
          </p>
        </section>
      </div>
    </div>
  );
}
