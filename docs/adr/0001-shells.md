# ADR 0001: Native shells per platform

Status: Accepted (v0)
Date: 2026-12-13
Related: `context.md` §4, §7.1, §8; `docs/adr/0002-platform-verification.md`

## Context

Pebble is one TypeScript + React UI core. It must run as a native app on macOS, Windows, Linux, iOS and Android, plus a web build. Each native target needs a shell that provides window materials, global shortcuts or quick capture, durable storage, and (on mobile) share targets, widgets and tiles.

The shell choice is per target family. Two candidates exist for the five native platforms: a single shell (Tauri v2 mobile for all five) or two shells (Tauri v2 for desktop, Capacitor for mobile).

## Decision

- **Web:** Vite SPA (PWA optional). Dev environment and fallback.
- **macOS, Windows, Linux:** Tauri v2 (stable line, currently 2.13.1 on npm `@tauri-apps/cli` and crates.io `tauri`). Tauri 3.0.0-alpha exists on crates.io; it is not used.
- **iOS, Android:** Capacitor, current major 9 (`@capacitor/core` 9.2.0). Native Swift and Kotlin code is added only for share extensions, widgets, tiles and secure-store plugins.
- **Tauri-mobile for v0: rejected.** Share extensions and widgets need native targets under either option, and Capacitor's mobile plugin ecosystem is more mature (per `context.md` §4).
- **Revisit after v1.**

## Alternatives considered

1. **Tauri v2 mobile for all five platforms.** One shell and one Rust backend. Rejected for v0: share extension and widget code still needs native Swift and Kotlin, and the mobile plugin set is thinner. This is the choice `context.md` §4 already rejects.
2. **Electron for desktop.** Larger binaries and a Node runtime. Tauri gives the small binaries and tray, shortcut and vibrancy support the spec needs. Not chosen.
3. **Capacitor for desktop.** No first-class Capacitor desktop shell matching the window-material and global-shortcut requirements. Not chosen.
4. **React Native / Expo.** Would require rewriting the UI core. Not chosen; the spec requires one TypeScript + React core.

## Consequences

- Two native toolchains: Rust (Tauri) and Xcode / Android Studio (Capacitor). CI needs a macOS runner for iOS and a Windows runner for MSI, or both are marked UNVERIFIED locally.
- The UI core in `packages/ui` has no shell-specific imports. Each shell implements `PlatformBridge` (`context.md` §8).
- Storage differs by shell: Tauri and web use IndexedDB via `IndexedDbDocStore`; Capacitor uses `SqliteDocStore` (`context.md` §4.1).
- Capacitor 9 is the current major. Plugins must declare a peer range that includes `@capacitor/core` 9. Plugin choices are recorded in ADR 0002.
- Because Tauri 3 is in alpha, the desktop shell is pinned to Tauri 2.x. A v1 upgrade to Tauri 3 needs its own ADR.
