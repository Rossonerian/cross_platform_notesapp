# Platform Matrix

`✅` means implemented in code. `⚠️` means implemented with a fallback or platform caveat. `❌` means not supported on that platform. See the **Evidence** table below for what has actually been built or run.

## Feature Support

| Feature | Web | macOS | Windows | Linux | Android | iOS |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| Local storage engine | ✅ (IndexedDB) | ✅ (IndexedDB) | ✅ (IndexedDB) | ✅ (IndexedDB) | ✅ (SQLite) | ✅ (SQLite) |
| Offline editing | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Today + rollover | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Themes (4 × light/dark) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Window material | ❌ | ✅ (`HudWindow`) | ✅ (Mica / Acrylic) | ❌ | ❌ | ❌ |
| System accent | ❌ | ✅ | ✅ | ❌ | ✅ | ❌ |
| Global shortcut | ❌ | ✅ (`Command+Option+N`) | ✅ (`Control+Alt+N`) | ⚠️ (X11 only; no Wayland) | ❌ | ❌ |
| Tray | ❌ | ✅ | ✅ | ✅ | ❌ | ❌ |
| Deep link (`notesapp://capture`) | ❌ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Share target | ❌ | ❌ | ❌ | ❌ | ✅ | ✅ |
| Widget | ❌ | ❌ | ❌ | ❌ | ✅ | ✅ |
| Quick-settings tile / App Intent | ❌ | ❌ | ❌ | ❌ | ✅ (QS tile) | ✅ (App Intent) |
| CLI capture (`--capture`) | ❌ | ✅ | ✅ | ✅ | ❌ | ❌ |
| Secure store | ⚠️ (IndexedDB fallback) | ✅ (Keychain) | ✅ (Credential Mgr) | ✅ (Secret Service) | ✅ (Keystore) | ✅ (Keychain) |
| E2EE | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `edge-api` sync | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Supabase sync | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Export (`.zip`) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Import (files and folder) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Reduced motion | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |

## Evidence

| Target | Built locally | Built in CI | Run | Notes |
| :--- | :--- | :--- | :--- | :--- |
| Web (`@pebble/ui`) | Yes (`pnpm build`) | CI job defined, see the Actions tab | Yes (`e2e`: 7/7 passed, 24 axe runs) | Unit + Playwright E2E verified locally. |
| macOS (`@pebble/desktop`) | Yes (`Pebble.app`, `.dmg`) | CI job defined, see the Actions tab | Launch smoke; `--capture` CLI | CLI capture reached note storage on cold start and through a second instance. Interactive GUI, tray, shortcut, Keychain, deep link: `UNVERIFIED`. |
| Windows (`@pebble/desktop`) | No (`UNVERIFIED`) | CI job defined, see the Actions tab | `UNVERIFIED` | Not built or run on Windows yet. |
| Linux (`@pebble/desktop`) | No (`UNVERIFIED`) | CI job defined, see the Actions tab | `UNVERIFIED` | Not built or run on Linux yet. |
| Android (`@pebble/mobile`) | Yes (`app-debug.apk`, 7 JVM tests) | CI job defined, see the Actions tab | `UNVERIFIED` | Not run on an Android device or emulator yet. |
| iOS (`@pebble/mobile`) | Yes (unsigned Simulator + 16 Swift checks) | CI job defined, see the Actions tab | `UNVERIFIED` | Not run on an iOS device or Simulator runtime yet. |
| Sync (`edge-api` + Supabase) | Yes (7 PGlite tests + core tests) | CI job defined, see the Actions tab | `UNVERIFIED` against live services | Tested with PGlite and mocks only; live Neon/Supabase `UNVERIFIED`. |

## Known Issues

1. **Unsigned builds:** Local and CI desktop/mobile builds are unsigned or ad-hoc for v0.
2. **Unverified device runtimes:** Nothing has been run on Android, iOS, Windows, or Linux devices yet; macOS only ran a launch smoke and the `--capture` CLI check.
3. **Live sync unverified:** Live Neon (`edge-api`) and live Supabase instances are `UNVERIFIED`.
4. **Web secure store fallback:** On Web, `secureStore` writes to browser IndexedDB (`sec:*` keys) instead of a hardware keychain.
5. **Linux rendering workaround:** On WebKitGTK/Nvidia/Wayland, launch with `WEBKIT_DISABLE_DMABUF_RENDERER=1` if blank or glitched rendering occurs.
6. **Encrypted widget redaction:** Mobile widgets display `"Encrypted vault"` and hide task text when E2EE is enabled.
7. **Widget tap target:** Tapping the mobile widget opens `notesapp://capture`, not Today.
8. **iOS personal-team expiry:** Free personal-team provisioning profiles expire after 7 days.
9. **macOS bundle ID warning:** Bundle identifier `dev.notesapp.app` triggers a `.app` suffix warning during macOS builds.
10. **Import limits:** On desktop and mobile, imported `.zip` (or `.md`) files are capped at 10 MiB per file, 50 MiB uncompressed total, and 5,000 entries total.
11. **Windows jump list:** The Windows jump list is replaced by a Start Menu `"Pebble Quick Capture"` shortcut in the NSIS installer; the `.msi` installer has no such shortcut.
12. **SQLite plugin version:** `@capacitor-community/sqlite` 8.1.1 is built for Capacitor 8. It compiles with Capacitor 9, and the CLI warns that it may cause issues. Device behaviour is `UNVERIFIED`.
