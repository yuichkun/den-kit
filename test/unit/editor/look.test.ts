// den-kit's own screens take every color from the themes' tokens (src/editor/tokens.css,
// docs/design-system.md): no other style of the editor names a color or fixes the letter
// case, every theme sets the same tokens, text is readable on den-kit's surfaces and on
// modules, and only the tokens and theme.ts know which theme is on.
import { describe, expect, it } from 'vite-plus/test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MARK_COLORS } from '../../../src/ai/sketch.ts';
import { THEMES } from '../../../src/editor/theme.ts';

const editor = fileURLToPath(new URL('../../../src/editor', import.meta.url));
const COLOR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/gi;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

/** The editor's styles: each .css file whole, each .vue file's style blocks; the tokens aside. */
function styles(): Array<{ file: string; css: string }> {
  return files(editor).flatMap(path => {
    const text = readFileSync(path, 'utf8');
    const file = relative(editor, path);
    if (path.endsWith('.css')) return file === 'tokens.css' ? [] : [{ file, css: text }];
    if (!path.endsWith('.vue')) return [];
    return [...text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map(m => ({
      file,
      css: m[1]!,
    }));
  });
}

/** Each theme's block in tokens.css: its id and the tokens it sets, with their values. */
function themeBlocks(): Map<string, Map<string, string>> {
  const css = readFileSync(join(editor, 'tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const blocks = new Map<string, Map<string, string>>();
  for (const m of css.matchAll(/\[data-theme='([a-z-]+)'\]\s*\{([^}]*)\}/g))
    blocks.set(
      m[1]!,
      new Map([...m[2]!.matchAll(/^\s*--([a-z0-9-]+):\s*([^;]+);/gm)].map(t => [t[1]!, t[2]!])),
    );
  return blocks;
}

/** A token's color in a theme, following var() to the hex value. */
function hex(tokens: Map<string, string>, name: string): string {
  const value = tokens.get(name) ?? '';
  const ref = /^var\(--([a-z0-9-]+)\)$/.exec(value);
  return ref ? hex(tokens, ref[1]!) : value;
}

/** The declarations of each rule of a stylesheet, by selector (a list of selectors split). */
function rules(css: string): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const decls = new Map(
      m[2]!
        .split(';')
        .map(d => d.trim())
        .filter(d => d.includes(':'))
        .map(d => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()]),
    );
    for (const sel of m[1]!.split(',').map(s => s.trim().replace(/\s+/g, ' ')))
      out.set(sel, new Map([...(out.get(sel) ?? []), ...decls]));
  }
  return out;
}

type Rgba = [number, number, number, number];

/** The arguments of a CSS function, split at its top-level commas. */
function args(inner: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === '(') depth++;
    else if (inner[i] === ')') depth--;
    else if (inner[i] === ',' && depth === 0) {
      parts.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }
  return [...parts, inner.slice(start).trim()];
}

/** A CSS value: var() through `vars`, a percentage, or a color from #hex, transparent or color-mix(in srgb). */
function evaluate(value: string, vars: Map<string, string>): Rgba | number {
  const v = value.trim();
  const call = /^([a-z-]+)\(([\s\S]*)\)$/.exec(v);
  if (call?.[1] === 'var') {
    const [name, fallback] = args(call[2]!);
    const found = vars.get(name!.slice(2));
    if (found !== undefined) return evaluate(found, vars);
    if (fallback !== undefined) return evaluate(fallback, vars);
    throw new Error(`${name} is not set`);
  }
  if (call?.[1] === 'color-mix') {
    const [space, a, b] = args(call[2]!);
    if (space !== 'in srgb') throw new Error(`color-mix ${space}`);
    const part = (arg: string) => {
      const m = /^([\s\S]*?)\s+((?:var\([^)]*\))|[\d.]+%)$/.exec(arg);
      return m
        ? { color: evaluate(m[1]!, vars) as Rgba, p: (evaluate(m[2]!, vars) as number) / 100 }
        : { color: evaluate(arg, vars) as Rgba, p: undefined };
    };
    const x = part(a!);
    const y = part(b!);
    const px = x.p ?? 1 - (y.p ?? 0.5);
    const py = 1 - px;
    const alpha = x.color[3] * px + y.color[3] * py;
    const mix = [0, 1, 2].map(i =>
      alpha ? (x.color[i]! * x.color[3] * px + y.color[i]! * y.color[3] * py) / alpha : 0,
    );
    return [mix[0]!, mix[1]!, mix[2]!, alpha];
  }
  if (v === 'transparent') return [0, 0, 0, 0];
  if (/^[\d.]+%$/.test(v)) return parseFloat(v);
  const hex = /^#([0-9a-f]{6})$/i.exec(v);
  if (hex) return [0, 2, 4].map(i => parseInt(hex[1]!.slice(i, i + 2), 16)).concat(1) as Rgba;
  throw new Error(`cannot read ${v}`);
}

/** A color over an opaque background. */
const over = (fg: Rgba, bg: Rgba): string =>
  '#' +
  [0, 1, 2]
    .map(i => Math.round(fg[i]! * fg[3] + bg[i]! * (1 - fg[3])))
    .map(c => c.toString(16).padStart(2, '0'))
    .join('');

/** WCAG contrast ratio of two #rrggbb colors. */
function contrast(a: string, b: string): number {
  const lum = (c: string) => {
    const [r, g, bl] = [1, 3, 5]
      .map(i => parseInt(c.slice(i, i + 2), 16) / 255)
      .map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

describe("den-kit's own look", () => {
  it('every color of the editor comes from the tokens', () => {
    const named = styles().flatMap(({ file, css }) =>
      [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(COLOR)].map(m => `${file}: ${m[0]}`),
    );
    expect(named).toEqual([]);
  });

  it("every rounded corner is one of the theme's radii", () => {
    const fixed = styles().flatMap(({ file, css }) =>
      [...css.matchAll(/border(?:-[a-z]+)*-radius:\s*([^;]*\d+(?:\.\d+)?(?:px|r?em)[^;]*);/g)].map(
        m => `${file}: ${m[1]}`,
      ),
    );
    expect(fixed).toEqual([]);
  });

  it('the tokens hold the themes theme.ts names, and no others', () => {
    expect([...themeBlocks().keys()]).toEqual(THEMES.map(t => t.id));
  });

  it("letter case comes from the theme's case-control, or stays as written", () => {
    const fixed = styles().flatMap(({ file, css }) =>
      [...css.matchAll(/text-transform:\s*([^;]+);/g)]
        .map(m => m[1]!.trim())
        .filter(v => v !== 'var(--case-control)' && v !== 'none')
        .map(v => `${file}: ${v}`),
    );
    expect(fixed).toEqual([]);
  });

  it('every theme sets the same tokens', () => {
    const [first, ...rest] = [...themeBlocks()].map(([id, t]) => ({
      id,
      tokens: [...t.keys()].sort(),
    }));
    expect(first!.tokens.length).toBeGreaterThan(0);
    for (const { id, tokens } of rest)
      expect({ id, tokens }).toEqual({ id, tokens: first!.tokens });
  });

  it('a token in a list of shadows is a shadow in every theme, never none', () => {
    // `none` inside a list makes the whole box-shadow invalid, and the browser drops it.
    const listed = new Set(
      styles().flatMap(({ css }) =>
        [...css.matchAll(/box-shadow:\s*([^;]+);/g)]
          .filter(m => m[1]!.includes(','))
          .flatMap(m => [...m[1]!.matchAll(/var\(--([a-z0-9-]+)/g)].map(v => v[1]!)),
      ),
    );
    expect(listed.size).toBeGreaterThan(0);
    const none = [...themeBlocks()].flatMap(([id, tokens]) =>
      [...listed].filter(t => tokens.get(t)?.trim() === 'none').map(t => `${id}: ${t}`),
    );
    expect(none).toEqual([]);
  });

  it('text is readable on every surface in every theme (4.5:1)', () => {
    const text = [
      'text-primary',
      'text-muted',
      'accent-text',
      'state-ok',
      'state-warn',
      'state-danger',
    ];
    const surfaces = ['app-canvas', 'app-chrome', 'app-card', 'app-field'];
    const pairs: Array<[string, string]> = [
      ...text.flatMap(t => surfaces.map(s => [t, s] as [string, string])),
      ['text-on-ink', 'ink'],
      ['text-on-accent', 'accent'],
      ...[1, 2, 3, 4].map(n => ['text-on-lane', `lane-${n}`] as [string, string]),
    ];
    const low = [...themeBlocks()].flatMap(([id, tokens]) =>
      pairs
        .map(([fg, bg]) => ({ fg, bg, ratio: contrast(hex(tokens, fg), hex(tokens, bg)) }))
        .filter(p => !(p.ratio >= 4.5))
        .map(p => `${id}: ${p.fg} on ${p.bg} ${p.ratio.toFixed(2)}`),
    );
    expect(low).toEqual([]);
  });

  it('every sketch text color is readable against its outline in every theme (4.5:1)', () => {
    for (const [id, tokens] of themeBlocks()) {
      const halo = hex(tokens, 'note-halo');
      for (const color of MARK_COLORS)
        expect(contrast(color, halo), `${id}: ${color} on note-halo`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('text on a module is readable in every theme, for every type (4.5:1)', () => {
    // A module is filled with its type's color or the theme's module body (KitNode.vue, the
    // .cat-* classes in style.css). These rules of KitNode.vue and GridKnob.vue set the color
    // of text on its face, or on a solid background of their own. (Controls tinted with the
    // module's ink, .tgl, .seg button.on and .code, are not checked.)
    const vueStyles = (file: string) =>
      [...readFileSync(join(editor, file), 'utf8').matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)]
        .map(m => m[1]!)
        .join('\n');
    const node = rules(`${vueStyles('KitNode.vue')}\n${vueStyles('GridKnob.vue')}`);
    const shared = rules(readFileSync(join(editor, 'style.css'), 'utf8'));
    const text = [
      '.mod',
      '.title',
      '.title::before',
      '.modarrow',
      '.count',
      '.partmark',
      '.plabel',
      '.precord',
      '.seg button',
      '.voicetext',
      '.readout',
      '.soft',
      '.tgl.on',
      '.more',
      '.contents',
      '.partinfo',
      '.missing',
      '.load',
      '.label',
      '.label.live',
    ];
    const rows = ['.ins .port', ...[2, 3, 4].map(n => `.ins .port:nth-child(4n + ${n})`)];
    const groups = [...shared.keys()].filter(s => /^\.cat-[a-z]+$/.test(s));
    expect(groups.length).toBeGreaterThan(0);
    const named = (decls: Map<string, string>) =>
      [...decls].filter(([k]) => k.startsWith('--')).map(([k, v]) => [k.slice(2), v] as const);
    const low = [...themeBlocks()].flatMap(([id, tokens]) =>
      groups.flatMap(group => {
        const vars = new Map([
          ...tokens,
          ...named(shared.get(group)!),
          ...named(node.get('.mod')!),
        ]);
        const fill = over(evaluate('var(--mod-fill)', vars) as Rgba, [0, 0, 0, 1]);
        const rgb = (c: string) => evaluate(c, vars) as Rgba;
        return text.flatMap(sel => {
          const decls = node.get(sel) ?? new Map<string, string>();
          const color = decls.get('color');
          if (!color) throw new Error(`${sel} sets no color`);
          const background = decls.get('background');
          const bg = background ? over(rgb(background), rgb(fill)) : fill;
          return (sel === '.plabel' ? rows : ['']).flatMap(row => {
            const rowC = row && node.get(row)?.get('--row-c');
            const at = new Map(vars);
            if (rowC) at.set('row-c', rowC);
            const ratio = contrast(over(evaluate(color, at) as Rgba, rgb(bg)), bg);
            return ratio >= 4.5
              ? []
              : [`${id} ${group}: ${sel}${row ? ` (${row})` : ''} ${ratio.toFixed(2)}`];
          });
        });
      }),
    );
    expect(low).toEqual([]);
  });

  it('nothing else in the editor asks which theme is on', () => {
    const ids = new RegExp(`data-theme|'(?:${THEMES.map(t => t.id).join('|')})'`);
    const asking = files(editor)
      .map(path => relative(editor, path))
      .filter(file => file !== 'tokens.css' && file !== 'theme.ts')
      .filter(file => ids.test(readFileSync(join(editor, file), 'utf8')));
    expect(asking).toEqual([]);
  });
});
