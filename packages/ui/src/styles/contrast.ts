// WCAG 2.1 contrast math and a tiny resolver for tokens.css. Pure functions, used by the contrast test.

export type Scheme = 'light' | 'dark';
export type Rgb = readonly [number, number, number];

export function parseHex(hex: string): Rgb {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m?.[1]) throw new Error(`not a 6-digit hex color: ${hex}`);
  const n = Number.parseInt(m[1], 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

function channel(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance([r, g, b]: Rgb): number {
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(a: Rgb, b: Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** `top` painted over `bottom` with the given opacity. */
export function blend(bottom: Rgb, top: Rgb, alpha: number): Rgb {
  const mix = (b: number, t: number) => Math.round(b * (1 - alpha) + t * alpha);
  return [mix(bottom[0], top[0]), mix(bottom[1], top[1]), mix(bottom[2], top[2])];
}

/** The rule blocks of a stylesheet without comments: selector and the custom properties declared in it. */
export function parseBlocks(
  css: string,
): { selector: string; declarations: Map<string, string> }[] {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(
    ([, selector = '', body = '']) => {
      const declarations = new Map<string, string>();
      // Split on ";" rather than lines: Prettier wraps long values over several lines.
      for (const part of body.split(';')) {
        const m = /^\s*(--[\w-]+)\s*:\s*([\s\S]+?)\s*$/.exec(part);
        if (m?.[1] && m[2]) declarations.set(m[1], m[2].replace(/\s+/g, ' '));
      }
      return { selector: selector.trim(), declarations };
    },
  );
}

/**
 * The custom properties declared in top-level blocks whose selector list starts with plain `:root`
 * (theme switches like `:root[data-theme]` only change color-scheme).
 */
export function parseRootTokens(css: string): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const { selector, declarations } of parseBlocks(css)) {
    if (!/^:root\s*(,|$)/.test(selector)) continue;
    for (const [name, value] of declarations) tokens.set(name, value);
  }
  if (tokens.size === 0) throw new Error('no :root block found');
  return tokens;
}

/** Resolves a token to a hex color for one color scheme. Supports hex, var() and light-dark(). */
export function resolveColor(tokens: Map<string, string>, name: string, scheme: Scheme): string {
  const raw = tokens.get(name);
  if (raw === undefined) throw new Error(`unknown token ${name}`);
  return resolveValue(tokens, raw, scheme);
}

function resolveValue(tokens: Map<string, string>, value: string, scheme: Scheme): string {
  const v = value.trim();
  if (v.startsWith('#')) return v.toLowerCase();
  const ref = /^var\((--[\w-]+)\)$/.exec(v);
  if (ref?.[1]) return resolveColor(tokens, ref[1], scheme);
  const ld = /^light-dark\((.+)\)$/.exec(v);
  if (ld?.[1]) {
    const [light, dark] = splitTopLevel(ld[1]);
    if (light === undefined || dark === undefined) throw new Error(`bad light-dark(): ${v}`);
    return resolveValue(tokens, scheme === 'light' ? light : dark, scheme);
  }
  throw new Error(`cannot resolve color value: ${v}`);
}

function splitTopLevel(args: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of args) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts.map((p) => p.trim());
}

/** Highest opacity of the black grain inside the `--texture-grain` data URI. */
export function grainOpacity(tokens: Map<string, string>): number {
  const uri = tokens.get('--texture-grain');
  const m = uri === undefined ? null : /opacity='([\d.]+)'/.exec(uri);
  if (!m?.[1]) throw new Error('--texture-grain has no opacity');
  return Number(m[1]);
}
