import {
  TOKEN_KEYS,
  type Mode,
  type ThemeId,
  type ThemePack,
  type ThemeTokens,
} from './contract.js';
import { tokensFromSeed } from './m3-palette.js';
import { pack as liquidGlassPack } from './packs/liquid-glass.js';
import { pack as looseSheetsPack } from './packs/loose-sheets.js';
import { pack as materialYouPack } from './packs/material-you.js';
import { pack as pixelArtPack } from './packs/pixel-art.js';
import { pack as vectorArtPack } from './packs/vector-art.js';

export const THEME_IDS: readonly ThemeId[] = [
  'loose-sheets',
  'liquid-glass',
  'material-you',
  'pixel-art',
  'vector-art',
] as const;

export const THEMES: Record<ThemeId, ThemePack> = {
  'loose-sheets': looseSheetsPack,
  'liquid-glass': liquidGlassPack,
  'material-you': materialYouPack,
  'pixel-art': pixelArtPack,
  'vector-art': vectorArtPack,
};

export interface NoteColorPreset {
  readonly id: 'red' | 'green' | 'amber' | 'blue' | 'purple';
  readonly label: string;
  readonly hex: string;
  readonly cssVar: string;
}

export const NOTE_COLOR_PRESETS: readonly NoteColorPreset[] = [
  { id: 'red', label: 'Red', hex: '#cf222e', cssVar: 'var(--note-red)' },
  { id: 'green', label: 'Green', hex: '#2da44e', cssVar: 'var(--note-green)' },
  { id: 'amber', label: 'Amber', hex: '#bf8700', cssVar: 'var(--note-amber)' },
  { id: 'blue', label: 'Blue', hex: '#2f6feb', cssVar: 'var(--note-blue)' },
  { id: 'purple', label: 'Purple', hex: '#8250df', cssVar: 'var(--note-purple)' },
] as const;

const NOTE_COLOR_HEX_MAP: Readonly<Record<string, string>> = {
  '#cf222e': 'var(--note-red)',
  '#2da44e': 'var(--note-green)',
  '#bf8700': 'var(--note-amber)',
  '#2f6feb': 'var(--note-blue)',
  '#8250df': 'var(--note-purple)',
  '#6750a4': 'var(--note-purple)',
  '#006a6a': 'var(--note-green)',
  '#8c4f00': 'var(--note-amber)',
};

export function resolveNoteColor(hex: string): string;
export function resolveNoteColor(hex: string | undefined): string | undefined;
export function resolveNoteColor(hex: string | undefined): string | undefined {
  if (hex === undefined) {
    return undefined;
  }
  const normalized = hex.trim().toLowerCase();
  if (!normalized) {
    return hex;
  }
  return NOTE_COLOR_HEX_MAP[normalized] ?? hex;
}

export function getTokens(id: ThemeId, mode: Mode, seed?: string): ThemeTokens {
  if (id === 'material-you' && seed !== undefined) {
    return tokensFromSeed(seed, mode);
  }
  return THEMES[id][mode];
}

export function getPack(id: ThemeId): Omit<ThemePack, 'light' | 'dark'> {
  const pack = THEMES[id];
  return {
    id: pack.id,
    label: pack.label,
    iconSet: pack.iconSet,
    nativeMaterial: pack.nativeMaterial,
  };
}

export function applyTheme(
  root: HTMLElement,
  id: ThemeId,
  mode: Mode,
  seed?: string,
): void {
  root.dataset.theme = id;
  root.dataset.mode = mode;
  const tokens = getTokens(id, mode, seed);
  for (const key of TOKEN_KEYS) {
    root.style.setProperty(`--${key}`, tokens[key]);
  }
}
