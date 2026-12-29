# Progress

## M0 — monorepo + core (2026-12-13)

### Changed
- pnpm monorepo (`packages/*`, `apps/*`), strict TS 6.0, ESLint flat config, GitHub Actions CI (typecheck/lint/test/build).
- Boundary enforcement for `packages/core`: no React/CodeMirror/zustand imports, no `window`/`document`/`navigator`/`localStorage` globals (lint).
- `@pebble/core`:
  - `types`, `ids` (vault-scoped UUIDv5 daily ids, DST-safe date math)
  - `sync/codec` (pure-TS base64, Postgres `\x` hex, `SyncDelta` helpers)
  - `crypto` (PBKDF2-SHA256 600k → AES-GCM-256, nonce‖ciphertext, `DecryptError`, recovery file, key check), `registry` (no `plainIndex` when E2EE)
  - `markdown` (title, excerpt, tags, `[[links]]`, tasks with ranges, toggle), `frontmatter` (deterministic serializer, Pebble + Obsidian parser)
  - `crdt` (note Y.Doc: body / meta / rollover / captures), `rollover` (v2, `Y.Map('rollover')`), `inbox` (idempotent capture drain)
  - `store` (DocStore per §4.1, `MemoryDocStore`, `IndexedDbDocStore`, `DocRepo` with compaction)
  - `export` / `import` (vault files, carried sections, Obsidian import, zip)
- `sql/schema.sql` (spec §5.4 + commented Supabase RLS).
- ADR 0001 (shells), ADR 0002 (platform verification), `docs/design/core-contracts.md` (binding core API).

### Verified
From a fresh clone of `feat/v0` (`git clone … && cd …`):
```
pnpm install --frozen-lockfile   → Done
pnpm typecheck                   → 0 errors
pnpm lint                        → exit 0
pnpm test                        → Test Files 13 passed (13), Tests 78 passed (78)
pnpm build                       → exit 0
```
GOAL "Required tests" covered in M0: rollover (repeat, offline merge → one block, no-op after synced rollover, indented, fenced, 60-day bound),
daily creation merge → empty body, markdown extraction, export→import→export byte-identical (+ zip), codec base64/hex, crypto (round trip,
wrong passphrase → `DecryptError`, no plaintext meta in encrypted registry), capture drain idempotent.
Extra probes run during review (not kept as tests): tag/link/task edge cases, frontmatter quoting/CRLF, round trip with CRLF body,
empty daily, body that starts with `## Carried from` but has no carried data.

### Bug found in review
- `DocRepo.compact` could delete an edit made while `replaceWithSnapshot` was running (data loss). Fixed by re-appending the diff from the
  snapshot's state vector; regression test fails without the fix (`Received: "aaaaa"`) and passes with it.

### Unverified / deferred
- "Idempotent push with duplicate `clientUpdateId`" and two-client sync convergence → M2 (needs `edge-api` + pglite).
- Supabase PostgREST `bytea` hex format (ADR 0002 #6) → M2 with a real or local Supabase.
- Theme-token contrast tests → M1.

### Dependencies added
- `yjs` 13.6 (spec), `uuid` 14 (UUIDv4/v5), `fflate` 0.8 (zip backup/import), `fake-indexeddb` 6 (dev, IndexedDB tests).
- Tooling: `typescript` ~6.0.3 (pinned: typescript-eslint 8.75 rejects TS 7), `eslint` 10, `typescript-eslint` 8.75, `vitest` 5, `@types/node`, `globals`.

### Trade-offs / deviations (see `docs/design/core-contracts.md` § Deviations)
1. `CaptureItem.id` added. 2. `meta.updatedAt` + `meta.fmTags` live in the Y.Doc for byte-identical round trips.
3. Export adds `<!-- pebble:end-carried -->`. 4. Rollover source includes its own carried blocks (tasks keep moving forward).
5. Known limit: two offline devices choosing different source dates create two blocks (different keys).
6. `packages/core` tsconfig includes the DOM lib (for WebCrypto/IndexedDB types); DOM globals are banned by lint instead.

## M1 — web app (packages/ui) (2026-12-14)

### Changed
- `@pebble/themes`: re-exported icon helpers from `packages/themes/src/index.ts`.
- `eslint.config.js`: scoped `globals.browser` to `packages/ui/src/**`, kept `globals.node` outside, and ignored `packages/ui/playwright-report/**`, `packages/ui/test-results/**`, and `packages/ui/dist/**`.
- `@pebble/ui`:
  - Build & types: `vite.config.ts` (`base: './'`), strict `tsconfig.json`, `index.html`, `src/vite-env.d.ts` (Vite client + KaTeX `trust`/`strict` types).
  - Platform & UI state: `PlatformBridge`, `createWebPlatformBridge` (file/zip + `webkitdirectory` folder import with `cancel` handling), UI-only Zustand `useUiStore`, themed `Icon`.
  - Vault & CRDT: `SEED_NOTES`, `VaultController` (seed-vs-Today init order, durable `knownDocIds` rollover, single-transaction `'import'` reconciliation restoring `deletedAt: null`, non-pinning `exportBackupZip`, origin-filtered 500 ms debounced `updatedAt` + `flush()`), `VaultProvider`/`useVault`.
  - Editor: CodeMirror 6 + `y-codemirror.next` (`Y.UndoManager` + `yUndoManagerKeymap`, no CM `history()`) + viewport-scoped `createLivePreviewExtension` with safe `katex.render(..., { trust: false })`.
  - Views & Chrome: `TodayView` (collapsible `Carried from <date>` rollover), virtualized `BoardView`, `CanvasView`, `BacklinksDrawer`, `CommandPalette` (`Cmd/Ctrl+K`), `SettingsModal` (4 themes × light/dark, Material You seed color, backup/import/folder), 7-day `BackupBanner`, `App` shell + `aria-live="polite"` toasts.
  - Tests: `vitest.config.ts`, `playwright.config.ts`, `test/vault.test.ts`, `e2e/app.spec.ts` (including 24 `@axe-core/playwright` runs).

### Verified
- Steps `1.C` and `1.D` are VERIFIED (run by Chief of Staff on 2026-12-14, all exit 0; Test Inspector verdict PASS, `ROSSO-2026-12-14-pebble-m1-web-026`):
  - `pnpm --filter @pebble/themes test` -> 24 passed
  - `pnpm typecheck` -> 0 errors
  - `pnpm lint` -> no issues
  - `pnpm test` -> core 78 / themes 24 / ui 9 passed
  - `pnpm build` -> ok
  - `pnpm --filter @pebble/ui e2e` -> 6/6 passed (24 axe runs across 4 themes x light/dark with zero serious/critical violations; 1,000-note cold start < 1500 ms; typing p95 < 16 ms)
- E2E fixes applied:
  - Editor no longer remounts on title change (`aria-label` via `Compartment`).
  - Search/Settings label-in-name.
  - Board card title is the open button (no nested interactive).
  - Axe test runs with `reducedMotion` so settled theme colors are sampled.

### Unverified
- 60 fps GPU scroll pacing and frame-time consistency on the virtualized Board cannot be reliably measured in headless Chromium:
  - Local measurement steps: run `pnpm --filter @pebble/ui build && pnpm --filter @pebble/ui preview`, open `http://127.0.0.1:4173` in desktop Chrome/Chromium, import a 1,000-note `.zip` in Settings, open DevTools → Performance, record while scrolling the Board rapidly, and verify frame times remain ≤ 16.6 ms with zero long main-thread tasks.

### Dependencies added
- Runtime (`packages/ui`): `react` ^19.3.1, `react-dom` ^19.3.1, `zustand` ^5.1.0, `@codemirror/commands` ^6.11.2, `@codemirror/lang-markdown` ^6.5.3, `@codemirror/language` ^6.13.1, `@codemirror/language-data` ^6.5.2, `@codemirror/search` ^6.7.3, `@codemirror/state` ^6.7.6, `@codemirror/view` ^6.44.3, `@lezer/highlight` ^1.2.5, `y-codemirror.next` ^0.3.6, `@tanstack/react-virtual` ^3.14.34, `katex` ^0.19.1.
- Dev (`packages/ui`): `@playwright/test` ^1.66.0, `@axe-core/playwright` ^4.14.1, `@vitejs/plugin-react` ^6.3.1, `vite` ^8.4.2, `vitest` ^5.1.2, `fake-indexeddb` ^6.2.9, `@types/react` ^19.3.3, `@types/react-dom` ^19.3.0.

### Trade-offs
- Playwright E2E (`pnpm --filter @pebble/ui e2e`) runs locally rather than in `.github/workflows/ci.yml:17-21`, which runs `typecheck`, `lint`, `test`, and `build`.
- Web folder import uses `<input webkitdirectory>` via `WebPlatformBridge`, preserving `webkitRelativePath` on `.md` files.

## M2 — sync (edge-api + SupabaseAdapter + E2EE) (2026-12-14)

### Changed
- `@pebble/core`: added `SyncEngine`, `SyncQueue`, `HttpSyncAdapter`, `SupabaseAdapter` (with `SecureStore`-backed auth storage and bounded compaction prune), `LocalSyncAdapter`, and E2EE push gating when locked.
- `@pebble/edge-api` (`apps/edge-api`): added edge-pure Hono sync & device-pairing API (`src/{db,app,index}.ts`), Node migration loader (`src/migrate.ts`), auth schema (`sql/auth.sql`), `.env.example`, deployment/smoke docs (`README.md`), and PGlite integration tests (`test/sync.test.ts`).
- `@pebble/ui`: wired `SyncEngine` into `VaultController` (`adoptVaultId` seed/daily cleanup before `pull(0)`, pairing, E2EE passphrase & recovery file unlock, `disconnectSync`), added `SyncStatusBadge`, `SettingsModal` Sync & E2EE section, `BackupBanner` `lastSyncAt` 7-day check, unit tests (`test/sync-ui.test.ts`), and E2E + axe coverage (`e2e/app.spec.ts`).
- Inspection fixes (ROSSO-025): push batching (<= 500 updates, ~1.5 MiB per request); module-scoped Neon pool in edge-api; `.gitignore` keeps `.env.example`; `disconnectSync()` clears sync KV state; imported notes are queued for sync; Settings re-renders on E2EE/unlock/disconnect.

### Verified
- `pnpm typecheck` 0 errors; `pnpm lint` clean; `pnpm test`: themes 24, core 97, edge-api 7 (PGlite: pairing bootstrap + single-use claim race, two-client convergence with pin/archive/delete, clientUpdateId idempotency, cross-tenant 403, CORS and batch/payload caps), ui 16 passed; `pnpm build` ok (all exit 0, run by Chief of Staff 2026-12-14).
- `pnpm --filter @pebble/ui e2e`: 7/7 passed, including 24 axe runs and the Settings "Sync & E2EE" axe sweep (exit 0, run by Chief of Staff 2026-12-14).
- Test Inspector PASS (ROSSO-2026-12-14-pebble-m2-sync-032); Chief Inspector APPROVE (ROSSO-...-031).

### Unverified
- **Live Neon & Supabase instances: `UNVERIFIED`** (not tested against live hosted Neon or Supabase projects in this workspace; verified locally only against PGlite/mocks).
  - Setup, mandatory RLS activation (`sql/schema.sql:39-45`), Device-1 `curl` bootstrap, and live `\x` `BYTEA` / `ignoreDuplicates` smoke-check commands are documented in `apps/edge-api/README.md`.

### Dependencies added
- Runtime (`apps/edge-api`): `hono` `^4.7.0`, `@neondatabase/serverless` `^1.0.0`.
- Runtime (`packages/core`): `@supabase/supabase-js` `^2.49.1`.
- Dev (`apps/edge-api`): `@electric-sql/pglite` `^0.2.17`, `@types/node` `^26.6.12`.

### Trade-offs / caveats
- **Supabase PostgREST non-atomic compaction**: Unlike `edge-api` (which inserts the compaction snapshot and prunes superseded rows in a single Postgres transaction per `context.md:138`), `SupabaseAdapter` performs the snapshot insert and bounded prune (`lte('seq', compactUpToSeq).lt('seq', newSeq)`) as separate PostgREST HTTP requests. If the prune fails after the snapshot insert succeeds, superseded rows remain until a later compaction (CRDT-safe because Yjs merges idempotently).

## M3 — desktop (Tauri v2) (2026-12-15)

### Changed
- `@pebble/core`: hardened `unzipVault` in `packages/core/src/import.ts` to reject > 5,000 entries or > 50 MiB uncompressed (with unit tests in `packages/core/test/export-import.test.ts`).
- `@pebble/themes`: added separate `[data-theme="liquid-glass"][data-material="vibrancy"]`, `[data-material="mica"]`, and `[data-material="acrylic"]` transparency rules in `packages/themes/src/packs/liquid-glass.css` while keeping `.editor-surface` opaque.
- `@pebble/ui`:
  - Extracted shell-agnostic `mountPebbleApp` (`src/mount.tsx`, re-exported from `src/index.ts`); updated `PlatformBridge` (`saveExport` -> `Promise<boolean>`, `ackCaptureInbox`, `onInboxUpdated`, `takePendingQuickCapture`, `getGlobalShortcut`, `setGlobalShortcut`).
  - Added serialized post-flush `drainInbox()` and `appendQuickCapture()` in `VaultController`, `QuickCaptureModal`, `data-platform`/`data-material` + `ui:quickCaptureShortcut` startup restore (C2/INT-8) in `App.tsx`, and Desktop shortcut settings + backend-aware E2EE storage notice in `SettingsModal.tsx`.
- `@pebble/desktop` (`apps/desktop`):
  - Frontend shell: Vite + Vitest config, `TauriPlatformBridge` (`src/tauriBridge.ts` with fail-closed `secureStore`, tagged `Md`/`Zip` import DTO decoding, and `test/tauriBridge.test.ts`), and `eslint.config.js` browser scoping.
  - Tauri v2 Rust backend (`apps/desktop/src-tauri`): strict CSP + `withGlobalTauri: false` (`tauri.conf.json`), least-privilege `capabilities/default.json` (`core:default`, `core:event:allow-listen`, `core:event:allow-unlisten`), `security.rs` (key validation + 64 KiB value cap + redacted errors per C1/SEC-8), `inbox.rs` (`URL_SCHEME = "notesapp"`, `0o700` dir / `0o600` `capture-inbox.jsonl`, symlink checks, 500-entry / 1 MiB caps, crash-safe peek+ack), `material.rs` (vibrancy/Mica/Acrylic + shell-free accent lookup), `fs_io.rs` (native dialogs, symlink/containment checks, 100 MiB export / 50 MiB import caps), `lib.rs` (tray menu, single-instance + deep-link + CLI `--capture` dispatch, conflict-checked `Command+Option+N` / `Control+Alt+N` defaults), `main.rs`, and app icons (`icons/source.svg` -> `tauri icon`).
- `.github/workflows/ci.yml`: added `permissions: { contents: read }`, `persist-credentials: false`, SHA-pinned actions (`checkout` `11d5960a`, `pnpm/action-setup` `b906affc`, `setup-node` `49933ea5`, `rust-toolchain` `e3de266d`, `upload-artifact` `ea165f8d`), and `desktop-build` matrix (`macos-latest`, `windows-latest`, `ubuntu-24.04`).

### Verified
- Run by Chief of Staff (2026-12-15T08:08Z, HEAD `7a94a0a` + working tree, macOS 27.2.1 arm64):
  - `pnpm typecheck`: EXIT 0
  - `pnpm lint`: EXIT 0
  - `pnpm test`: EXIT 0 — themes 24, core 99, edge-api 7, ui 20, desktop 4 (154 passed)
  - `pnpm build`: EXIT 0
  - `pnpm --filter @pebble/ui e2e`: EXIT 0 — 7 passed (20.7s)
  - `(cd apps/desktop/src-tauri && cargo test)`: EXIT 0 — 15 passed (including C1 64 KiB keychain value cap / `0o600` inbox file mode and C2 `ui:quickCaptureShortcut` persistence/fallback tests)
  - `cargo check`: EXIT 0 (1 warning: `parse_windows_dwm_accent` never used on macOS Windows-only path)
  - `pnpm --filter @pebble/desktop tauri build`: EXIT 0 — `Pebble.app` (12.89 MiB), `Pebble_0.1.0_aarch64.dmg` (4.53 MiB); bundle identifier `"dev.notesapp.app"` `.app` suffix warning kept per owner alignment decision
  - Launch smoke: `open Pebble.app` -> process alive after ~5 s, no panic/crash in unified log (window content not visually inspected; visual check was interrupted before it ran)

### Unverified
- **macOS interactive GUI & OS integration (`UNVERIFIED` at runtime)** (only unsigned `.app`/`.dmg` build and 5 s launch smoke ran):
  - Tray menu (`"Quick Capture"`, `"Open Pebble"`, `"Quit"`), global shortcut (`Command+Option+N`) + conflict UX + `ui:quickCaptureShortcut` restart persistence, `HudWindow` vibrancy, `notesapp://capture?text=hello` OS deep link, Keychain restart persistence, and native import/export dialogs:
    - Local smoke: `open apps/desktop/src-tauri/target/release/bundle/macos/Pebble.app`, test tray/shortcut/Settings shortcut change + relaunch, run `open "notesapp://capture?text=hello"`, verify Keychain sync secret across restart, and test Settings Backup/Import dialogs.
- **Windows desktop build & runtime (`UNVERIFIED` — CI only, not run/pushed)**:
  - `.msi` / NSIS installer + Start Menu `"Pebble Quick Capture"` (`--capture`), Mica/Acrylic material, DWM accent (`reg.exe`), and Credential Manager persistence:
    - Local smoke: `pnpm --filter @pebble/desktop tauri build`, install NSIS/MSI, test Start Menu Quick Capture, Mica/Acrylic + accent under Liquid Glass / Material You, and Credential Manager across restart.
- **Linux desktop build & runtime (`UNVERIFIED` — CI only, not run/pushed)**:
  - `.AppImage` / `.deb` build, Wayland `pebble --capture "hello"` CLI inbox append, Secret Service (GNOME Keyring / KDE Wallet) persistence, and opt-in `WEBKIT_DISABLE_DMABUF_RENDERER=1` workaround on WebKitGTK/Nvidia/Wayland:
    - Local smoke: `pnpm --filter @pebble/desktop tauri build`, run `pebble --capture "hello"`, test Secret Service round-trip, and test launch with `WEBKIT_DISABLE_DMABUF_RENDERER=1` only if blank/glitched rendering occurs.

### Dependencies added
- Rust crates (`apps/desktop/src-tauri/Cargo.toml`): `tauri` `2.13.1` (`tray-icon`, `macos-private-api`), `tauri-build` `2`, `serde` `1` (`derive`), `serde_json` `1`, `tauri-plugin-single-instance` `2.5.5` (`deep-link`), `tauri-plugin-deep-link` `2.6.3`, `tauri-plugin-global-shortcut` `2.4.1`, `tauri-plugin-dialog` `2`, `uuid` `1` (`v4`), `window-vibrancy` `0.8.1` (`macos`/`windows` target-gated), `keyring` `4.2.0` (default v1 features after `fix-20-keyring`).
- npm packages (`apps/desktop/package.json`): `@tauri-apps/api` `2.13.0` (runtime), `@tauri-apps/cli` `2.13.1` (dev).

### Trade-offs
- **`notesapp://` scheme vs `pebble://`**: kept `notesapp://` behind `URL_SCHEME` in `apps/desktop/src-tauri/src/inbox.rs` and `tauri.conf.json` per owner alignment override (alongside `"dev.notesapp.app"` identifier).
- **Deferred macOS 26 `apply_liquid_glass`**: uses `window-vibrancy` `apply_vibrancy(HudWindow)` on macOS rather than private/unreleased macOS 26 liquid-glass APIs.
- **macOS tray-menu vs popover**: native `TrayIconBuilder` menu (`"Quick Capture"`, `"Open Pebble"`, `"Quit"`) instead of a custom popover window.
- **Deferred Windows Jump List vs NSIS Start Menu shortcut**: M3 set only `startMenuFolder` in `tauri.conf.json`, so the shortcut did not exist; it was added in M5 through `windows/hooks.nsh` (NSIS installer only, not the `.msi`) and is `UNVERIFIED` until run on Windows.
- **Unsigned v0 builds**: local and CI desktop bundles are unsigned/ad-hoc for v0 (no signing secrets in CI).
- **Opt-in `WEBKIT_DISABLE_DMABUF_RENDERER=1`**: not set unconditionally in `main.rs`; documented as an opt-in Linux runtime env workaround.

## M4 — mobile (Capacitor 9) (2026-12-20)

### Changed
- `@pebble/mobile` (`apps/mobile`):
  - `CapacitorPlatformBridge` (`src/capacitorBridge.ts`), `SqliteDocStore` (`src/sqliteDocStore.ts` via `@capacitor-community/sqlite`), `PebbleNative` TS contract (`src/pebbleNative.ts`), `src/main.tsx`, `capacitor.config.ts`, and unit tests (`test/capacitorBridge.test.ts`, `test/sqliteDocStore.test.ts`).
  - Android (`apps/mobile/android`): `PebbleNativePlugin.kt`, `SecureStore.kt` (non-exportable AES-256-GCM key in `AndroidKeyStore`, fresh IV per write, key name bound as AAD, private `SharedPreferences`), `InboxStore.kt`, `ShareActivity.kt`, `QuickCaptureTileService.kt`, `PebbleGlanceWidget.kt` / `PebbleGlanceWidgetReceiver.kt`, `MainActivity.java`, `AndroidManifest.xml` (`android:allowBackup="false"` + `data_extraction_rules.xml` excluding all domains), `InboxStoreTest.kt`.
  - iOS (`apps/mobile/ios`): `PebbleNativePlugin.swift`, `SecureStore.swift` (Keychain generic password with `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`), `Shared/InboxStore.swift`, `ShareExtension/ShareViewController.swift`, `Widget/PebbleWidget.swift` (`widgetURL` `notesapp://capture` only), `CaptureIntent.swift` (`AddCaptureIntent` background append and `QuickCaptureIntent` opens the app, `App` target only), `PendingCapture.swift`, `App.swift`, `CapacitorView.swift`, `PebbleViewController.swift`, `AppDelegate.swift`, `SceneDelegate.swift`.
- `apps/edge-api/README.md`: documented mobile web origins for `CORS_ORIGINS` (`https://localhost` for Android, `capacitor://localhost` for iOS).
- `.github/workflows/ci.yml`: added `mobile-android` (`ubuntu-24.04`, SHA-pinned `actions/setup-java@b6effb05e454b25005698d916606bdc6ffcbf961` Temurin 21 + Gradle cache, `distributionSha256Sum` check, `./gradlew testDebugUnitTest assembleDebug`, `app-debug.apk` upload with `retention-days: 14`) and `mobile-ios` (`macos-latest`, `xcodebuild` unsigned `iphonesimulator` build with `-onlyUsePackageVersionsFromResolvedFile`, `retention-days: 14`).
- `docs/adr/0002-platform-verification.md`: updated §3–5 with M4 `.d.ts`/native-error/build status vs runtime-`UNVERIFIED`, and documented `capacitor-secure-storage-plugin` rejection.

### Verified
- Run on 2026-12-20:
  - `pnpm typecheck`, `pnpm lint`, `pnpm test`: EXIT 0 — themes 24, core 99, edge-api 7, ui 23, desktop 4, mobile 23 tests (`SqliteDocStore` also runs against a real in-memory SQLite through `node:sqlite`).
  - `pnpm --filter @pebble/ui e2e`: EXIT 0 — 7 passed (16.8s).
  - Mobile `vite build`: EXIT 0.
  - Android `./gradlew testDebugUnitTest assembleDebug`: `BUILD SUCCESSFUL`, 7 JVM unit tests pass, `app-debug.apk` ~18 MB.
  - iOS shared capture inbox: `Shared/InboxStore.swift` compiled natively on macOS with `apps/mobile/ios/InboxStoreChecks/main.swift`: 16 checks pass (Unicode line separators, corrupt lines, 50 concurrent appends, limits, deep-link parsing, encrypted widget redaction). This found and fixed a capture-loss bug: entries containing U+2028, U+2029 or U+0085 were split into corrupt lines.
  - iOS simulator build (`App` + `ShareExtension` + `PebbleWidget`): `BUILD SUCCEEDED` (Xcode 27.3, unsigned).

### Inspection
- Chief Inspector: APPROVE (its one nit, overlapping Android exports, is fixed). Test Inspector: INSUFFICIENT, because no device, emulator or CI run exists yet; its unit-test gaps for the bridge and SQLite store are closed.

### Unverified
- **Mobile runtime behaviour (`UNVERIFIED`)**: no Android emulator/device or iOS simulator runtime/device was available here. Launch, share sheets, Quick Settings tile, widgets, App Intent, Keychain/Keystore, SAF/document picker, and SQLite on device are all `UNVERIFIED`.
- **CI jobs (`UNVERIFIED`)**: `mobile-android` and `mobile-ios` in `.github/workflows/ci.yml` have not run yet.
- **Device install / sideload steps**:
  - **Android**: enable USB debugging on the device, then run `adb install -r app-debug.apk` (from `apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk` or the CI artifact).
  - **iOS**: open `apps/mobile/ios/App/App.xcodeproj` in Xcode, choose a Team for all three targets (`App`, `ShareExtension`, `PebbleWidget`), change the bundle IDs and App Group to ones the team can register (the App Group ID also appears in `apps/mobile/ios/App/Shared/InboxStore.swift` and the three `.entitlements` files), and run on the device; free personal-team profiles expire after 7 days.

### Dependencies added
- `@capacitor/core`, `@capacitor/android`, `@capacitor/ios`, `@capacitor/cli` `9.2.0`
- `@capacitor-community/sqlite` `8.1.1`
- `androidx.glance:glance-appwidget` `1.2.0`
- `compose-compiler-gradle-plugin` `2.2.10`
- `org.json` `20250517` (test-only)

### Trade-offs / deviations
- **Rejected `capacitor-secure-storage-plugin` 0.15.0**: its Android `PasswordStorageHelper.java` constructor silently falls back to `PasswordStorageHelper_SDK16` (plain Base64 in `SharedPreferences`) if Keystore init fails. Replaced by `SecureStore.kt` / `SecureStore.swift` in `PebbleNative`.
- **Web origins for `edge-api` `CORS_ORIGINS`**: `https://localhost` (Android) and `capacitor://localhost` (iOS).
- **Widget deep-link scope**: `PebbleWidget` uses `widgetURL` `notesapp://capture` only; `CaptureIntent.swift` belongs to the `App` target only.

## M5 — release docs and builds (2026-12-20)

### Changed
- Added `README.md`, `docs/TESTING.md` (manual plan per platform) and `docs/PLATFORM_MATRIX.md` (feature matrix, evidence table, known issues).
- `apps/desktop/src-tauri/tauri.conf.json`: `mainBinaryName: "pebble"`. The spec and the in-app Wayland hint say `pebble --capture`, but the binary shipped as `pebble-desktop`.
- `apps/desktop/src-tauri/windows/hooks.nsh`: NSIS Start Menu shortcut "Pebble Quick Capture" (`--capture`), which M3 had reported but not created.

### Verified
- Clean clone of `447cf79`: `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm lint`, `pnpm test` (themes 24, core 99, edge-api 7, ui 23, desktop 4, mobile 23 = 180), `pnpm build`: all EXIT 0.
- `pnpm --filter @pebble/desktop tauri build`: EXIT 0, `Pebble.app` and `Pebble_0.1.0_aarch64.dmg`, executable `Contents/MacOS/pebble`.
- macOS CLI capture, run in a throwaway home folder: `pebble --capture "hello-cli"` on a cold start wrote the inbox, the app drained it (inbox file 0 bytes) and the text was found in the WebKit IndexedDB file. A second `pebble --capture "second-instance"` exited and forwarded its arguments to the running app.
- Chief Inspector: CHANGES_REQUESTED (7 findings, all fixed), then APPROVE.

### Unverified
- The NSIS shortcut, and everything marked `UNVERIFIED` in `docs/PLATFORM_MATRIX.md`. `docs/TESTING.md` has the steps for each.

### Dependencies added
- None.

### CI results (2026-12-20)
This replaces the earlier notes that the CI jobs had not run.
- Run `50536181253` on `9c4bdc2`: all six jobs passed: `ci` (typecheck, lint, 180 tests, build, 7 e2e), `desktop-build` on macOS, Windows and Ubuntu 24.04, `mobile-android`, `mobile-ios`.
- Artifacts: `.app`, `.dmg`, `.msi`, NSIS `.exe`, `.AppImage`, `.deb`, debug APK, iOS simulator app. Installing and running them on Windows, Linux, Android and iOS is still `UNVERIFIED`.
- Fixed on the way: the mobile jobs need Node 24 (Capacitor CLI 9). The themes and ui tests failed to load below Node 26 because `@material/material-color-utilities` ships extensionless imports; Vitest now inlines it. The clean-clone check above ran on Node 26, so it had not caught this.

## Loose Sheets design (2026-12-21)

- New default theme `loose-sheets` (light and dark). The four earlier themes stay as options.
- Reworked Today, Board, note view, Search, Quick capture and Settings; one actions menu per note with undo after delete.
- Fixes: Settings bottom reachable on phones, focus trap and return in dialogs, failed saves reported, drag selection kept, Android Back steps back instead of leaving the app, Quick capture draft kept, re-import no longer duplicates daily text.
- Dependencies added: `@fontsource-variable/literata` 5.3.1, `@fontsource-variable/commissioner` 5.3.1, `@capacitor/app` 9.0.2.
- Verified: typecheck, lint, 216 unit tests, 17 Rust tests, 29 browser tests, Android debug build with its unit tests, iOS simulator build.
- UNVERIFIED: hardware Back and Quick capture on a real Android phone, Mac window light/dark switching, Windows.

## Regression suite (2026-12-24)

Run with `pnpm --filter @pebble/ui e2e` (102 tests, under two minutes on a Mac).

| File in `packages/ui/e2e` | Covers |
|---|---|
| `controls.spec.ts` | Every button, menu item, field and shortcut that works without a network, plus one test for each bug the audit found |
| `native-shell.spec.ts` | Quick capture and Android Back order, through a stand-in for the native shell (`harness/`) |
| `layout.spec.ts` | 13 screens x 5 themes x light/dark x 4 sizes: overflow, overlaps, cut-off text, target size, names, focus marks |
| `screens.spec.ts` | 84 reference pictures. Mac only, skipped in CI because fonts render differently there |

After an intended visual change, look at the new pictures, then update them with
`pnpm --filter @pebble/ui exec playwright test screens --no-deps --update-snapshots=all`.

Bugs found and fixed: without sync, every keystroke rewrote a sync queue that never emptied (13 MB written for
900 characters, now none); an edit whose queue write failed was never synced; the card menu could close itself right
after opening on a phone; Search opened underneath an open menu; an empty Archived or Deleted list hid the active tag
filter; Tab from a menu lost its place; stale sync messages stayed in Settings; the system colour replaced a chosen
one; links to a date did not reach that day; small touch targets; a box around the text while typing.

Known and not fixed: if the app is closed in the middle of pairing, a duplicate day note can appear on the other
device. Nothing is lost.

UNVERIFIED: a real Android phone, the Mac app window, Windows, and sync against a live server.

## Version 0.1.0 (2026-12-29)

- The sync server now runs on any recent Postgres, through `pg` in place of the Neon-only driver.
- Self-hosting: `pnpm selfhost` (setup, check, recover), Docker, Render and Cloudflare files, and [SELF_HOSTING.md](SELF_HOSTING.md).
- Supabase without a server: `sql/supabase.sql` turns the access rules on.
- App: an error screen with Reload and Export backup, a retry on Today, and a content policy on the web page. Trying again after the browser refuses to open storage now works.
- Dependencies added: `pg` 8 and `@types/pg`. Removed: the Neon driver.
- Verified: typecheck, lint, 306 unit tests on Node 24, 116 browser tests, 19 Rust tests, concurrent saves on Postgres 16, the Docker setup with backup and restore, and the server in Cloudflare's local test runtime.
- Built: Mac app and installer, Android debug and release, iOS simulator app.
- Tested on 2026-12-30 on the installed Mac app and a real Android phone: updating keeps notes, writing, tasks, search,
  themes, restart and export; on the phone also pin, archive, delete, capture links and sharing. Sync was tested
  between separate notebooks on one computer.
- Fixed from that test: the phone's top bar slid under the status bar; the phone's clock and battery icons were
  unreadable on light themes; Liquid Glass text on the Mac was hard to read over bright windows; a Mac export waited
  on a request for access to the whole Documents folder.
- Known and not fixed: a removed device shows "HTTP 401: Unauthorized" instead of saying that it was removed.
- UNVERIFIED: live Neon, Supabase, Render and Cloudflare accounts; HTTPS through Caddy; sync and a finished export on a real phone; the home screen widget; the Mac capture shortcut; Windows and Linux; the updated CI file.
