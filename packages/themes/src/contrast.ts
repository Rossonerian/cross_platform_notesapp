const SHORT_HEX_RE = /^#([0-9a-fA-F]{3})$/;
const FULL_HEX_RE = /^#([0-9a-fA-F]{6})$/;

/**
 * Parses a `#rgb` or `#rrggbb` hex colour string into `[r, g, b]` (0..255).
 * Throws an Error for any other format.
 */
export function parseHex(hex: string): [number, number, number] {
  const shortMatch = SHORT_HEX_RE.exec(hex);
  if (shortMatch !== null) {
    const digits = shortMatch[1]!;
    const r = Number.parseInt(digits[0]! + digits[0]!, 16);
    const g = Number.parseInt(digits[1]! + digits[1]!, 16);
    const b = Number.parseInt(digits[2]! + digits[2]!, 16);
    return [r, g, b];
  }

  const fullMatch = FULL_HEX_RE.exec(hex);
  if (fullMatch !== null) {
    const digits = fullMatch[1]!;
    const r = Number.parseInt(digits.slice(0, 2), 16);
    const g = Number.parseInt(digits.slice(2, 4), 16);
    const b = Number.parseInt(digits.slice(4, 6), 16);
    return [r, g, b];
  }

  throw new Error(`Invalid hex colour "${hex}": expected #rgb or #rrggbb`);
}

function linearizeChannel(channel255: number): number {
  const srgb = channel255 / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
}

/**
 * Computes WCAG 2.x relative luminance in the range `[0, 1]`.
 */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHex(hex);
  return (
    0.2126 * linearizeChannel(r) +
    0.7152 * linearizeChannel(g) +
    0.0722 * linearizeChannel(b)
  );
}

/**
 * Computes WCAG 2.x contrast ratio in the range `[1, 21]`.
 */
export function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}
