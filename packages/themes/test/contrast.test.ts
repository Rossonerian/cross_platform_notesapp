import { describe, expect, it } from 'vitest';
import {
  TOKEN_KEYS,
  applyTheme,
  contrastRatio,
  getPack,
  getTokens,
  parseHex,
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
});
