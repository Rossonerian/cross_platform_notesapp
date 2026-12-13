# Project Context — Pebble (Working Title) · Spec v2

> Governing specification. `GOAL.md` defines *what to build now*; this file defines *how Pebble works*. On conflict, this file wins on behaviour, `GOAL.md` wins on scope/sequence.
> v2 changes vs v1 spec are tagged **[v2]**.

## 1. Vision & Principles
Pebble is a free, open-source (MIT), local-first Markdown note app for **macOS, Windows, Linux, iOS, Android** (+ Web). It pairs a calm daily scratchpad with an expressive card board, and self-hosts sync on managed Postgres (**Neon**, **Supabase**, plain Postgres) with no stateful VPS or sync daemon.

1. **Curated minimalism** — every feature serves fast capture, calm writing, or visual recall.
2. **Expressive chrome, protected canvas** — themes transform chrome; the editor body always stays readable.
3. **Offline-first, plain-Markdown portable** — writes hit durable local storage before any network call; every note exports as `.md` + YAML frontmatter, and a vault folder can be re-imported losslessly.
4. **Provider-agnostic sync** — HTTP delta endpoints over a 3-table schema.
5. **[v2] No data loss is the top product invariant** — durable storage per platform, persistent-storage request on web, backup + import from v0.

## 2. Release Model **[v2]**
| Release | Audience | Exit |
|---|---|---|
| **v0** | Owner only (personal daily driver), all 5 platforms + web, unsigned/ad-hoc builds | Owner signs off the manual test plan (`docs/TESTING.md`) |
| **v1** | Public FOSS release | Only after explicit owner approval of v0; see §10 |

## 3. Scope
### In scope (v0)
- **Today stream + auto-rollover** (`daily:YYYY-MM-DD`), idempotent under multi-device offline merges (§5.3).
- **Board ↔ Canvas** — masonry card board (virtualized) ↔ distraction-free editor.
- **Markdown + live preview** (CodeMirror 6): headings, lists, `- [ ]` interactive checkboxes, fenced code with highlighting, callouts, inline LaTeX, `#tags/subtags`, `[[wiki-links]]` + backlinks drawer.
- **`Cmd/Ctrl+K` palette** — switch notes, filter tags, create, jump to Today, themes, export/import.
- **4 art-directed themes** (§7) with light/dark.
- **Sync** (Neon via `edge-api`, Supabase direct) + optional E2EE.
- **[v2] Import** — `.md` folder / zip (Obsidian-compatible frontmatter + `[[links]]`).
- **[v2] Backup** — one-tap full-vault zip; reminder if no backup/sync in 7 days.
- **Native quick capture** on every platform (§8).

### Explicit non-goals
Relational DB/kanban formulas/Notion tables · infinite whiteboard · multi-user real-time collaboration · built-in AI chat · proprietary block JSON storage.

## 4. Architecture
One TypeScript + React UI core across all targets.

| Target | Shell | Why |
|---|---|---|
| Web | Vite SPA (PWA optional) | Dev + fallback |
| macOS / Windows / Linux | **Tauri v2** | Small binaries, tray, global shortcut, vibrancy, fs, updater |
| iOS / Android | **Capacitor** **[v2: +iOS]** | Mature mobile plugin ecosystem; native Swift/Kotlin for share/widgets |

Alternative considered: Tauri v2 mobile for all five (one shell). Rejected for v0 because share extensions/widgets need native targets either way and Capacitor's mobile plugins are more mature. Revisit post-v1 (ADR `docs/adr/0001-shells.md`).

```text
pebble/
├── context.md · GOAL.md · package.json · pnpm-workspace.yaml
├── packages/
│   ├── core/            # No React/DOM. Pure domain logic.
│   │   └── src/ types.ts crdt.ts rollover.ts markdown.ts frontmatter.ts
│   │            crypto.ts ids.ts import.ts export.ts
│   │            store/ docstore.ts indexeddb.ts memory.ts      # [v2] DocStore abstraction
│   │            sync/  adapter.ts queue.ts codec.ts local.ts http.ts supabase.ts
│   ├── themes/          # contract.ts m3-palette.ts registry.ts packs/*.css icons/
│   └── ui/              # React app: app/ editor/ components/ platform/
├── apps/
│   ├── desktop/         # Tauri v2 (macOS, Windows, Linux)
│   ├── mobile/          # Capacitor (ios/, android/) + Swift/Kotlin plugins
│   └── edge-api/        # Hono API for Neon/Postgres
├── sql/schema.sql
└── docs/ TESTING.md  adr/  PLATFORM_MATRIX.md
```

### Technology
pnpm · React 19 · TypeScript strict · Vite · CodeMirror 6 + `y-codemirror.next` · `yjs` · Zustand (UI state only) · `@material/material-color-utilities` · Hono + `@neondatabase/serverless` · `@supabase/supabase-js` · `@capacitor-community/sqlite` (mobile DocStore) · Vitest · Playwright + `@axe-core/playwright`.

### 4.1 DocStore **[v2]**
Persistence is behind an interface so each platform uses durable storage. Capacitor's docs warn that the OS can reclaim WebView storage under low space — on iOS this includes IndexedDB — and recommend SQLite instead.
```ts
export interface DocStore {
  loadUpdates(docId: string): Promise<Uint8Array[]>;
  appendUpdate(docId: string, update: Uint8Array): Promise<void>;   // must be durable before resolve
  replaceWithSnapshot(docId: string, snapshot: Uint8Array): Promise<void>; // compaction
  listDocIds(): Promise<string[]>;
  kv: { get(k: string): Promise<string | null>; set(k: string, v: string): Promise<void> };
}
```
- Web / Tauri: `IndexedDbDocStore` + `navigator.storage.persist()` on first launch.
- iOS / Android: `SqliteDocStore` (in `apps/mobile`, implements the core interface). **Never** IndexedDB on mobile.
- Tests: `MemoryDocStore`.

## 5. Data Model
### 5.1 Identity & IDs **[v2]**
- Each install belongs to a **vault**: `vaultId` (UUIDv4) created locally; joining sync adopts the server vault's ID.
- Daily note ID = `UUIDv5(namespace = vaultId, name = "daily:YYYY-MM-DD")` — vault-scoped so two users on one Postgres never collide.
- Cards/notes: UUIDv4.

### 5.2 Types (`packages/core/src/types.ts`)
**[v2] All user-editable metadata lives inside the Y.Doc** (`Y.Map('meta')`) so pin/archive/delete/accent sync via CRDT. `NoteMeta` is a *derived local index*; the server `notes` row is a registry, not a source of truth.
```ts
export type NoteKind = 'daily' | 'card' | 'note';

// Y.Doc layout per note:
//   Y.Text('body')                 Markdown body
//   Y.Map ('meta')                 kind, dailyDate?, pinned, archived, accentColor?, createdAt, deletedAt|null, seed?
//   Y.Map ('rollover')             sourceDate -> string (carried block, see 5.3)   [daily only]

export interface NoteMeta {          // derived, never edited directly
  id: string; kind: NoteKind; dailyDate?: string;
  title: string; excerpt: string;
  tags: string[];                    // lowercase, 'parent/child', excludes code spans/fences
  links: string[];                   // outgoing [[targets]]
  pinned: boolean; archived: boolean; accentColor?: string;
  createdAt: string; updatedAt: string; deletedAt: string | null;
}

export interface SyncDelta {
  seq?: number; clientUpdateId: string; noteId: string; clientId: string;
  payloadB64: string; encrypted: boolean; createdAt: string;
}

export interface NoteRegistryEntry {  // what the server stores per note
  id: string; kind: NoteKind; dailyDate?: string; deletedAt: string | null;
  plainIndex?: { title: string; tags: string[]; pinned: boolean; archived: boolean }; // only when NOT encrypted
}

export interface SyncAdapter {
  readonly name: string;
  pull(sinceSeq: number): Promise<{ updates: SyncDelta[]; registry: NoteRegistryEntry[]; latestSeq: number }>;
  push(updates: SyncDelta[], registry: NoteRegistryEntry[]): Promise<{ ackIds: string[]; latestSeq: number }>;
  healthCheck(): Promise<{ ok: boolean; latencyMs: number; message?: string }>;
}
```

### 5.3 CRDT invariants
- **Idempotent writes** — every update has `client_update_id`; server uses `ON CONFLICT (client_update_id) DO NOTHING`. Registry rows are upserted before their updates (FK order).
- **Binary encoding** — `BYTEA` in Postgres, base64 over JSON; `SupabaseAdapter` decodes PostgREST `\x…` hex. Codec lives in `sync/codec.ts` with round-trip tests.
- **[v2] Daily creation inserts no text.** The date header is rendered by the UI, never written into `body`, so two devices creating the same day offline can't duplicate a template.
- **[v2] Rollover (fixes a duplication bug in spec v1).** v1 checked `rolledOverFrom` before inserting into `body`; two *offline* devices would both pass the check, both insert, and the merge keeps both inserts → duplicate tasks. v2:
  1. Source = most recent prior daily note (≤ 60 days back) with ≥1 unchecked `- [ ]` line; source is never modified.
  2. Carried tasks are written to `Y.Map('rollover').set(sourceDate, carriedMarkdown)` — a **single map key per source date**. Concurrent sets of one key converge to one value (Yjs map LWW), so merges cannot duplicate.
  3. Before writing, skip if the key already exists. Content is deterministic (same source → same string), so whichever writer wins is equivalent.
  4. UI renders a collapsible "Carried from <date>" block above the body; checking a carried task edits that map entry. Export emits it as a `## Carried from <date>` section at the top of that note.
  5. Required tests: repeated calls; two docs roll over independently then merge → exactly one block; rollover after a sync that already rolled → no-op; nested/indented tasks; tasks inside code fences ignored.
- **[v2] Seed demo notes** use fixed IDs, carry `meta.seed = true`, are created only when the store is empty **and** no sync is configured, and can be removed via "Clear demo notes".
- **Compaction** — when a note exceeds ~100 update rows, client pushes a merged snapshot (encrypted if E2EE) and prunes superseded rows in one transaction. Clients behind the cursor simply receive the snapshot; Yjs merges idempotently.

### 5.4 Postgres schema (`sql/schema.sql`)
Postgres 15+, Neon, Supabase.
```sql
CREATE TABLE IF NOT EXISTS notes (
  id           UUID PRIMARY KEY,
  user_id      TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('daily','card','note')),
  daily_date   DATE,
  -- plaintext index; NULL/empty when the vault is E2EE  [v2]
  title        TEXT,
  tags         TEXT[] NOT NULL DEFAULT '{}',
  pinned       BOOLEAN,
  archived     BOOLEAN,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_notes_user_updated ON notes (user_id, updated_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_user_daily ON notes (user_id, daily_date) WHERE daily_date IS NOT NULL;

CREATE TABLE IF NOT EXISTS note_updates (
  seq              BIGSERIAL PRIMARY KEY,
  client_update_id UUID NOT NULL UNIQUE,
  note_id          UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  user_id          TEXT NOT NULL,
  client_id        TEXT NOT NULL,
  payload          BYTEA NOT NULL,
  encrypted        BOOLEAN NOT NULL DEFAULT FALSE,
  is_snapshot      BOOLEAN NOT NULL DEFAULT FALSE,   -- [v2] compaction marker
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_updates_user_seq ON note_updates (user_id, seq);
CREATE INDEX IF NOT EXISTS idx_updates_note_seq ON note_updates (note_id, seq);

CREATE TABLE IF NOT EXISTS assets (
  id UUID PRIMARY KEY,
  note_id UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL, storage_key TEXT NOT NULL, mime_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Bottom of file: commented Supabase RLS section (user_id = auth.uid()::text on all 3 tables).
```

### 5.5 Auth & secrets **[v2]**
- **Neon / Postgres** via `edge-api`: per-device bearer token (hashed server-side), issued by a one-time pairing code.
- **Supabase**: URL + anon key **plus a signed-in user** (email OTP). RLS on `auth.uid()` doesn't work with an anon key alone.
- Tokens and the E2EE key are stored in the OS secure store (macOS/iOS Keychain, Android Keystore, Windows Credential Manager, Linux Secret Service), never in localStorage. Web falls back to IndexedDB, and Settings says so.

### 5.6 E2EE **[v2: metadata too]**
- PBKDF2-SHA256 (≥600k iterations, per-vault salt) → AES-GCM-256, random 96-bit nonce per payload.
- When E2EE is on, the server gets **no plaintext title/tags/pinned** (`plainIndex` omitted). Only id, kind, daily_date, and timestamps are visible. Document this leakage in Settings.
- Passphrase is unrecoverable; show a key-export (recovery file) step on enable.

## 6. Markdown & Export
- Extractors: title (first H1 or first line), excerpt, tags (not in code spans/fences, not headings, not URLs' `#fragment`), `[[link|alias]]`, tasks with line ranges.
- Export: one `.md` per note with YAML frontmatter (`id, kind, dailyDate, tags, pinned, archived, accentColor, createdAt, updatedAt`), folder layout `daily/YYYY/YYYY-MM-DD.md`, `notes/<slug>.md`, `cards/<slug>.md`. Slugs dedupe deterministically.
- **Round-trip invariant**: export → import → export is byte-identical (tested).

## 7. Theme Contract (4 layers)
`data-theme="<id>"` + `data-mode="light|dark"` on `<html>`, typed CSS custom properties.
1. **Surface & material** — canvas, cards, borders, blur/vibrancy, elevation, grain/pattern overlays.
2. **Typography & geometry** — display/UI/body/mono fonts, radius scale, spacing rhythm.
3. **Icon & accent** — theme-matched SVG icon set (stroke weight/caps/pixel sprites), semantic accent tokens.
4. **Motion** — durations + easings.

| Theme | Character | Surface | Type & radius | Motion |
|---|---|---|---|---|
| `liquid-glass` | Frosted translucent depth | `backdrop-filter: blur(20px) saturate(180%)`, 1px specular top edge, soft ambient shadow | System sans / Inter, 18–24px concentric radii, floating pill bars | Spring cubic-bezier |
| `material-you` | Tonal M3 Expressive, no drop shadows | Tonal palette from one seed | Plus Jakarta Sans, squircles, pills | Emphasized M3 easing |
| `pixel-art` | Cozy 16-bit handheld | Stepped pixel borders, hard `4px 4px 0` shadows, dithered canvas | Pixel font for headers/badges only; readable mono in editor | No blur, `steps(3)` |
| `vector-art` | Risograph zine | 2px ink outlines, offset solid shadow, SVG paper grain, duotone accents | Editorial serif headings + grotesk body, 4–8px corners | Crisp 120ms snap |

### 7.1 Native material per platform **[v2]**
| Theme hook | macOS | Windows | Linux | iOS | Android |
|---|---|---|---|---|---|
| `liquid-glass` window material | Native vibrancy (Liquid Glass on macOS 26+ where available) | Mica (Win 11) → Acrylic (Win 10) | CSS-only; blur cut to 8px on WebKitGTK for performance | CSS-only | CSS-only |
| `material-you` seed | System accent | System accent | Manual picker | Manual picker | Monet `DynamicColors` |

The `window-vibrancy` crate leaves Linux blur to the user's compositor and has no Linux support itself, so Linux is CSS-only by design.

### 7.2 Protected editor invariants (all themes, all platforms)
- Editor body text contrast ≥ **4.5:1** (enforced by automated axe + a token-level contrast unit test per theme × mode).
- Measure `68ch–74ch`, line-height `1.65`; on phones, full width with 16–20px gutters.
- No novelty display fonts in the editor body.
- `prefers-reduced-motion: reduce` disables springs/steps; respects OS setting on every platform.
- **[v2]** Min touch target 44×44pt on mobile; full keyboard navigation on desktop.

## 8. Platform Bridge **[v2: 5 platforms + capabilities]**
```ts
export type Platform = 'web' | 'macos' | 'windows' | 'linux' | 'ios' | 'android';
export interface PlatformCapabilities {
  windowMaterial: 'vibrancy' | 'mica' | 'acrylic' | 'none';
  globalShortcut: boolean; tray: boolean; systemAccent: boolean;
  shareTarget: boolean; widget: boolean; secureStore: boolean; nativeFs: boolean;
}
export interface PlatformBridge {
  readonly platform: Platform;
  readonly capabilities: PlatformCapabilities;
  getSystemAccentSeed(): Promise<string | null>;
  setWindowMaterial(m: PlatformCapabilities['windowMaterial']): Promise<void>;
  saveExport(files: Array<{ path: string; content: string }>, suggestedName: string): Promise<void>;
  pickImport(): Promise<Array<{ path: string; content: string }> | null>;
  secureStore: { get(k: string): Promise<string | null>; set(k: string, v: string): Promise<void>; del(k: string): Promise<void> };
  /** Items captured while the web UI was not running (share sheet, widget, tile, CLI). */
  drainCaptureInbox(): Promise<Array<{ text: string; capturedAt: string; source: string }>>;
  /** Small JSON (today's open tasks) for native widgets. No-op where unsupported. */
  publishWidgetSnapshot(snapshot: { date: string; tasks: Array<{ text: string; done: boolean }> }): Promise<void>;
  registerQuickCapture?(cb: (initialText?: string) => void): () => void;
}
```

### 8.1 Capture inbox pattern **[v2]**
Native extensions (iOS Share Extension, widgets, Android tile) cannot touch the WebView's storage. They append JSON lines to a shared inbox (iOS App Group container; Android app files dir; desktop app-data file). The app drains it on launch/foreground into today's note via the CRDT and then truncates. The drain must be idempotent, keyed by a capture UUID.

### 8.2 Quick capture per platform
| Platform | Entry points |
|---|---|
| macOS | Tray popover, global shortcut, `pebble://capture` deep link |
| Windows | Tray, global shortcut, deep link, jump-list "New capture" |
| Linux | Tray (AppIndicator), global shortcut on X11; on **Wayland**, a `pebble --capture` CLI via the single-instance plugin, which the user binds in KDE/GNOME settings |
| iOS | Share Extension, WidgetKit widget, App Intent / Shortcuts action, `pebble://capture` |
| Android | Share target, Quick Settings tile, Glance widget |

**[v2] Shortcut defaults are configurable and conflict-checked.** v1's `Cmd+Shift+N` hijacks Finder's "New Folder" system-wide (and `Ctrl+Shift+N` hijacks browser incognito on Win/Linux). Defaults: `Cmd+Option+N` on macOS, `Ctrl+Alt+N` on Win/Linux. Show an error if registration fails.

## 9. Quality Gates (every milestone)
- `pnpm typecheck` · `pnpm lint` · `pnpm test` · `pnpm build` all green.
- Playwright E2E: first load, create note, toggle checkbox, palette, all 4 themes × light/dark, seed-colour change, export→import round-trip; zero console errors.
- axe: no serious/critical violations on Today/Board/Canvas per theme.
- Performance budgets (web, mid laptop): cold start to interactive < 1.5s with 1,000 notes; typing latency < 16ms p95; board scroll 60fps (virtualized).
- Security: strict CSP in Tauri/Capacitor, no remote script, Tauri capabilities least-privilege.

## 10. Roadmap
### v0 (personal) — milestones
| M | Deliverable |
|---|---|
| **M0** | Monorepo, `core` (CRDT, DocStore, rollover v2, markdown, frontmatter, export/import, codec, crypto), `sql/schema.sql`, CI (typecheck/test/build) |
| **M1** | Web app: Today/Board/Canvas, palette, seed notes, 4 themes, backup/import |
| **M2** | Sync: `edge-api` (Hono + Neon) + `SupabaseAdapter`, pairing/sign-in, status indicator, E2EE |
| **M3** | Desktop: Tauri v2 for macOS/Windows/Linux — tray, shortcut, vibrancy/mica, deep link, secure store, fs export, inbox |
| **M4** | Mobile: Capacitor iOS + Android — SQLite DocStore, share target/extension, widgets, tile, Monet, secure store, inbox |
| **M5** | v0 RC: `docs/TESTING.md` manual test plan, `docs/PLATFORM_MATRIX.md`, unsigned/ad-hoc builds for all targets, known-issues list → **STOP for owner sign-off** |

### v1 (FOSS) — only after approval
Code signing & notarization (Apple Developer account, Windows signing) · Tauri updater with signed releases · distribution (GitHub Releases, Flathub, AUR, F-Droid, TestFlight → App Store, Play Store) · README, CONTRIBUTING, CODE_OF_CONDUCT, SECURITY.md, issue templates · i18n scaffold · full-text search index (e.g. MiniSearch) · per-note version history from Yjs snapshots · optional live `.md` vault-folder mirror on desktop (Obsidian interop) · full WCAG 2.2 AA audit · reproducible builds · demo self-host templates (Neon/Supabase one-click) · telemetry: **none**.
