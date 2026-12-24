import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  NOTE_COLOR_PRESETS,
  TOKEN_KEYS,
  applyTheme,
  contrastRatio,
  getPack,
  getTokens,
  parseHex,
  resolveNoteColor,
  tokensFromSeed,
  THEME_IDS,
  type Mode,
  type ThemeTokens,
} from '../src/index.js';

const OPAQUE_HEX_RE = /^#[0-9a-fA-F]{6}$/;
const MODES: readonly Mode[] = ['light', 'dark'];
const MATERIAL_SEEDS = ['#6750A4', '#006A6A', '#B3261E', '#FFB300', '#1B5E20'] as const;

function resolveSurfaceColor(color: string, backdropHex: string): string {
  if (color.startsWith('#')) {
    return color;
  }
  const match = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(color);
  if (!match) {
    throw new Error(`Unsupported surface colour format: ${color}`);
  }
  const fgR = Number(match[1]);
  const fgG = Number(match[2]);
  const fgB = Number(match[3]);
  const alpha = match[4] !== undefined ? Number(match[4]) : 1;
  const [bgR, bgG, bgB] = parseHex(backdropHex);
  const r = Math.round(fgR * alpha + bgR * (1 - alpha));
  const g = Math.round(fgG * alpha + bgG * (1 - alpha));
  const b = Math.round(fgB * alpha + bgB * (1 - alpha));
  const toHex = (n: number): string => n.toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function assertThemeInvariants(tokens: ThemeTokens, label: string): void {
  for (const key of TOKEN_KEYS) {
    expect(tokens[key], `${label}: missing or empty token ${key}`).toBeTypeOf('string');
    expect(tokens[key].trim().length, `${label}: empty token ${key}`).toBeGreaterThan(0);
  }

  expect(tokens['editor-bg'], `${label}: editor-bg must be opaque #rrggbb`).toMatch(OPAQUE_HEX_RE);
  expect(tokens['editor-fg'], `${label}: editor-fg must be opaque #rrggbb`).toMatch(OPAQUE_HEX_RE);
  expect(tokens['editor-muted'], `${label}: editor-muted must be opaque #rrggbb`).toMatch(OPAQUE_HEX_RE);
  expect(tokens['editor-link'], `${label}: editor-link must be opaque #rrggbb`).toMatch(OPAQUE_HEX_RE);

  expect(tokens['font-body'].toLowerCase(), `${label}: font-body must not use Silkscreen`).not.toContain('silkscreen');
  expect(tokens['font-body'].toLowerCase(), `${label}: font-body must not use Fraunces`).not.toContain('fraunces');

  expect(contrastRatio(tokens['editor-fg'], tokens['editor-bg']), `${label}: editor-fg on editor-bg`).toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio(tokens['editor-muted'], tokens['editor-bg']), `${label}: editor-muted on editor-bg`).toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio(tokens['editor-link'], tokens['editor-bg']), `${label}: editor-link on editor-bg`).toBeGreaterThanOrEqual(4.5);

  const cardBg = resolveSurfaceColor(tokens['surface-card'], tokens['surface-canvas']);
  expect(contrastRatio(tokens['text-primary'], cardBg), `${label}: text-primary on surface-card`).toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio(tokens['text-on-accent'], tokens['accent']), `${label}: text-on-accent on accent`).toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio(tokens['on-accent-container'], tokens['accent-container']), `${label}: on-accent-container on accent-container`).toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio(tokens['focus-ring'], tokens['surface-canvas']), `${label}: focus-ring on surface-canvas`).toBeGreaterThanOrEqual(3.0);
}

describe('contrast helpers', () => {
  it('parses valid #rgb and #rrggbb hex strings', () => {
    expect(parseHex('#000')).toEqual([0, 0, 0]);
    expect(parseHex('#fff')).toEqual([255, 255, 255]);
    expect(parseHex('#AbC')).toEqual([170, 187, 204]);
    expect(parseHex('#6750A4')).toEqual([103, 80, 164]);
  });

  it('throws on invalid hex strings', () => {
    for (const invalid of ['', '000', '#12', '#1234', '#12345', '#1234567', '#12345678', '#ggg', 'rgb(0,0,0)']) {
      expect(() => parseHex(invalid)).toThrow();
    }
  });

  it('computes WCAG contrast ratios accurately', () => {
    expect(contrastRatio('#000', '#fff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#fff', '#000')).toBeCloseTo(21, 5);
    expect(contrastRatio('#777', '#fff')).toBeCloseTo(4.48, 2);
  });
});

describe('theme contract invariants', () => {
  it('has unique TOKEN_KEYS covering all ThemeTokens keys', () => {
    expect(new Set(TOKEN_KEYS).size).toBe(TOKEN_KEYS.length);
    expect(TOKEN_KEYS.length).toBe(45);
  });

  for (const id of THEME_IDS) {
    for (const mode of MODES) {
      it(`${id} (${mode}) satisfies all contrast and token invariants`, () => {
        const tokens = getTokens(id, mode);
        assertThemeInvariants(tokens, `${id}:${mode}`);
      });
    }
  }

  for (const seed of MATERIAL_SEEDS) {
    for (const mode of MODES) {
      it(`material-you (${mode}) with seed ${seed} satisfies all invariants`, () => {
        const tokens = tokensFromSeed(seed, mode);
        assertThemeInvariants(tokens, `material-you:${seed}:${mode}`);
      });
    }
  }
});

describe('theme registry', () => {
  it('getPack returns metadata without light/dark tokens', () => {
    for (const id of THEME_IDS) {
      const meta = getPack(id);
      expect(meta.id).toBe(id);
      expect(meta.label.length).toBeGreaterThan(0);
      expect('light' in meta).toBe(false);
      expect('dark' in meta).toBe(false);
    }
  });

  it('applyTheme sets data attributes and CSS custom properties for all TOKEN_KEYS', () => {
    const props = new Map<string, string>();
    const mockRoot = {
      dataset: {} as DOMStringMap,
      style: {
        setProperty(name: string, value: string): void {
          props.set(name, value);
        },
      },
    } as unknown as HTMLElement;

    applyTheme(mockRoot, 'material-you', 'dark', '#006A6A');

    expect(mockRoot.dataset.theme).toBe('material-you');
    expect(mockRoot.dataset.mode).toBe('dark');
    expect(props.size).toBe(TOKEN_KEYS.length);
    const expected = getTokens('material-you', 'dark', '#006A6A');
    for (const key of TOKEN_KEYS) {
      expect(props.get(`--${key}`)).toBe(expected[key]);
    }
  });

  it('lists 5 themes with loose-sheets first', () => {
    expect(THEME_IDS).toEqual([
      'loose-sheets',
      'liquid-glass',
      'material-you',
      'pixel-art',
      'vector-art',
    ]);
    expect(getPack('loose-sheets').label).toBe('Loose Sheets');
  });
});

function parseBaseNoteColors(blockName: ':root' | "[data-mode='dark']"): Record<string, string> {
  const here = dirname(fileURLToPath(import.meta.url));
  const baseCss = readFileSync(resolve(here, '../src/base.css'), 'utf8');
  const escaped = blockName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const blockMatch = new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\}`).exec(baseCss);
  if (!blockMatch?.[1]) {
    throw new Error(`Could not find ${blockName} block in base.css`);
  }
  const colors: Record<string, string> = {};
  for (const match of blockMatch[1].matchAll(/--(note-(?:red|green|amber|blue|purple)):\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    if (match[1] && match[2]) {
      colors[match[1]] = match[2];
    }
  }
  return colors;
}

describe('note colour contrast and resolution', () => {
  it('all 5 note colours meet >= 3:1 contrast on table and sheet in light and dark modes', () => {
    const lightColors = parseBaseNoteColors(':root');
    const darkColors = parseBaseNoteColors("[data-mode='dark']");

    for (const mode of MODES) {
      const palette = mode === 'light' ? lightColors : darkColors;
      const tokens = getTokens('loose-sheets', mode);
      const sheetBg = resolveSurfaceColor(tokens['surface-card'], tokens['surface-canvas']);
      const tableBg = tokens['surface-canvas'];

      for (const preset of NOTE_COLOR_PRESETS) {
        const varName = `note-${preset.id}`;
        const hex = palette[varName];
        expect(hex, `missing --${varName} in ${mode} base.css`).toMatch(OPAQUE_HEX_RE);
        expect(contrastRatio(hex!, tableBg), `${mode} ${varName} on table`).toBeGreaterThanOrEqual(3.0);
        expect(contrastRatio(hex!, sheetBg), `${mode} ${varName} on sheet`).toBeGreaterThanOrEqual(3.0);
      }
    }
  });

  it('resolveNoteColor normalizes case and whitespace, maps seed hexes, and preserves unknown hexes', () => {
    expect(NOTE_COLOR_PRESETS).toHaveLength(5);

    expect(resolveNoteColor('#cf222e')).toBe('var(--note-red)');
    expect(resolveNoteColor('#CF222E')).toBe('var(--note-red)');
    expect(resolveNoteColor('  #2DA44E  ')).toBe('var(--note-green)');
    expect(resolveNoteColor('#BF8700')).toBe('var(--note-amber)');
    expect(resolveNoteColor('#2f6feb')).toBe('var(--note-blue)');
    expect(resolveNoteColor('#8250DF')).toBe('var(--note-purple)');

    // Seed hex aliases
    expect(resolveNoteColor('#6750A4')).toBe('var(--note-purple)');
    expect(resolveNoteColor('#006A6A')).toBe('var(--note-green)');
    expect(resolveNoteColor('#8C4F00')).toBe('var(--note-amber)');

    // Unknown hex & undefined
    expect(resolveNoteColor('#123456')).toBe('#123456');
    expect(resolveNoteColor(undefined)).toBeUndefined();
  });
});
