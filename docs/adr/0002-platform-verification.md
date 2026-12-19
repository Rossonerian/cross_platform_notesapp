# ADR 0002: Platform verification (verify-before-build)

Status: Accepted for v0 planning. Items marked UNVERIFIED must be checked on a real device or runner before the milestone that depends on them closes.
Date: 2026-12-13
Related: `GOAL.md` (Verify-before-build list), `context.md` §4, §5.5, §7.1, §8, ADR 0001.

Sources: Context7 library IDs are given as `ctx7:<id>`. Registry versions were read from npm (`npm view`) and crates.io (sparse index) on 2026-12-13. "UNVERIFIED" means no current source was read for that claim.

---

## 1. Tauri v2 global-shortcut on Linux Wayland

**Question.** Does `tauri-plugin-global-shortcut` work on Wayland? Are the other Tauri v2 plugins available, and what are their package names?

**Finding.**
- The plugin README lists Linux as supported (`ctx7:/tauri-apps/plugins-workspace`), but the Linux backend is X11-only. The plugin's `Cargo.lock` resolves `global-hotkey` 0.8.0 on Linux with `x11rb` and `xkeysym` only, and no Wayland crates (same source). So shortcuts work under X11 or XWayland, not in a pure Wayland session.
- Single instance: `tauri-plugin-single-instance` (crate 2.5.5). It has no JS package on npm, so it is used from Rust only. Its `deep-link` feature is enabled in `Cargo.toml` (`ctx7:/tauri-apps/tauri-docs`, deep-linking page).
- Deep link: `tauri-plugin-deep-link` (crate 2.6.3, npm `@tauri-apps/plugin-deep-link` 2.6.3). On Linux and Windows, a deep link arrives as a command-line argument to a new process unless single-instance forwards it (same source). `register_all()` registers schemes for testing on Linux and Windows.
- Tray: core feature, not a plugin. Enable `tauri` feature `tray-icon`, then `TrayIconBuilder`, `on_menu_event`, `on_tray_icon_event` (`ctx7:/tauri-apps/tauri-docs`, system tray page).
- Package names: `@tauri-apps/plugin-fs` 2.8.0, `@tauri-apps/plugin-dialog` 2.9.0, `@tauri-apps/plugin-global-shortcut` 2.4.1 (npm), crate `tauri-plugin-global-shortcut` 2.4.1 (stable).

**Decision for Pebble.**
- Global shortcut is enabled on macOS, Windows and X11 Linux sessions.
- On Linux Wayland, the shortcut is disabled (`capabilities.globalShortcut = false`) and the fallback is `pebble --capture`. The CLI forwards the capture through single-instance and the deep-link `pebble://capture` URL. The user binds the command in KDE Plasma 6 or GNOME settings (`context.md` §8.2).
- Detection: check `XDG_SESSION_TYPE=wayland` at startup and show the CLI hint in Settings.
- Default shortcuts: `Cmd+Option+N` (macOS), `Ctrl+Alt+N` (Win/Linux), conflict-checked per `context.md` §8.2.

**Risk / UNVERIFIED.**
- UNVERIFIED: whether KDE Plasma 6 Wayland with the XWayland fallback registers a global shortcut. Test on the owner's Arch laptop.
- UNVERIFIED: the exact single-instance argv handling for `--capture` on Linux. Test on the owner's laptop.
- The Linux WebKitGTK Wayland + NVIDIA rendering issue (`GOAL.md`): Tauri's docs give `WEBKIT_DISABLE_DMABUF_RENDERER=1`, set in `main()` before the webview is created, and warn to ship it only when the bug is verified (`ctx7:/tauri-apps/tauri-docs`, linux-graphics page). Do not set it unconditionally. Record the result in `docs/PLATFORM_MATRIX.md`.

---

## 2. `window-vibrancy` APIs

**Question.** Exact macOS vibrancy and Liquid Glass functions, Windows Mica and Acrylic signatures, OS requirements, Linux support, and the Tauri config needed.

**Finding** (`ctx7:/tauri-apps/window-vibrancy`, crate 0.8.1, stable).
- macOS vibrancy: `apply_vibrancy(window, effect: NSVisualEffectMaterial, state: Option<NSVisualEffectState>, radius: Option<f64>) -> Result<(), Error>`. macOS 10.10+. Must run on the main thread (else `Error::NotMainThread`). A material newer than the OS is downgraded silently.
- macOS Liquid Glass: `apply_liquid_glass(view: &NSView, options: LiquidGlassOptions) -> Result<(), Error>`, with `LiquidGlassOptions::new(NSGlassEffectViewStyle::Clear).radius(..)`. Requires macOS 26.0+ and the main thread. Errors: `NotMainThread`, `UnsupportedPlatformVersion`. Also `clear_liquid_glass`. It takes an `NSView`, not a Tauri window handle.
- Windows Mica: `apply_mica(window, dark: Option<bool>) -> Result<(), Error>`. Windows 11 only (build ≥ 22000; on ≥ 22523 it uses `DWMSBT_MAINWINDOW`).
- Windows Acrylic: `apply_acrylic(window, color: Option<Color>) -> Result<(), Error>`. Windows 10 v1809+ and Windows 11. The colour is used only on the older fallback path.
- Linux: no function. Consistent with the spec.
- Tauri config: `transparent` and `macOSPrivateApi` are the keys the spec names (`context.md` §7.1). UNVERIFIED: exact config location and whether `macOSPrivateApi` is still required for `apply_liquid_glass`. Confirm when the M3 spike runs.

**Decision for Pebble.**
- macOS: `apply_vibrancy` with a sidebar/HUD-style material for `liquid-glass` on macOS < 26. On macOS 26+, `apply_liquid_glass` with `NSGlassEffectViewStyle::Clear`. Fall back to vibrancy on error.
- Windows: `apply_mica` on Windows 11 and `apply_acrylic` on Windows 10. Detect the OS build at runtime.
- Linux: CSS-only (`capabilities.windowMaterial = 'none'`), blur capped at 8px (`context.md` §7.1).
- Call all of these from the Rust side on the main thread in `setup`.

**Risk / UNVERIFIED.**
- UNVERIFIED: the Windows build numbers above come from the crate's docs and are not tested on Windows here.
- UNVERIFIED: whether the Liquid Glass path needs `macOSPrivateApi`.
- The Liquid Glass path is macOS 26 only; the owner's Mac OS version must be checked.

---

## 3. Capacitor share, widgets and tiles

**Question.** iOS Share Extension + App Group from a Capacitor app; Android share intent; Quick Settings TileService; Glance widget. How does each hand data to the web app (`context.md` §8.1 shared inbox)?

**Finding.**
- Context7 (`ctx7:/ionic-team/capacitor-docs`, `ctx7:/ionic-team/capacitor`) returned no content on share extensions, App Groups, intent filters, TileService or Glance. The `@capacitor/share` plugin exists, but it is for outbound sharing only (`ctx7:/ionic-team/capacitor-docs` plugin list). It does not receive shares.
- The spec's design (`context.md` §8.1) does not depend on a Capacitor API. Each native extension writes JSON lines to a shared file; the app drains that file on resume.

**Decision for Pebble.**
- iOS: a Swift Share Extension target in `apps/mobile/ios` writes `capture.jsonl` into the App Group container. The app reads and truncates it on launch/resume through a small Swift Capacitor plugin. A WidgetKit widget uses the same container for the snapshot JSON.
- Android: an `intent-filter` for `ACTION_SEND` text/plain on `MainActivity`, plus a Kotlin Capacitor plugin that reads the intent extra and appends to `filesDir/capture.jsonl`. A Quick Settings `TileService` and a Glance `AppWidget` write to the same file.
- Every capture carries a UUID, so the drain is idempotent (`context.md` §8.1).

**Risk / UNVERIFIED.**
- **M4 update (2026-12-20)**:
  - Build & types verified: `PebbleNative` (`apps/mobile/src/pebbleNative.ts`) defines the typed TS bridge contract; Android (`ShareActivity`, `QuickCaptureTileService`, `PebbleGlanceWidget` with `androidx.glance:glance-appwidget` 1.2.0, `InboxStore.kt`) passes `./gradlew testDebugUnitTest assembleDebug` (7 JVM unit tests pass); iOS (`ShareExtension`, `PebbleWidget`, `CaptureIntent.swift` in the `App` target only, `Shared/InboxStore.swift`) passes the unsigned Xcode 27.3 `iphonesimulator` build for `App` + `ShareExtension` + `PebbleWidget`. Widget uses `widgetURL` `notesapp://capture` only.
  - Runtime **UNVERIFIED**: no Android emulator/device or iOS simulator runtime/device was available here; launch, share sheets, Quick Settings tile, widgets, App Intent, and App Group file sharing on device are unverified.
  - Requires a free Apple team for device install (`GOAL.md`); personal-team profiles expire after 7 days.

---

## 4. `@capacitor-community/sqlite` API (for `SqliteDocStore`)

**Question.** Current API: connection, open, execute, run, query, transactions, encryption, web support; BLOB handling across the bridge.

**Finding** (`ctx7:/capacitor-community/sqlite`, npm 8.1.1, peer `@capacitor/core >=8.0.0`).
- Connection: `new SQLiteConnection(CapacitorSQLite)`, then `createConnection(database, encrypted, mode, version, readonly) -> Promise<SQLiteDBConnection>`, then `db.open()`. Reuse with `isConnection` / `retrieveConnection`.
- Statements: `db.execute(sql)` returns `ret.changes.changes`. `db.query(sql)` returns `ret.values`. `db.run(...)` exists per the spec but was not read in Context7.
- Transactions: `db.executeTransaction([{ statement, values }, ...])`. Use this for the `updates` + `kv` writes in one commit.
- Encryption: set `encryption` in `capacitor.config`, then `setEncryptionSecret(passphrase)`. Open with `mode: "secret"` for a new encrypted DB or `mode: "encryption"` to encrypt an existing one. `isDatabaseEncrypted` checks the state. Web does not encrypt (`platform === 'web'` gives `false`).
- Mode `no-encryption` for plaintext.
- Close with `sqliteConnection.closeConnection(name, readonly)`.

**Decision for Pebble.**
- `SqliteDocStore` in `apps/mobile`: one database `pebble.db`, `mode: "no-encryption"` unless E2EE is on for the local store. Tables `updates(doc_id TEXT, seq INTEGER, bytes BLOB, PRIMARY KEY(doc_id, seq))` and `kv(k TEXT PRIMARY KEY, v TEXT)`, as `context.md` §4.1 requires.
- `appendUpdate` is one `executeTransaction` with the insert, so it is durable before resolve.
- Store the passphrase through `setEncryptionSecret` only when needed. Store the E2EE key in the secure store (ADR section 5), never in the DB.

**Risk / UNVERIFIED.**
- **M4 update (2026-12-20)**:
  - Build & types verified: `SqliteDocStore` (`apps/mobile/src/sqliteDocStore.ts`) is wired against `@capacitor-community/sqlite` 8.1.1 and passes `pnpm typecheck` and `apps/mobile` unit tests (`pnpm test`).
  - Runtime **UNVERIFIED**: BLOB binding / base64 round-trip on iOS and Android devices, `jeep-sqlite` web path (not used on web per ADR 0001), and encrypted-DB mode on device remain unverified.

---

## 5. Secure store per platform

**Question.** Pick one Tauri and one Capacitor secure-store package, maintained for the current Capacitor major.

**Finding.**
- Tauri: `tauri-plugin-keyring` 0.1.0 is pre-1.0 and not in the official `plugins-workspace` list (`ctx7:/tauri-apps/plugins-workspace`, platform table). The `keyring` crate is 4.2.0 (crates.io, stable). It uses the OS credential store on each platform, which matches the spec (Keychain, Credential Manager, Secret Service).
- Stronghold appears in the official table with `?` for mobile. It is an encrypted database, not a key store, so it is not the fit.
- Capacitor: `@aparajita/capacitor-secure-storage` 8.0.1 declares peer `@capacitor/core ^8.0.2`. It does not match Capacitor 9 (`@capacitor/core` 9.2.0). Excluded.
- `capacitor-secure-storage-plugin` 0.15.0 declares peer `@capacitor/core >=9.0.0`. **REJECTED in M4 (source-verified)**: its Android `PasswordStorageHelper.java` constructor silently falls back to `PasswordStorageHelper_SDK16` (plain Base64 in `SharedPreferences`) if Keystore init fails, and reports success to JS, violating the fail-closed rule.
- `@capawesome-team/capacitor-secure-preferences` has docs in Context7 (`ctx7:/capawesome-team/capacitor-plugins`: `set`, `get`, `remove`, `clear`, and `DECRYPTION_FAILED` / `KEY_INVALIDATED` errors on Android). It is not on npm under that name, so it was not selected.

**Decision for Pebble.**
- Tauri: use the `keyring` crate 4.2.0 directly, through two small Rust commands (`secure_get`, `secure_set`, `secure_del`). Do not add `tauri-plugin-keyring` 0.1.0. Tauri capabilities stay least-privilege: the commands take a fixed key namespace only.
- Capacitor: **replaced `capacitor-secure-storage-plugin` with `SecureStore.kt` / `SecureStore.swift` inside `PebbleNative`** (`apps/mobile/src/pebbleNative.ts`, behind `PlatformBridge.secureStore`). Missing key returns `{ value: null }` (`secureDel` on missing key succeeds); any other failure rejects with a generic error message and never falls back to plaintext.
  - Android (`SecureStore.kt`): non-exportable AES-256-GCM key in `AndroidKeyStore`, fresh IV per write, IV + ciphertext in private `SharedPreferences`, key name bound as AAD; `android:allowBackup="false"` and `data_extraction_rules.xml` excluding all domains.
  - iOS (`SecureStore.swift`): Keychain generic password with `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`.
- Web: IndexedDB, with a Settings notice that tokens are not in the OS store (`context.md` §5.5).

**Risk / UNVERIFIED.**
- **M4 update (2026-12-20)**: `PebbleNative` `.d.ts`/TS contract, generic native error rejection, and Android/iOS builds pass (`./gradlew testDebugUnitTest assembleDebug` and Xcode 27.3 `iphonesimulator` build). Runtime Keychain/Keystore behaviour on device remains **UNVERIFIED**.
- UNVERIFIED: `keyring` 4.2.0 API shape and Linux Secret Service availability on the owner's KDE setup (a running secret service is needed).

---

## 6. Supabase PostgREST `bytea` encoding and idempotent upsert

**Question.** How is `bytea` returned and sent, and what are the `supabase-js` upsert options?

**Finding.**
- Upsert options (`ctx7:/supabase/postgrest-js`, `PostgrestQueryBuilder.ts`): `upsert(values, { onConflict, ignoreDuplicates = false, count, defaultToNull = true })`. `onConflict` is a named option, not a chainable method. `ignoreDuplicates: true` sends `Prefer: resolution=ignore-duplicates`. `.select()` chains after `upsert`.
- `bytea` encoding: NOT confirmed by Context7. Three Context7 queries returned only Snowflake and MongoDB material. The Snowflake doc says `bytea` is serialised as a lowercase hex string there, which is a different system and not evidence for PostgREST.
- PostgreSQL's default `bytea` text output is hex with a `\x` prefix. This is from PostgreSQL knowledge, not a fetched source.

**Decision for Pebble.**
- Send `bytea` as a `\x` + hex string on insert. Decode the `\x` prefix on read. Put both in `sync/codec.ts`, with a round-trip test (`GOAL.md` required tests).
- Idempotent push: `supabase.from('note_updates').upsert(rows, { onConflict: 'client_update_id', ignoreDuplicates: true })`. Registry rows upsert first (FK order), as `context.md` §5.3 requires.

**Risk / UNVERIFIED.**
- UNVERIFIED: PostgREST returns `bytea` as `\x…` hex in JSON, and accepts `\x…` on insert. Test with a live Supabase project or `pglite` before relying on it. If it differs, the codec is the only place to change.
- UNVERIFIED: `ignoreDuplicates` drops the duplicate row without error for the `client_update_id` unique constraint. Verify with a duplicate-push test.

---

## 7. Current versions

Registry versions read on 2026-12-13.

| Package | Version | Source |
|---|---|---|
| tauri (crate, stable v2) | 2.13.1 | crates.io sparse index |
| @tauri-apps/cli | 2.13.1 | npm |
| @tauri-apps/api | 2.13.0 | npm |
| tauri-plugin-global-shortcut (crate) | 2.4.1 | crates.io |
| @tauri-apps/plugin-global-shortcut | 2.4.1 | npm |
| tauri-plugin-single-instance (crate) | 2.5.5 | crates.io (no npm package) |
| tauri-plugin-deep-link / @tauri-apps/plugin-deep-link | 2.6.3 | crates.io / npm |
| @tauri-apps/plugin-fs | 2.8.0 | npm |
| @tauri-apps/plugin-dialog | 2.9.0 | npm |
| window-vibrancy (crate) | 0.8.1 | crates.io |
| keyring (crate) | 4.2.0 | crates.io |
| @capacitor/core / @capacitor/cli | 9.2.0 / 9.2.0 | npm |
| @capacitor-community/sqlite | 8.1.1 (peer core >=8) | npm |
| capacitor-secure-storage-plugin | 0.15.0 (peer core >=9) | npm |
| @aparajita/capacitor-secure-storage | 8.0.1 (peer core ^8) | npm, excluded |
| yjs | 13.6.33 | npm |
| y-codemirror.next | 0.3.6 | npm |
| codemirror | 6.0.2 | npm (umbrella; use `@codemirror/*` modules directly) |
| hono | 5.0.2 | npm |
| @neondatabase/serverless | 1.2.2 | npm |
| @supabase/supabase-js | 2.120.0 | npm |
| @electric-sql/pglite | 0.6.3 | npm |
| @material/material-color-utilities | 0.4.0 | npm |

Notes:
- The `codemirror` umbrella at 6.0.2 is not the CodeMirror 6 entry point most code uses. Pin the `@codemirror/*` packages the editor needs. UNVERIFIED: exact versions of those.
- Tauri 3.0.0-alpha exists on crates.io. Pebble stays on the stable 2.x line.
- The `hono` 5.0.2 and `codemirror` 6.0.2 versions were read from npm; they were not cross-checked against release notes.

## Summary of spec-affecting findings

1. Global shortcut is X11-only on Linux. The `--capture` CLI fallback is required on Wayland, as `context.md` §8.2 already specifies. No spec change.
2. Capacitor 9 is current. The secure-store choice is constrained by peer ranges, so the Capacitor 8 package is excluded.
3. Tauri plugins: `keyring` crate directly on desktop instead of `tauri-plugin-keyring` 0.1.0.
4. `bytea` encoding is still UNVERIFIED. This is the most likely item to change the codec.
