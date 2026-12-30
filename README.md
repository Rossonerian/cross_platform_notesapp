# Pebble

Pebble (working title) is an offline-first Markdown daily and card notes app. This is **v0** (unsigned builds).

**Status:** Core, web, and sync tests pass locally; desktop and mobile builds compile, while most device runtimes and live sync services remain unverified. See [docs/PLATFORM_MATRIX.md](docs/PLATFORM_MATRIX.md).

## Requirements

- Node.js >= 22 (see `.nvmrc`); the mobile builds need Node.js >= 24 (Capacitor CLI 9)
- `pnpm` 10 (`pnpm@10.34.10`)
- **Desktop (`@pebble/desktop`):** Rust stable toolchain; on Ubuntu/Debian also `libwebkit2gtk-4.1-dev`, `libappindicator3-dev`, `librsvg2-dev`, and `patchelf`
- **Android (`@pebble/mobile`):** Java 21 (Temurin) and Android SDK
- **iOS (`@pebble/mobile`):** macOS with Xcode

## Commands

```bash
pnpm install --frozen-lockfile   # Install dependencies
pnpm typecheck                   # Typecheck all packages
pnpm lint                        # Run ESLint
pnpm test                        # Run unit/integration tests
pnpm build                       # Build all packages
```

Run and build individual targets:

```bash
# Web app
pnpm --filter @pebble/ui dev

# Desktop app (Tauri v2)
pnpm --filter @pebble/desktop tauri build

# Android debug APK (matches .github/workflows/ci.yml)
pnpm --filter @pebble/mobile build:web
pnpm --filter @pebble/mobile exec cap sync android
(cd apps/mobile/android && ./gradlew testDebugUnitTest assembleDebug)

# iOS Simulator unsigned build (matches .github/workflows/ci.yml)
pnpm --filter @pebble/mobile build:web
pnpm --filter @pebble/mobile exec cap sync ios
xcodebuild -project apps/mobile/ios/App/App.xcodeproj -scheme App -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' -derivedDataPath apps/mobile/ios/build -onlyUsePackageVersionsFromResolvedFile CODE_SIGNING_ALLOWED=NO build
```

## Sync Setup

Sync is optional and runs on a server you own. [docs/SELF_HOSTING.md](docs/SELF_HOSTING.md) covers free and paid hosts (Neon, Supabase, Render, Docker at home and more). For manual verification across all platforms, see [docs/TESTING.md](docs/TESTING.md).

## Repository Layout

- `packages/core` — CRDT (`yjs`), E2EE crypto, Markdown/frontmatter, export/import, `DocStore`, and sync adapters
- `packages/themes` — 5 themes (`loose-sheets`, `liquid-glass`, `material-you`, `pixel-art`, `vector-art`) in light/dark modes and icons
- `packages/ui` — React + CodeMirror 6 web app and shared UI shell
- `apps/desktop` — Tauri v2 shell (macOS, Windows, Linux)
- `apps/mobile` — Capacitor 9 shell (Android, iOS) with SQLite store, widgets, share targets, tile/intent
- `apps/edge-api` — Hono sync and device-pairing API
- `sql/` — Postgres schema (`sql/schema.sql`) and the extra rules for direct Supabase sync (`sql/supabase.sql`)
- `docs/` — Self-hosting guide, architecture decisions, design contracts, progress log, testing plan, and platform matrix

## Licence

MIT. See [LICENSE](LICENSE).
