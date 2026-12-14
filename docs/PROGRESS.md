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
