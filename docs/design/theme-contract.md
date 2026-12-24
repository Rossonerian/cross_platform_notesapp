# packages/themes — contract (v0)

Spec: `context.md` §7 (4 layers, 4 themes, §7.2 protected editor invariants). Applied as `data-theme="<id>"` + `data-mode="light|dark"` on `<html>`.

## Shape
Tokens are TypeScript data first, CSS second, so contrast can be unit-tested without a browser.

```ts
// contract.ts
export type ThemeId = 'loose-sheets' | 'liquid-glass' | 'material-you' | 'pixel-art' | 'vector-art';
export type Mode = 'light' | 'dark';
export interface ThemeTokens {            // every value is a CSS value string
  // 1. Surface & material
  'surface-canvas': string; 'surface-card': string; 'surface-raised': string; 'surface-overlay': string;
  'border-subtle': string; 'border-strong': string;
  'material-blur': string;               // e.g. '20px' or '0px'
  'material-saturate': string;           // e.g. '180%' or '100%'
  'elevation-1': string; 'elevation-2': string;   // box-shadow values ('none' allowed)
  'pattern-overlay': string;             // CSS background-image value or 'none'
  // Text (chrome)
  'text-primary': string; 'text-secondary': string; 'text-on-accent': string;
  // Protected editor canvas (§7.2) — MUST be opaque solid colours (#rrggbb)
  'editor-bg': string; 'editor-fg': string; 'editor-muted': string; 'editor-link': string;
  'editor-code-bg': string; 'editor-selection': string;
  // 3. Accent & semantic
  'accent': string; 'accent-strong': string; 'accent-container': string; 'on-accent-container': string;
  'focus-ring': string; 'danger': string; 'success': string; 'warning': string; 'tag-bg': string; 'tag-fg': string;
  // 2. Typography & geometry
  'font-display': string; 'font-ui': string; 'font-body': string; 'font-mono': string;
  'radius-sm': string; 'radius-md': string; 'radius-lg': string; 'radius-pill': string;
  'space-unit': string;                  // base rhythm, e.g. '4px'
  // 4. Motion
  'dur-fast': string; 'dur-base': string; 'dur-slow': string;
  'ease-standard': string; 'ease-emphasized': string; 'ease-enter': string;
}
export interface ThemePack {
  id: ThemeId; label: string;
  light: ThemeTokens; dark: ThemeTokens;
  iconSet: 'soft' | 'rounded' | 'pixel' | 'ink';   // icons/ picks a set by this
  nativeMaterial: 'vibrancy' | 'none';             // hint for PlatformBridge.setWindowMaterial
}
```
Material You's `light`/`dark` are the output of `m3-palette.ts: tokensFromSeed(seed: string, mode: Mode): ThemeTokens` with default seed `#6750A4`.

## Files
```
packages/themes/src/contract.ts      ThemeTokens, ThemePack, TOKEN_KEYS (readonly array of all keys)
packages/themes/src/m3-palette.ts    tokensFromSeed() via @material/material-color-utilities (SchemeTonalSpot / Expressive)
packages/themes/src/registry.ts      THEMES record, getTokens(id, mode, seed?), applyTheme(root: HTMLElement, id, mode, seed?)
                                     → sets data-theme/data-mode and `--<key>` custom properties; editor invariants come from base.css
packages/themes/src/contrast.ts      relativeLuminance, contrastRatio(fg, bg) for #rrggbb
packages/themes/src/packs/<id>.ts    one ThemePack (material-you uses tokensFromSeed)
packages/themes/src/packs/<id>.css   flourishes only, scoped to [data-theme="<id>"]: pseudo-element edges, grain, stepped borders, keyframes
packages/themes/src/base.css         layout-agnostic base: editor measure 68ch–74ch, line-height 1.65, phone gutters 16–20px,
                                     44px min touch target on (pointer: coarse), :focus-visible ring, prefers-reduced-motion overrides
packages/themes/src/icons/           4 sets × same icon names (today, board, canvas, search, plus, pin, archive, trash, settings, sun, moon,
                                     check, sync, sync-off, capture, export, import, close, chevron) as React-free SVG strings
packages/themes/test/contrast.test.ts
```

## Invariants (tested in `contrast.test.ts`)
For every theme × mode, and Material You with seeds `#6750A4 #006A6A #B3261E #FFB300 #1B5E20`:
- `editor-fg` on `editor-bg` ≥ 4.5:1 · `editor-muted` on `editor-bg` ≥ 4.5:1 · `editor-link` on `editor-bg` ≥ 4.5:1
- `text-primary` on `surface-card` ≥ 4.5:1 · `text-on-accent` on `accent` ≥ 4.5:1 · `on-accent-container` on `accent-container` ≥ 4.5:1
- `focus-ring` on `surface-canvas` ≥ 3:1 (non-text, WCAG 1.4.11)
- `editor-bg`/`editor-fg` are opaque `#rrggbb`. `font-body` never names the pixel or display font.
- All `TOKEN_KEYS` are present and non-empty.

## Theme direction (from §7 — make them genuinely distinct)
| id | Surface | Type | Radius | Motion |
|---|---|---|---|---|
| loose-sheets | matte table `#E3E6EA/#0D0F12`, crisp paper sheets `#FFFFFF/#1B1F26`, `1px` hairlines, no shadows/blur/pills (Memo D1 default; reuses `iconSet: 'ink'`) | display & body: `"Literata Variable"`; UI: `"Commissioner Variable"` | 0 / 0 / 0 / 0 | opacity-only 140ms `ease` |
| liquid-glass | translucent `surface-card` (rgba), blur 20px saturate 180%, 1px specular top edge via `::before` gradient, soft ambient shadow; Linux blur cut to 8px via `[data-platform="linux"]` | `-apple-system, "Inter Variable", system-ui` | 10 / 18 / 24 / 999 (concentric) | `cubic-bezier(0.32, 0.72, 0, 1)` spring-ish, 180/280/420ms |
| material-you | tonal surfaces from the seed, NO shadows (`elevation-*: none`), tone-shifted containers | `"Plus Jakarta Sans Variable"` | 12 / 20 / 28 / 999 (squircle-ish) | M3 emphasized `cubic-bezier(0.2, 0, 0, 1)`, 150/300/500ms |
| pixel-art | stepped borders (box-shadow pixel steps), hard `4px 4px 0` shadow, dithered canvas via `pattern-overlay` (SVG data URI checker), warm handheld palette | display/badges: `"Silkscreen"`; UI: `"Space Mono"`/mono; body: `"JetBrains Mono Variable"` (readable mono) | 0 / 0 / 0 / 0 | no blur; `steps(3)` easing, 120/200/300ms |
| vector-art | paper `surface-canvas` with SVG grain (`feTurbulence` data URI), 2px ink outlines, offset solid shadow `3px 3px 0 <ink>`, duotone accents (riso pink + blue) | display: `"Fraunces Variable"` serif; UI/body: `"Space Grotesk Variable"` | 4 / 6 / 8 / 999 | crisp `cubic-bezier(0.2, 0.9, 0.1, 1)`, 120ms snap |

Fonts are bundled via `@fontsource-variable/*` / `@fontsource/*` (no remote fonts: offline + strict CSP). Fallback stacks always end in a generic family.
`prefers-reduced-motion: reduce` → all `dur-*` become `0ms` and easings `linear` (in base.css, all themes).
