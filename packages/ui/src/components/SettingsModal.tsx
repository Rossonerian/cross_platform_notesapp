import { validateEdgeUrl, type DocStore, type EdgeDeviceInfo } from '@pebble/core';
import { THEME_IDS, THEMES, type Mode, type ThemeId } from '@pebble/themes';
import { useEffect, useRef, useState } from 'react';
import type { Platform, PlatformBridge } from '../platform/bridge';
import { useUiStore } from '../state/uiStore';
import type { SyncConfig } from '../vault/controller';
import { Icon } from './Icon';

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
      return "Notes are stored locally in this device's SQLite database. Uninstalling the app removes local notes unless you export a .zip backup.";
    case 'macos':
    case 'windows':
    case 'linux':
      return 'Notes are stored locally on this device. Removing app data deletes local notes unless you export a .zip backup.';
    default:
      return "Notes are stored locally in this browser's IndexedDB. Clearing browser site data removes local notes unless you export a .zip backup.";
  }
}

function securityNotice(platform: Platform | undefined): string {
  switch (platform) {
    case 'ios':
      return 'Security notice: On iOS, credentials in secureStore are stored in the iOS Keychain.';
    case 'android':
      return 'Security notice: On Android, credentials in secureStore are stored in the Android Keystore.';
    case 'macos':
    case 'windows':
    case 'linux':
      return 'Security notice: On this desktop platform, credentials in secureStore are stored in the OS keychain.';
    default:
      return 'Security notice: On the web platform, credentials in secureStore are backed by browser IndexedDB rather than a hardware keychain.';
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
  const syncSectionRef = useRef<HTMLElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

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
    if (open) {
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      requestAnimationFrame(() => {
        if (focusSyncSection && syncSectionRef.current) {
          syncSectionRef.current.scrollIntoView?.({ block: 'start' });
        }
        closeBtnRef.current?.focus();
      });
    } else if (previousFocusRef.current) {
      const target = previousFocusRef.current;
      previousFocusRef.current = null;
      target.focus();
    }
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

          <p className="view-subtitle">{localStorageNotice(bridge?.platform)}</p>
        </section>

        {bridge !== undefined &&
          bridge.platform !== 'web' &&
          (bridge.capabilities.globalShortcut || isWayland) && (
            <section className="card" aria-label="Desktop quick capture">
              <div className="view-header">
                <h3 className="board-card-title">Quick Capture Shortcut</h3>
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
                      className="btn-primary"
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
          className="card"
          aria-label="Sync and E2EE"
        >
          <div className="view-header">
            <h3 className="board-card-title">Sync &amp; E2EE</h3>
            <div className="view-toolbar">
              <span className="badge">{syncStatus}</span>
              {lastSyncAt !== null && (
                <span className="badge">{`Last sync: ${lastSyncAt.slice(0, 10)}`}</span>
              )}
              {e2eeEnabled && (
                <span className="badge">{e2eeUnlocked ? 'E2EE unlocked' : 'E2EE locked'}</span>
              )}
            </div>
          </div>

          <div className="view-toolbar" role="group" aria-label="Sync provider">
            <button
              type="button"
              className={providerTab === 'local' ? 'btn-primary' : 'btn'}
              aria-pressed={providerTab === 'local'}
              onClick={() => setProviderTab('local')}
            >
              Local-only
            </button>
            <button
              type="button"
              className={providerTab === 'edge' ? 'btn-primary' : 'btn'}
              aria-pressed={providerTab === 'edge'}
              onClick={() => setProviderTab('edge')}
            >
              Edge API
            </button>
            <button
              type="button"
              className={providerTab === 'supabase' ? 'btn-primary' : 'btn'}
              aria-pressed={providerTab === 'supabase'}
              onClick={() => setProviderTab('supabase')}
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
                    value={edgeUrl}
                    onChange={(e) => setEdgeUrl(e.target.value)}
                  />
                </label>
                <label className="chip">
                  <span>Device name</span>
                  <input
                    type="text"
                    aria-label="Device name"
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
                        value={bootstrapSecret}
                        onChange={(e) => setBootstrapSecret(e.target.value)}
                      />
                    </label>
                    <button
                      type="button"
                      className="btn-primary"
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
                      className="btn-primary"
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
                    value={supaUrl}
                    onChange={(e) => setSupaUrl(e.target.value)}
                  />
                </label>
                <label className="chip">
                  <span>Anon key</span>
                  <input
                    type="password"
                    aria-label="Supabase anon key"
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
                      value={supaOtp}
                      onChange={(e) => setSupaOtp(e.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="btn-primary"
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
                            ? 'Signed in! Unlock E2EE below to decrypt your vault.'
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
                    className="btn-primary"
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
            <h4 className="board-card-title">End-to-End Encryption (E2EE)</h4>
            {!e2eeEnabled ? (
              <div className="view-toolbar">
                <label className="chip">
                  <span>Passphrase</span>
                  <input
                    type="password"
                    aria-label="New E2EE passphrase"
                    value={e2eePassphrase}
                    onChange={(e) => setE2eePassphrase(e.target.value)}
                  />
                </label>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy || e2eePassphrase.length === 0}
                  onClick={() =>
                    void runSyncAction(async () => {
                      const json = await onEnableE2ee(e2eePassphrase);
                      setE2eePassphrase('');
                      setGeneratedRecovery(json);
                      downloadRecoveryJson(json);
                      setSyncMessage('E2EE enabled. Save your recovery file somewhere safe.');
                    })
                  }
                >
                  Enable E2EE
                </button>
              </div>
            ) : !e2eeUnlocked ? (
              <div className="rollover-section">
                <div className="view-toolbar">
                  <label className="chip">
                    <span>Passphrase</span>
                    <input
                      type="password"
                      aria-label="Unlock E2EE passphrase"
                      value={unlockPassphrase}
                      onChange={(e) => setUnlockPassphrase(e.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={busy || unlockPassphrase.length === 0}
                    onClick={() =>
                      void runSyncAction(async () => {
                        await onUnlockE2ee(unlockPassphrase);
                        setUnlockPassphrase('');
                        setSyncMessage('Vault unlocked and synced.');
                      })
                    }
                  >
                    Unlock with passphrase
                  </button>
                </div>

                <div className="view-toolbar">
                  <label className="chip">
                    <span>Recovery JSON</span>
                    <input
                      type="text"
                      aria-label="Recovery file JSON"
                      value={recoveryJson}
                      onChange={(e) => setRecoveryJson(e.target.value)}
                    />
                  </label>
                  <label className="chip">
                    <span>Recovery file</span>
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
                        setSyncMessage('Vault unlocked with recovery file and synced.');
                      })
                    }
                  >
                    Unlock with recovery file
                  </button>
                </div>
              </div>
            ) : (
              <div className="view-toolbar">
                <span className="badge">E2EE active and unlocked</span>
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
            When E2EE is enabled, note bodies are encrypted, but metadata (id, kind, daily_date, timestamps) remains visible
            to the sync server. Store your recovery file offline: anyone with the recovery file has
            passwordless decryption access to your vault.
          </p>
        </section>
      </div>
    </div>
  );
}
