# GOAL — Build Pebble v0 (personal release candidate, 5 platforms)

You are a senior full-stack + UI-systems engineer. Read `context.md` (spec v2) completely before writing code; it governs behaviour. This file governs scope, sequence and acceptance.

## Goal
Ship **Pebble v0**: a polished, offline-first Markdown daily + card app with 4 genuinely distinct themes, Postgres delta sync, and native shells for **macOS, Windows, Linux (Tauri v2)** and **iOS, Android (Capacitor)**. The owner will use it personally and test it manually. Stop at the v0 approval gate. **Do not start v1 work.**

## Context
- Baseline: repo contains `context.md` and `GOAL.md` only.
- Owner hardware for manual testing: a MacBook (macOS + iOS builds via Xcode) and an Arch Linux laptop (KDE Plasma 6 / Wayland, Intel + NVIDIA hybrid). Windows and Android come from CI artifacts / sideload.
- Known Linux risk: WebKitGTK rendering problems on Wayland + NVIDIA. Verify, and if it reproduces document the env-var workaround (e.g. `WEBKIT_DISABLE_DMABUF_RENDERER=1`) in `docs/PLATFORM_MATRIX.md`.

## Constraints
1. **Spec fidelity**: implement the [v2] items in `context.md`, especially rollover via `Y.Map('rollover')`, metadata in the Y.Doc, vault-scoped UUIDv5, DocStore (SQLite on mobile), E2EE covering metadata, the capture inbox, and configurable conflict-free shortcuts.
2. **Boundaries**: `packages/core` has no React/DOM imports. Strict TS, no `any`, no `@ts-ignore` without a linked reason.
3. **Scope**: no non-goals (tables, whiteboard, multi-user collab, AI). No v1 items (signing, stores, updater, i18n, FTS, version history).
4. **Editor**: no pixel/novelty fonts in the body; contrast ≥ 4.5:1 in every theme × mode; reduced motion honoured.
5. **Dependencies**: add only what the spec names or a milestone genuinely needs; note each addition in the milestone report.
6. **Git**: commit per logical slice on a feature branch with clear messages. No force-push, no history rewrite, no pushing to remotes unless the owner says so.
7. **Verify before claiming**: "done" = command run, output read. Anything not runnable in your environment (e.g. iOS build without macOS, Windows build without a Windows runner) is marked **UNVERIFIED**, with a CI workflow or exact local commands provided instead.
8. **Bounded execution**: no silent fallbacks or unlimited retries. If a check fails twice for the same reason, stop and report.

## Plan instructions
1. **Before any files**: output an implementation plan (≤ 25 lines) listing packages, key files per milestone, and any spec ambiguity with the default you'll take.
2. **Verify-before-build list.** Check these against current docs (Context7 / official docs) and record the findings in `docs/adr/0002-platform-verification.md`:
   - Tauri v2 global-shortcut behaviour on Linux Wayland (expected: X11 only → CLI/deep-link fallback)
   - `window-vibrancy` APIs for macOS vibrancy/glass and Windows Mica/Acrylic
   - Capacitor share extension + App Group on iOS; Android share intent, QS tile, Glance widget from a Capacitor app
   - `@capacitor-community/sqlite` current API; secure-store plugin choices per platform
   - Supabase PostgREST `bytea` encoding
3. **Build in milestone order M0 → M5** (`context.md` §10). Within a milestone, go TDD for `core` logic (red → green), then UI.
4. **Each milestone ends with**: all quality gates from `context.md` §9 that apply, then a short report appended to `docs/PROGRESS.md` (changed, verified with exact commands + results, unverified, trade-offs). Continue to the next milestone without asking, unless you are blocked by something only the owner can provide (Neon/Supabase credentials, Apple signing team, physical device).
5. **Parallelism**: if you split work across subagents, give each exclusive file ownership (e.g. one per theme pack, one per native shell), then run one review-and-repair pass. Use the cheapest capable model for small slices.

## Required tests (minimum)
- Rollover: repeated calls; two docs roll over offline → merge → exactly one carried block; no-op after a synced rollover; indented tasks; tasks in code fences ignored; 60-day lookback bound.
- Daily creation on two docs → merge → empty body, no duplicate header.
- Markdown extraction: tags (exclude code, headings, URL fragments), `[[link|alias]]`, tasks with ranges, title/excerpt.
- Export → import → export is byte-identical, with frontmatter round-trip.
- Codec: base64 and Postgres `\x` hex round-trips; idempotent push with a duplicate `clientUpdateId`.
- Crypto: encrypt/decrypt round-trip, wrong passphrase fails cleanly, no plaintext meta in the encrypted registry.
- Sync: two clients against `edge-api` + a local Postgres (Docker or pglite in tests) converge; pin/archive/delete propagate.
- Capture inbox drain is idempotent.
- Theme tokens: body contrast ≥ 4.5:1 for 4 themes × 2 modes + 5 random Material You seeds.

## Done when (v0 gate)
- [ ] `pnpm install && pnpm typecheck && pnpm lint && pnpm test && pnpm build` pass from a clean clone (paste the output summary).
- [ ] Playwright E2E + axe pass for web (paste the summary).
- [ ] Desktop builds produced: `.dmg`/`.app` (macOS), `.msi`/NSIS (Windows), AppImage + `.deb` (Linux), each from local or CI, with each one's verification status stated.
- [ ] Mobile builds produced: debug APK; iOS simulator build + device-install steps for a free/personal team.
- [ ] Sync verified end-to-end against Neon (or local Postgres if no credentials) and Supabase (or marked UNVERIFIED with setup steps).
- [ ] `docs/TESTING.md`: a manual test plan the owner can run per platform (install, first launch, seed notes, Today rollover across a date change, capture from every entry point, theme sweep, offline edit on two devices → sync → no duplicates, E2EE on/off, backup + import, reduced motion, kill-app durability).
- [ ] `docs/PLATFORM_MATRIX.md`: feature × platform with ✅ / ⚠️ fallback / ❌ and known issues.
- [ ] Final report: what changed, how it was verified, what wasn't, trade-offs, exact local run commands per platform.
- [ ] **STOP.** Ask the owner for v0 sign-off. Do not begin any v1 item until approved in writing.
