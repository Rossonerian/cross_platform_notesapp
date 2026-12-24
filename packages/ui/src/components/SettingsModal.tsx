import { validateEdgeUrl, type DocStore, type EdgeDeviceInfo } from '@pebble/core';
import { THEME_IDS, THEMES, type Mode, type ThemeId } from '@pebble/themes';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { Platform, PlatformBridge } from '../platform/bridge';
import { useUiStore } from '../state/uiStore';
import type { SyncConfig } from '../vault/controller';
import { Icon } from './Icon';
import { useFocusTrap } from './useFocusTrap';

const SECTION_STYLE: CSSProperties = {
  paddingTop: 'calc(var(--space-unit) * 3)',
  borderTop: '1px solid var(--border-subtle)',
  display: 'flex',
  flexDirection: 'column',
  gap: 'calc(var(--space-unit) * 2.5)',
};

const SECTION_HEADING_STYLE: CSSProperties = {
  margin: 0,
  fontFamily: 'var(--font-display)',
  fontSize: '1.125rem',
  fontWeight: 700,
  lineHeight: 1.3,
  color: 'var(--text-primary)',
};

const FIELD_STYLE: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: '4px',
  width: '100%',
  maxWidth: '320px',
};

const FIELD_LABEL_STYLE: CSSProperties = {
  fontSize: '0.8125rem',
  color: 'var(--text-secondary)',
};

const INPUT_STYLE: CSSProperties = {
  backgroundColor: 'var(--surface-card)',
  color: 'var(--text-primary)',
  border: '1px solid var(--border-strong)',
  padding: 'calc(var(--space-unit) * 1.5) calc(var(--space-unit) * 2)',
  fontFamily: 'var(--font-ui)',
  fontSize: '0.875rem',
  width: '100%',
  minWidth: 0,
  maxWidth: '320px',
};

export interface SettingsModalProps {
  open: boolean;
  focusSyncSection?: boolean;
  bridge?: PlatformBridge;
  kv?: DocStore['kv'];
  onClose: () => void;
  onSelectTheme: (themeId: ThemeId) => void;
  onSelectMode: (mode: Mode) => void;
  onSelectSeedColor: (seedColor: string) => void;
  onExportBackup: () => void;
  onImportFiles: () => void;
  onImportFolder: () => void;
  onClearDemoNotes: () => void;
  syncConfig: SyncConfig | null;
  e2eeEnabled: boolean;
  e2eeUnlocked: boolean;
  onSyncNow: () => Promise<void>;
  onBootstrapEdge: (url: string, secret: string, deviceName: string) => Promise<void>;
  onPairEdge: (url: string, code: string, deviceName: string) => Promise<{ e2eeEnabled: boolean }>;
  onCreateEdgePairingCode: () => Promise<{ code: string; vaultId: string; expiresAt: string }>;
  onListEdgeDevices: () => Promise<EdgeDeviceInfo[]>;
  onRevokeEdgeDevice: (deviceId: string) => Promise<void>;
  onSendSupabaseOtp: (url: string, anonKey: string, email: string) => Promise<void>;
  onVerifySupabaseOtp: (
    url: string,
    anonKey: string,
    email: string,
    token: string,
  ) => Promise<{ e2eeEnabled: boolean }>;
  onEnableE2ee: (passphrase: string) => Promise<string>;
  onUnlockE2ee: (passphrase: string) => Promise<void>;
  onUnlockE2eeWithRecoveryFile: (json: string) => Promise<void>;
  onDisconnectSync: () => Promise<void>;
}

type SyncProviderTab = 'local' | 'edge' | 'supabase';

const MATERIAL_YOU_PRESETS: ReadonlyArray<{ label: string; hex: string }> = [
  { label: 'Violet', hex: '#6750a4' },
  { label: 'Ocean', hex: '#0061a4' },
  { label: 'Forest', hex: '#006e1c' },
  { label: 'Rose', hex: '#984061' },
  { label: 'Amber', hex: '#8f4c00' },
];

function defaultDeviceName(platform: Platform | undefined): string {
  switch (platform) {
    case 'ios':
      return 'iOS Device';
    case 'android':
      return 'Android Device';
    case 'macos':
      return 'Mac';
    case 'windows':
      return 'Windows PC';
    case 'linux':
      return 'Linux Desktop';
    default:
      return 'Web Browser';
  }
}

function localStorageNotice(platform: Platform | undefined): string {
  switch (platform) {
    case 'ios':
    case 'android':
      return 'Uninstalling the app deletes them unless you have a backup.';
    case 'macos':
    case 'windows':
    case 'linux':
      return 'Removing app data deletes them unless you have a backup.';
    default:
      return 'Clearing browser data deletes them unless you have a backup.';
  }
}

function securityNotice(platform: Platform | undefined): string {
  switch (platform) {
    case 'ios':
      return 'Your sync credentials are stored in the iOS Keychain.';
    case 'android':
      return 'Your sync credentials are stored in the Android Keystore.';
    case 'macos':
    case 'windows':
    case 'linux':
      return 'Your sync credentials are stored in your system keychain.';
    default:
      return 'Your sync credentials are stored in this browser rather than a hardware keychain.';
  }
}

export function SettingsModal({
  open,
  focusSyncSection = false,
  bridge,
  kv,
  onClose,
  onSelectTheme,
  onSelectMode,
  onSelectSeedColor,
  onExportBackup,
  onImportFiles,
  onImportFolder,
  onClearDemoNotes,
  syncConfig,
  e2eeEnabled,
  e2eeUnlocked,
  onSyncNow,
  onBootstrapEdge,
  onPairEdge,
  onCreateEdgePairingCode,
  onListEdgeDevices,
  onRevokeEdgeDevice,
  onSendSupabaseOtp,
  onVerifySupabaseOtp,
  onEnableE2ee,
  onUnlockE2ee,
  onUnlockE2eeWithRecoveryFile,
  onDisconnectSync,
}: SettingsModalProps) {
  const themeId = useUiStore((s) => s.themeId);
  const mode = useUiStore((s) => s.mode);
  const seedColor = useUiStore((s) => s.seedColor);
  const lastBackupAt = useUiStore((s) => s.lastBackupAt);
  const syncStatus = useUiStore((s) => s.syncStatus);
  const lastSyncAt = useUiStore((s) => s.lastSyncAt);
  const syncError = useUiStore((s) => s.syncError);

  const [providerTab, setProviderTab] = useState<SyncProviderTab>(
    syncConfig?.provider ?? 'local',
  );
  const [edgeUrl, setEdgeUrl] = useState(
    syncConfig?.provider === 'edge' ? syncConfig.url : '',
  );
  const [bootstrapSecret, setBootstrapSecret] = useState('');
  const [deviceName, setDeviceName] = useState(() => defaultDeviceName(bridge?.platform));
  const [pairCodeInput, setPairCodeInput] = useState('');
  const [generatedCode, setGeneratedCode] = useState<string | null>(null);
  const [devices, setDevices] = useState<EdgeDeviceInfo[]>([]);

  const [supaUrl, setSupaUrl] = useState(
    syncConfig?.provider === 'supabase' ? syncConfig.url : '',
  );
  const [supaAnonKey, setSupaAnonKey] = useState(
    syncConfig?.provider === 'supabase' ? syncConfig.anonKey : '',
  );
  const [supaEmail, setSupaEmail] = useState('');
  const [supaOtp, setSupaOtp] = useState('');

  const [e2eePassphrase, setE2eePassphrase] = useState('');
  const [unlockPassphrase, setUnlockPassphrase] = useState('');
  const [recoveryJson, setRecoveryJson] = useState('');
  const [generatedRecovery, setGeneratedRecovery] = useState<string | null>(null);

  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [syncLocalError, setSyncLocalError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [shortcutInput, setShortcutInput] = useState('');
  const [shortcutDefault, setShortcutDefault] = useState('');
  const [isWayland, setIsWayland] = useState(false);
  const [shortcutError, setShortcutError] = useState<string | null>(null);
  const [shortcutMessage, setShortcutMessage] = useState<string | null>(null);

  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const syncSectionRef = useRef<HTMLElement | null>(null);

  useFocusTrap({
    open,
    containerRef,
    onEscape: onClose,
    initialFocusRef: closeBtnRef,
  });

  useEffect(() => {
    if (open) {
      setSyncLocalError(null);
      setSyncMessage(null);
    }
  }, [open]);

  const selectProviderTab = (tab: SyncProviderTab): void => {
    setSyncLocalError(null);
    setSyncMessage(null);
    setProviderTab(tab);
  };

  useEffect(() => {
    if (syncConfig) {
      setProviderTab(syncConfig.provider);
      if (syncConfig.provider === 'edge') {
        setEdgeUrl(syncConfig.url);
      } else {
        setSupaUrl(syncConfig.url);
        setSupaAnonKey(syncConfig.anonKey);
      }
    }
  }, [syncConfig]);

  useEffect(() => {
    if (open && focusSyncSection) {
      const rafId = requestAnimationFrame(() => {
        syncSectionRef.current?.scrollIntoView?.({ block: 'start' });
      });
      return () => cancelAnimationFrame(rafId);
    }
    return undefined;
  }, [open, focusSyncSection]);

  useEffect(() => {
    if (!open || !bridge?.getGlobalShortcut) return;
    let cancelled = false;
    void bridge
      .getGlobalShortcut()
      .then((info) => {
        if (cancelled) return;
        setShortcutInput(info.current);
        setShortcutDefault(info.defaultShortcut);
        setIsWayland(info.wayland);
        setShortcutError(null);
        setShortcutMessage(null);
      })
      .catch(() => {
        // Ignore if unsupported
      });
    return () => {
      cancelled = true;
    };
  }, [open, bridge]);

  const runSyncAction = async (fn: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setSyncLocalError(null);
    setSyncMessage(null);
    try {
      await fn();
    } catch (err) {
      setSyncLocalError(err instanceof Error ? err.message : 'Sync operation failed');
    } finally {
      setBusy(false);
    }
  };

  const downloadRecoveryJson = (json: string): void => {
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'pebble-recovery-key.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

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
        ref={containerRef}
        className="palette"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        tabIndex={-1}
        style={{
          width: 'min(680px, 100%)',
          maxHeight: '100%',
          overflowY: 'auto',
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
            Close
          </button>
        </div>

        <section aria-label="Theme settings" style={SECTION_STYLE}>
          <div className="view-header">
            <h3 style={SECTION_HEADING_STYLE}>Appearance</h3>
            <span className="badge">{THEMES[themeId].label}</span>
          </div>

          <div className="view-toolbar" role="group" aria-label="Theme pack">
            {THEME_IDS.map((id) => (
              <button
                key={id}
                type="button"
                className="settings-choice-btn"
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
              className="settings-choice-btn"
              aria-pressed={mode === 'light'}
              onClick={() => onSelectMode('light')}
            >
              Light
            </button>
            <button
              type="button"
              className="settings-choice-btn"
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
                  className="settings-choice-btn"
                  aria-pressed={seedColor.toLowerCase() === preset.hex.toLowerCase()}
                  onClick={() => onSelectSeedColor(preset.hex)}
                >
                  <span
                    aria-hidden="true"
                    style={{
                      display: 'inline-block',
                      width: '12px',
                      height: '12px',
                      borderRadius: '50%',
                      backgroundColor: preset.hex,
                      border: '1px solid var(--border-strong)',
                      flexShrink: 0,
                    }}
                  />
                  <span>{preset.label}</span>
                </button>
              ))}
            </div>
          )}
        </section>

        <section aria-label="Vault backup and import" style={SECTION_STYLE}>
          <div className="view-header">
            <h3 style={SECTION_HEADING_STYLE}>Backup</h3>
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
            Your notes stay on this device. {localStorageNotice(bridge?.platform)}
          </p>
        </section>

        {bridge !== undefined &&
          bridge.platform !== 'web' &&
          (bridge.capabilities.globalShortcut || isWayland) && (
            <section aria-label="Desktop quick capture" style={SECTION_STYLE}>
              <div className="view-header">
                <h3 style={SECTION_HEADING_STYLE}>Quick capture</h3>
                {shortcutDefault.length > 0 && (
                  <span className="badge">{`Default: ${shortcutDefault}`}</span>
                )}
              </div>

              {isWayland ? (
                <p className="view-subtitle">
                  Global shortcuts are not available under Wayland. Bind{' '}
                  <code>pebble --capture</code> or open <code>notesapp://capture</code> in your
                  compositor settings.
                </p>
              ) : (
                <>
                  <div className="view-toolbar">
                    <input
                      type="text"
                      className="palette-input"
                      aria-label="Quick capture global shortcut"
                      placeholder={shortcutDefault || 'Command+Option+N'}
                      value={shortcutInput}
                      onChange={(e) => setShortcutInput(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn"
                      disabled={shortcutInput.trim().length === 0}
                      onClick={() => {
                        const accel = shortcutInput.trim();
                        setShortcutError(null);
                        setShortcutMessage(null);
                        void (async () => {
                          try {
                            await bridge.setGlobalShortcut?.(accel);
                            await kv?.set('ui:quickCaptureShortcut', accel);
                            setShortcutMessage(`Quick capture shortcut set to ${accel}.`);
                          } catch (err) {
                            setShortcutError(
                              err instanceof Error ? err.message : 'Failed to register shortcut',
                            );
                          }
                        })();
                      }}
                    >
                      Save Shortcut
                    </button>
                    {shortcutDefault.length > 0 && (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          setShortcutError(null);
                          setShortcutMessage(null);
                          void (async () => {
                            try {
                              await bridge.setGlobalShortcut?.(shortcutDefault);
                              await kv?.set('ui:quickCaptureShortcut', shortcutDefault);
                              setShortcutInput(shortcutDefault);
                              setShortcutMessage(`Reset shortcut to ${shortcutDefault}.`);
                            } catch (err) {
                              setShortcutError(
                                err instanceof Error ? err.message : 'Failed to reset shortcut',
                              );
                            }
                          })();
                        }}
                      >
                        Reset Default
                      </button>
                    )}
                  </div>
                  {shortcutError !== null && (
                    <p className="view-subtitle" role="alert">
                      {shortcutError}
                    </p>
                  )}
                  {shortcutMessage !== null && (
                    <p className="view-subtitle" role="status">
                      {shortcutMessage}
                    </p>
                  )}
                </>
              )}
            </section>
          )}

        <section
          ref={syncSectionRef}
          aria-label="Sync"
          style={SECTION_STYLE}
        >
          <div className="view-header">
            <h3 style={SECTION_HEADING_STYLE}>Sync</h3>
            <div className="view-toolbar">
              <span className="badge">{syncStatus === 'disabled' ? 'Off' : syncStatus}</span>
              {lastSyncAt !== null && (
                <span className="badge">{`Last sync: ${lastSyncAt.slice(0, 10)}`}</span>
              )}
              {e2eeEnabled && (
                <span className="badge">{e2eeUnlocked ? 'Encryption unlocked' : 'Encryption locked'}</span>
              )}
            </div>
          </div>

          <div className="view-toolbar" role="group" aria-label="Sync provider">
            <button
              type="button"
              className="settings-choice-btn"
              aria-pressed={providerTab === 'local'}
              onClick={() => selectProviderTab('local')}
            >
              Local-only
            </button>
            <button
              type="button"
              className="settings-choice-btn"
              aria-pressed={providerTab === 'edge'}
              onClick={() => selectProviderTab('edge')}
            >
              Edge API
            </button>
            <button
              type="button"
              className="settings-choice-btn"
              aria-pressed={providerTab === 'supabase'}
              onClick={() => selectProviderTab('supabase')}
            >
              Supabase
            </button>
          </div>

          {providerTab === 'local' && (
            <p className="view-subtitle">
              Sync is disabled. All notes remain local to this device unless you connect Edge API or
              Supabase.
            </p>
          )}

          {providerTab === 'edge' && (
            <div className="rollover-section">
              <div className="view-toolbar">
                <label className="chip">
                  <span>Edge URL</span>
                  <input
                    type="url"
                    aria-label="Edge server URL"
                    placeholder="https://sync.example.com"
                    style={INPUT_STYLE}
                    value={edgeUrl}
                    onChange={(e) => setEdgeUrl(e.target.value)}
                  />
                </label>
                <label className="chip">
                  <span>Device name</span>
                  <input
                    type="text"
                    aria-label="Device name"
                    style={INPUT_STYLE}
                    value={deviceName}
                    onChange={(e) => setDeviceName(e.target.value)}
                  />
                </label>
              </div>

              {syncConfig?.provider !== 'edge' ? (
                <>
                  <div className="view-toolbar">
                    <label className="chip">
                      <span>Bootstrap secret</span>
                      <input
                        type="password"
                        aria-label="Bootstrap secret"
                        style={INPUT_STYLE}
                        value={bootstrapSecret}
                        onChange={(e) => setBootstrapSecret(e.target.value)}
                      />
                    </label>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() =>
                        void runSyncAction(async () => {
                          const validated = validateEdgeUrl(edgeUrl);
                          await onBootstrapEdge(validated, bootstrapSecret, deviceName);
                          setBootstrapSecret('');
                          setSyncMessage('Edge vault bootstrapped and synced.');
                        })
                      }
                    >
                      First-device setup
                    </button>
                  </div>

                  <div className="view-toolbar">
                    <label className="chip">
                      <span>Pairing code</span>
                      <input
                        type="text"
                        aria-label="Pairing code"
                        style={INPUT_STYLE}
                        value={pairCodeInput}
                        onChange={(e) => setPairCodeInput(e.target.value)}
                      />
                    </label>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() =>
                        void runSyncAction(async () => {
                          const validated = validateEdgeUrl(edgeUrl);
                          const res = await onPairEdge(validated, pairCodeInput, deviceName);
                          setPairCodeInput('');
                          setSyncMessage(
                            res.e2eeEnabled
                              ? 'Paired! Unlock E2EE below to decrypt your vault.'
                              : 'Paired and synced.',
                          );
                        })
                      }
                    >
                      Pair with code
                    </button>
                  </div>
                </>
              ) : (
                <div className="rollover-section">
                  <div className="view-toolbar">
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() =>
                        void runSyncAction(async () => {
                          await onSyncNow();
                          setSyncMessage('Sync completed.');
                        })
                      }
                    >
                      Sync Now
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() =>
                        void runSyncAction(async () => {
                          const res = await onCreateEdgePairingCode();
                          setGeneratedCode(res.code);
                          setSyncMessage(`Pairing code created (expires ${res.expiresAt}).`);
                        })
                      }
                    >
                      Generate pairing code
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() =>
                        void runSyncAction(async () => {
                          const list = await onListEdgeDevices();
                          setDevices(list);
                        })
                      }
                    >
                      Refresh devices
                    </button>
                  </div>

                  {generatedCode !== null && (
                    <p className="view-subtitle">
                      Pairing code: <strong>{generatedCode}</strong>
                    </p>
                  )}

                  {devices.length > 0 && (
                    <ul className="rollover-list" aria-label="Paired devices">
                      {devices.map((dev) => (
                        <li key={dev.id} className="rollover-item">
                          <span>
                            {dev.name} ({dev.id.slice(0, 8)})
                            {dev.revokedAt ? ' [revoked]' : ''}
                          </span>
                          {!dev.revokedAt && (
                            <button
                              type="button"
                              className="btn btn-sm btn-danger"
                              disabled={busy}
                              onClick={() =>
                                void runSyncAction(async () => {
                                  await onRevokeEdgeDevice(dev.id);
                                  setDevices(await onListEdgeDevices());
                                })
                              }
                            >
                              Revoke
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}

          {providerTab === 'supabase' && (
            <div className="rollover-section">
              <div className="view-toolbar">
                <label className="chip">
                  <span>Supabase URL</span>
                  <input
                    type="url"
                    aria-label="Supabase URL"
                    placeholder="https://project.supabase.co"
                    style={INPUT_STYLE}
                    value={supaUrl}
                    onChange={(e) => setSupaUrl(e.target.value)}
                  />
                </label>
                <label className="chip">
                  <span>Anon key</span>
                  <input
                    type="password"
                    aria-label="Supabase anon key"
                    style={INPUT_STYLE}
                    value={supaAnonKey}
                    onChange={(e) => setSupaAnonKey(e.target.value)}
                  />
                </label>
              </div>

              {syncConfig?.provider !== 'supabase' ? (
                <div className="view-toolbar">
                  <label className="chip">
                    <span>Email</span>
                    <input
                      type="email"
                      aria-label="Supabase email"
                      style={INPUT_STYLE}
                      value={supaEmail}
                      onChange={(e) => setSupaEmail(e.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() =>
                      void runSyncAction(async () => {
                        const validated = validateEdgeUrl(supaUrl);
                        await onSendSupabaseOtp(validated, supaAnonKey, supaEmail);
                        setSyncMessage('OTP code sent to your email.');
                      })
                    }
                  >
                    Send OTP
                  </button>
                  <label className="chip">
                    <span>OTP code</span>
                    <input
                      type="text"
                      aria-label="Supabase OTP code"
                      style={INPUT_STYLE}
                      value={supaOtp}
                      onChange={(e) => setSupaOtp(e.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() =>
                      void runSyncAction(async () => {
                        const validated = validateEdgeUrl(supaUrl);
                        const res = await onVerifySupabaseOtp(
                          validated,
                          supaAnonKey,
                          supaEmail,
                          supaOtp,
                        );
                        setSupaOtp('');
                        setSyncMessage(
                          res.e2eeEnabled
                            ? 'Signed in! Unlock encryption below to decrypt your notes.'
                            : 'Signed in and synced.',
                        );
                      })
                    }
                  >
                    Verify OTP
                  </button>
                </div>
              ) : (
                <div className="view-toolbar">
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() =>
                      void runSyncAction(async () => {
                        await onSyncNow();
                        setSyncMessage('Sync completed.');
                      })
                    }
                  >
                    Sync Now
                  </button>
                </div>
              )}
            </div>
          )}

          {syncConfig !== null && (
            <div className="view-toolbar">
              <button
                type="button"
                className="btn btn-danger"
                disabled={busy}
                onClick={() =>
                  void runSyncAction(async () => {
                    await onDisconnectSync();
                    setDevices([]);
                    setGeneratedCode(null);
                    setProviderTab('local');
                    setSyncMessage('Disconnected and cleared local sync credentials.');
                  })
                }
              >
                Disconnect / Sign Out
              </button>
            </div>
          )}

          <div className="rollover-section">
            <h4 className="board-card-title">Encryption</h4>
            {!e2eeEnabled ? (
              <div className="rollover-section">
                <label style={FIELD_STYLE}>
                  <span style={FIELD_LABEL_STYLE}>Passphrase</span>
                  <input
                    type="password"
                    aria-label="New E2EE passphrase"
                    style={INPUT_STYLE}
                    value={e2eePassphrase}
                    onChange={(e) => setE2eePassphrase(e.target.value)}
                  />
                </label>
                <div>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy || e2eePassphrase.length === 0}
                    onClick={() =>
                      void runSyncAction(async () => {
                        const json = await onEnableE2ee(e2eePassphrase);
                        setE2eePassphrase('');
                        setGeneratedRecovery(json);
                        downloadRecoveryJson(json);
                        setSyncMessage('Encryption turned on. Save your recovery file somewhere safe.');
                      })
                    }
                  >
                    Turn on encryption
                  </button>
                </div>
              </div>
            ) : !e2eeUnlocked ? (
              <div className="rollover-section">
                <div className="rollover-section">
                  <label style={FIELD_STYLE}>
                    <span style={FIELD_LABEL_STYLE}>Passphrase</span>
                    <input
                      type="password"
                      aria-label="Unlock E2EE passphrase"
                      style={INPUT_STYLE}
                      value={unlockPassphrase}
                      onChange={(e) => setUnlockPassphrase(e.target.value)}
                    />
                  </label>
                  <div>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy || unlockPassphrase.length === 0}
                      onClick={() =>
                        void runSyncAction(async () => {
                          await onUnlockE2ee(unlockPassphrase);
                          setUnlockPassphrase('');
                          setSyncMessage('Notes unlocked and synced.');
                        })
                      }
                    >
                      Unlock with passphrase
                    </button>
                  </div>
                </div>

                <div className="rollover-section">
                  <label style={FIELD_STYLE}>
                    <span style={FIELD_LABEL_STYLE}>Recovery JSON</span>
                    <input
                      type="text"
                      aria-label="Recovery file JSON"
                      style={INPUT_STYLE}
                      value={recoveryJson}
                      onChange={(e) => setRecoveryJson(e.target.value)}
                    />
                  </label>
                  <div className="view-toolbar">
                    <label style={FIELD_STYLE}>
                      <span style={FIELD_LABEL_STYLE}>Recovery file</span>
                      <input
                        type="file"
                        accept="application/json,.json"
                        aria-label="Upload recovery file"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          void file.text().then((text) => setRecoveryJson(text));
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy || recoveryJson.trim().length === 0}
                      onClick={() =>
                        void runSyncAction(async () => {
                          await onUnlockE2eeWithRecoveryFile(recoveryJson);
                          setRecoveryJson('');
                          setSyncMessage('Notes unlocked with recovery file and synced.');
                        })
                      }
                    >
                      Unlock with recovery file
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="view-toolbar">
                <span className="badge">Encryption active and unlocked</span>
                {generatedRecovery !== null && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => downloadRecoveryJson(generatedRecovery)}
                  >
                    Download recovery file again
                  </button>
                )}
              </div>
            )}
          </div>

          {(syncLocalError !== null || syncError !== null) && (
            <p className="view-subtitle" role="alert">
              {syncLocalError ?? syncError}
            </p>
          )}
          {syncMessage !== null && (
            <p className="view-subtitle" role="status">
              {syncMessage}
            </p>
          )}

          <p className="view-subtitle">
            {securityNotice(bridge?.platform)}{' '}
            When encryption is on, your note text is encrypted before leaving this device, while
            note IDs, types, dates, and update times stay visible to the sync server. Keep your
            recovery file offline: anyone who has it can decrypt your notes without the passphrase.
          </p>
        </section>

        <section aria-label="About" style={SECTION_STYLE}>
          <h3 style={SECTION_HEADING_STYLE}>About</h3>
          <p className="view-subtitle">
            Pebble is a private, local-first notebook. Notes are stored as plain Markdown with YAML
            frontmatter.
          </p>
        </section>
      </div>
    </div>
  );
}
