# Manual Testing Plan

Run these checks per platform before shipping a release.

> **Data-loss safety:** Always export a `.zip` backup first (**Settings > Backup & Import > Export Backup (.zip)**). Use a throwaway vault for all E2EE tests.

---

## 1. Shared Checks (All Platforms)

Reference checks `S1`–`S8` in every platform section below.

| ID | Check | Exact Steps | Expected Result | Pass / Fail |
| :--- | :--- | :--- | :--- | :--- |
| S1 | First launch & seed notes | Launch the app on a clean profile and confirm the Today view opens; then open **Board**. | Today view opens on launch, and **Board** contains the four seed notes: *Welcome to Pebble*, *Keyboard Shortcuts & Markdown*, *Project Ideas*, and *Reading List*. | |
| S2 | Today rollover | Add an unchecked `- [ ] test rollover` task in Today. Change the OS date forward by 1 day (or wait past midnight) and relaunch/reload. | A new Today note opens with a collapsible `Carried from <date>` section containing `- [ ] test rollover`. | |
| S3 | Theme sweep | Open **Settings > Theme**. Switch through all 4 themes (*Liquid Glass*, *Material You*, *Pixel Art*, *Vector Art*) in both *Light* and *Dark* modes. On *Material You*, pick a seed color. | Surfaces, typography, icons, and contrast update immediately across all 8 combinations without unreadable text. | |
| S4 | Offline two-device edit & sync | Pair/sign in Device A and Device B. Turn off network on both. Edit the same note on both devices. Reconnect both and click **Sync Now** (or tap the sync badge). | Both edits merge cleanly via CRDT with zero duplicate notes or lost characters. | |
| S5 | E2EE on/off (throwaway vault) | In a throwaway vault, open **Settings > Sync & E2EE**, enter a passphrase, and click **Enable E2EE**. Save the downloaded recovery JSON. Disconnect or test on Device B: unlock with passphrase, then test unlocking with the recovery file. Test a wrong passphrase. | Notes sync encrypted; wrong passphrase fails cleanly; valid passphrase and recovery file both unlock and sync. | |
| S6 | Backup & import | Click **Export Backup (.zip)** in Settings. Edit or delete a note, then click **Import .md / .zip** with the exported `.zip`. Also test **Import Folder** and **Clear Demo Notes**. | Export produces a `.zip`; import restores notes without duplicating existing ones; Clear Demo Notes removes only the 4 seed notes. | |
| S7 | Reduced motion | Enable OS/browser **Reduce motion** (`prefers-reduced-motion: reduce`), then switch views, open Command Palette (`Cmd/Ctrl+K`), and toggle Settings. | Transitions and animations snap immediately (`0ms` duration). | |
| S8 | Kill-app durability | Type a new paragraph in Today or a card, wait 1 second, then force-quit/kill the app process and relaunch. | The new paragraph is present after relaunch. | |

---

## 2. Web (`@pebble/ui`)

Start locally with `pnpm --filter @pebble/ui dev` (or `build` + `preview`). Set `CORS_ORIGINS` to `http://localhost:5173` (or `http://127.0.0.1:4173`).

| ID | Check | Exact Steps | Expected Result | Pass / Fail |
| :--- | :--- | :--- | :--- | :--- |
| W1 | Shared checks | Run `S1`–`S8`. | All shared checks pass. | |
| W2 | Secure store notice | Open **Settings > Sync & E2EE** and read the security notice at the bottom. | States that credentials are stored in browser IndexedDB rather than a hardware keychain. | |
| W3 | Folder import | Click **Import Folder** and select a folder containing `.md` files. | Nested `.md` files import with their relative paths preserved. | |

---

## 3. macOS (`@pebble/desktop`)

Set `CORS_ORIGINS` to include `tauri://localhost`.

| ID | Check | Exact Steps | Expected Result | Pass / Fail |
| :--- | :--- | :--- | :--- | :--- |
| M1 | Install & Gatekeeper | Build or download `Pebble.app` / `.dmg`. Drag to Applications. Right-click `Pebble.app` and choose **Open** (or go to **System Settings > Privacy & Security > Open Anyway**). Do **not** disable Gatekeeper. | App launches without a crash. | |
| M2 | Shared checks | Run `S1`–`S8`. | All shared checks pass. | |
| M3 | Tray menu | Click the menu bar tray icon. Test **Quick Capture**, **Open Pebble**, and **Quit**. | Quick Capture opens the capture modal; Open Pebble focuses the window; Quit exits the app. | |
| M3b | Close and reopen | Click the red close button, then the Dock icon. Close again and use the tray icon. Repeat from full screen. | The window hides but the app keeps running; the Dock icon and the tray both bring it back with notes intact. | |
| M4 | Global shortcut | Press `Command+Option+N` from another app. Change the shortcut in **Settings > Quick Capture Shortcut**, relaunch, and test the new shortcut. | Quick Capture opens from any app; the custom shortcut persists across restart. | |
| M5 | Window material & accent | Select *Liquid Glass* (vibrancy) and *Material You* (without a custom seed). | Window shows macOS `HudWindow` vibrancy; Material You picks up the macOS system accent color. | |
| M6 | Deep link & CLI | Run `open "notesapp://capture?text=hello"` and `/Applications/Pebble.app/Contents/MacOS/pebble --capture "hello"` from Terminal. | Deep link opens Quick Capture prefilled with `hello`; CLI appends `hello` to the capture inbox and Today drains it. | |
| M7 | Keychain persistence | Pair sync, quit Pebble, and relaunch. | Sync credentials remain connected (stored in macOS Keychain). | |

---

## 4. Windows (`@pebble/desktop`)

Set `CORS_ORIGINS` to include `http://tauri.localhost`.

| ID | Check | Exact Steps | Expected Result | Pass / Fail |
| :--- | :--- | :--- | :--- | :--- |
| WN1 | Install & SmartScreen | Run the `.msi` or NSIS `.exe` installer. On SmartScreen, click **More info > Run anyway**. | App installs and launches. | |
| WN2 | Shared checks | Run `S1`–`S8`. | All shared checks pass. | |
| WN3 | Start Menu & Tray | Using the NSIS `.exe` installer (Start Menu shortcut is NSIS-only, not `.msi`), launch **Pebble Quick Capture** from the Start Menu (`--capture`). Test tray items: **Quick Capture**, **Open Pebble**, **Quit**. | Start Menu shortcut opens Quick Capture; all tray items work. | |
| WN4 | CLI capture | Run `& "<install folder>\pebble.exe" --capture "hello"` in PowerShell. | Appends `hello` to the capture inbox and Today drains it. | |
| WN5 | Global shortcut | Press `Control+Alt+N` from another app. Change it in Settings and relaunch. | Quick Capture opens; custom shortcut persists. | |
| WN6 | Material & DWM accent | Select *Liquid Glass* and *Material You*. | Mica/Acrylic applies under Liquid Glass; Material You reads the Windows DWM accent color. | |
| WN7 | Deep link & Credential Mgr | Open `notesapp://capture?text=hello`. Pair sync, quit, and relaunch. | Deep link opens Quick Capture with `hello`; sync credentials persist in Windows Credential Manager. | |

---

## 5. Linux (`@pebble/desktop`)

Set `CORS_ORIGINS` to include `tauri://localhost`. If WebKitGTK/Nvidia/Wayland shows blank or glitched rendering, relaunch with `WEBKIT_DISABLE_DMABUF_RENDERER=1`.

| ID | Check | Exact Steps | Expected Result | Pass / Fail |
| :--- | :--- | :--- | :--- | :--- |
| L1 | Install | Run the `.AppImage` or install the `.deb` package and launch `pebble`. | App launches cleanly. | |
| L2 | Shared checks | Run `S1`–`S8`. | All shared checks pass. | |
| L3 | Tray & shortcut | Test tray (**Quick Capture**, **Open Pebble**, **Quit**). On X11, test `Control+Alt+N`. On Wayland, verify Settings shows the Wayland notice. | Tray works; X11 shortcut works; Wayland shows the CLI/deep-link guidance. | |
| L4 | CLI & deep link | Run `pebble --capture "hello"` and open `notesapp://capture?text=hello`. | CLI appends to inbox and drains into Today; deep link opens Quick Capture with `hello`. | |
| L5 | Secret Service | Pair sync, quit, and relaunch. | Sync credentials persist via GNOME Keyring / KDE Wallet (Secret Service). | |

---

## 6. Android (`@pebble/mobile`)

Set `CORS_ORIGINS` to include `https://localhost`.

| ID | Check | Exact Steps | Expected Result | Pass / Fail |
| :--- | :--- | :--- | :--- | :--- |
| A1 | Install | Enable USB debugging on the device and run `adb install -r app-debug.apk`. | App installs and launches. | |
| A2 | Shared checks | Run `S1`–`S8`. | All shared checks pass. | |
| A3 | Share target | Share plain text from another app to **Pebble**. | Toast confirms save; opening Pebble drains the shared text into Today. | |
| A4 | Quick Settings tile | Add the **Quick Capture** tile to Quick Settings and tap it. | Opens Pebble directly to Quick Capture (`notesapp://capture`). | |
| A5 | Home-screen widget | Add the Pebble Glance widget. Check tasks, tap the widget, then enable E2EE on a throwaway vault. | Widget shows today's tasks; tapping opens capture (`notesapp://capture`); E2EE shows `Encrypted vault` with no task text. | |
| A6 | Deep link | Run `adb shell am start -a android.intent.action.VIEW -d "notesapp://capture?text=hello"`. | Quick Capture opens prefilled with `hello` and nothing is saved until the user confirms. | |
| A7 | System accent & Keystore | Test *Material You* accent, pair sync, force-stop app, and relaunch. | Material You uses system accent; sync credentials persist in `AndroidKeyStore`. | |
| A8 | Import limit | Import a `.md` or `.zip` under 10 MiB, then try a `.zip` over 10 MiB. | Under 10 MiB succeeds; over 10 MiB is rejected with a size-limit error. | |

---

## 7. iOS (`@pebble/mobile`)

Set `CORS_ORIGINS` to include `capacitor://localhost`.

| ID | Check | Exact Steps | Expected Result | Pass / Fail |
| :--- | :--- | :--- | :--- | :--- |
| I1 | Personal-team Xcode setup | Open `apps/mobile/ios/App/App.xcodeproj`. Select your Team on all three targets (`App`, `ShareExtension`, `PebbleWidget`). Update the three bundle IDs and the App Group ID (`group.dev.notesapp.app`) in all three `.entitlements` files and `apps/mobile/ios/App/Shared/InboxStore.swift`. Build & run on device. | All three targets sign and install. Note: free personal-team profiles expire after 7 days. | |
| I2 | Shared checks | Run `S1`–`S8`. | All shared checks pass. | |
| I3 | Share Extension | Share text from Safari/Notes to Pebble's Share Extension, then open Pebble. | Shared text drains into Today. | |
| I4 | Widget | Add `PebbleWidget` (Small/Medium). Check tasks, tap it, then enable E2EE on a throwaway vault. | Widget shows tasks; tapping opens `notesapp://capture`; E2EE shows `Encrypted vault` with no task text. | |
| I5 | App Intent | Run **Add to Pebble** (`AddCaptureIntent`) and **Quick Capture** (`QuickCaptureIntent`) in Shortcuts. | *Add to Pebble* appends in background; *Quick Capture* opens Pebble to capture. | |
| I6 | Deep link | Open `notesapp://capture?text=hello` from Safari's address bar. | Quick Capture opens prefilled with `hello` and nothing is saved until the user confirms. | |
| I7 | Keychain & import limit | Pair sync, kill app, relaunch. Test importing a `.zip` under 10 MiB and over 10 MiB. | Keychain credentials persist; `.zip` > 10 MiB is rejected. | |

---

## 8. Sync Backend Setup (**UNVERIFIED against live services**)

### Neon / `edge-api` (**UNVERIFIED**)

1. Copy `apps/edge-api/.env.example` to `apps/edge-api/.env` (never commit `.env`).
2. Set `DATABASE_URL` (Neon Postgres), `EDGE_BOOTSTRAP_SECRET`, and `CORS_ORIGINS` (include `http://localhost:5173`, `tauri://localhost`, `http://tauri.localhost`, `https://localhost`, `capacitor://localhost` as needed).
3. Apply migrations (`sql/schema.sql` and `apps/edge-api/sql/auth.sql` via `migrateDatabase` in `apps/edge-api/src/migrate.ts`).
4. Bootstrap Device 1 using the `curl` commands in `apps/edge-api/README.md` (`/v1/pair/create` with `X-Bootstrap-Secret`, then `/v1/pair/claim`), or use **Settings > Sync & E2EE > Edge API** in the app.
5. Run the Neon `node` `\x` `BYTEA` smoke check in `apps/edge-api/README.md`.

### Supabase (**UNVERIFIED**)

1. Apply `sql/schema.sql` to your Supabase Postgres database.
2. **CRITICAL:** Uncomment the Row-Level Security statements in `sql/schema.sql:39-45` (`ALTER TABLE ... ENABLE ROW LEVEL SECURITY` and `CREATE POLICY ...`) before exposing the `anon` key.
3. Enable Email OTP authentication in Supabase Auth.
4. In Pebble **Settings > Sync & E2EE > Supabase**, enter your Supabase URL and `anon` key, send an OTP to your email, and click **Verify OTP**.
5. Run the Supabase `\x` `BYTEA` + `ignoreDuplicates` smoke check in `apps/edge-api/README.md`.
