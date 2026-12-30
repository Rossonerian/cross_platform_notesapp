export type ThemeId = 'loose-sheets' | 'liquid-glass' | 'material-you' | 'pixel-art' | 'vector-art';

export type Mode = 'light' | 'dark';

export interface ThemeTokens {
  // 1. Surface & material
  'surface-canvas': string;
  'surface-card': string;
  'surface-raised': string;
  'surface-overlay': string;
  'border-subtle': string;
  'border-strong': string;
  'material-blur': string;
  'material-saturate': string;
  'elevation-1': string;
  'elevation-2': string;
  'pattern-overlay': string;
  // Text (chrome)
  'text-primary': string;
  'text-secondary': string;
  'text-on-accent': string;
  // Protected editor canvas (§7.2) — MUST be opaque solid colours (#rrggbb)
  'editor-bg': string;
  'editor-fg': string;
  'editor-muted': string;
  'editor-link': string;
  'editor-code-bg': string;
  'editor-selection': string;
  // 3. Accent & semantic
  'accent': string;
  'accent-strong': string;
  'accent-container': string;
  'on-accent-container': string;
  'focus-ring': string;
  'danger': string;
  'success': string;
  'warning': string;
  'tag-bg': string;
  'tag-fg': string;
  // 2. Typography & geometry
  'font-display': string;
  'font-ui': string;
  'font-body': string;
  'font-mono': string;
  'radius-sm': string;
  'radius-md': string;
  'radius-lg': string;
  'radius-pill': string;
  'space-unit': string;
  // 4. Motion
  'dur-fast': string;
  'dur-base': string;
  'dur-slow': string;
  'ease-standard': string;
  'ease-emphasized': string;
  'ease-enter': string;
}

export const TOKEN_KEYS: readonly (keyof ThemeTokens)[] = [
  'surface-canvas',
  'surface-card',
  'surface-raised',
  'surface-overlay',
  'border-subtle',
  'border-strong',
  'material-blur',
  'material-saturate',
  'elevation-1',
  'elevation-2',
  'pattern-overlay',
  'text-primary',
  'text-secondary',
  'text-on-accent',
  'editor-bg',
  'editor-fg',
  'editor-muted',
  'editor-link',
  'editor-code-bg',
  'editor-selection',
  'accent',
  'accent-strong',
  'accent-container',
  'on-accent-container',
  'focus-ring',
  'danger',
  'success',
  'warning',
  'tag-bg',
  'tag-fg',
  'font-display',
  'font-ui',
  'font-body',
  'font-mono',
  'radius-sm',
  'radius-md',
  'radius-lg',
  'radius-pill',
  'space-unit',
  'dur-fast',
  'dur-base',
  'dur-slow',
  'ease-standard',
  'ease-emphasized',
  'ease-enter',
] as const;

export interface ThemePack {
  id: ThemeId;
  label: string;
  light: ThemeTokens;
  dark: ThemeTokens;
  iconSet: 'soft' | 'rounded' | 'pixel' | 'ink';
  nativeMaterial: 'vibrancy' | 'none';
}
