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
