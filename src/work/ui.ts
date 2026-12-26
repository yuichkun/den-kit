// The plugin's own screen beyond the widget nodes: its look (colours, fonts,
// background, control skins, CSS), the decorations that live only on the plugin
// (text, shapes, images, SVG, LEDs, canvases, code parts), their stacking order and
// groups, and the assets (pictures, fonts) all of these use. Pure data and
// checks: ops.ts edits it, persistence.ts loads it, the plugin renderer draws it.
// Every value that reaches CSS passes a check here first (colours, numbers,
// asset references), and the look's CSS is written out again by css.ts, so a
// patch file or an AI edit cannot smuggle anything into the page.
import { cssUrls, scopedCss } from './css.ts';
import type { Catalog } from './catalog.ts';
import type { PatchDocument } from './schema.ts';
import {
  HASH,
  PART_NAME,
  WORK_LIMITS,
  isContent,
  shippedPath,
  type ContentFile,
  type FileSource,
  type WorkFile,
} from './files.ts';
import {
  CONTROL_KINDS,
  SKINS,
  skinDef,
  type ControlKind,
  type Skin,
  type SkinParamValue,
} from './skins.ts';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

// ---- colours and fonts --------------------------------------------------------------
export const COLOR_TOKENS = [
  'bg',
  'fg',
  'accent',
  'track',
  'knob',
  'pointer',
  'muted',
  'glow',
] as const;
export type ColorToken = (typeof COLOR_TOKENS)[number];
export const FONT_TOKENS = ['font', 'labelFont', 'valueFont'] as const;
export type FontToken = (typeof FONT_TOKENS)[number];
export type TokenName = ColorToken | FontToken;
export const TOKEN_DOC: Readonly<Record<TokenName, string>> = {
  bg: 'Background of the plugin.',
  fg: 'Text and marks.',
  accent: 'Values, lit things, the main colour.',
  track: 'Tracks, slots, pads, screens.',
  knob: 'Knob caps and fader caps.',
  pointer: 'Knob pointers and fader lines.',
  muted: 'Secondary text.',
  glow: 'Glows and halos.',
  font: 'Text in general.',
  labelFont: 'Control labels.',
  valueFont: 'Value readouts.',
};
/** The CSS custom property a token is published as (inherited into every control). */
export const tokenVar = (t: TokenName) => `--dk-${t.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`;

const NAMED_COLORS = new Set(
  'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen transparent'.split(
    ' ',
  ),
);
const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const FUNC = /^(?:rgba?|hsla?)\([0-9.,%\s/deg+-]{1,64}\)$/i;
/** A token name, a hex colour, rgb()/hsl() with plain numbers, or a CSS colour name. */
export function isColor(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    v.length <= 80 &&
    ((COLOR_TOKENS as readonly string[]).includes(v) ||
      HEX.test(v) ||
      FUNC.test(v) ||
      NAMED_COLORS.has(v.toLowerCase()))
  );
}
export const cssColor = (c: string) =>
  (COLOR_TOKENS as readonly string[]).includes(c) ? `var(${tokenVar(c as ColorToken)})` : c;

/** Built-in fonts: OFL fonts bundled with den-kit, plus system stacks. A font asset can be used by its id too. */
export const FONTS: Readonly<Record<string, { title: string; stack: string; doc: string }>> = {
  lato: { title: 'Lato', stack: 'Lato, system-ui, sans-serif', doc: 'Plain, clean sans.' },
  system: {
    title: 'System',
    stack: 'system-ui, -apple-system, "Segoe UI", sans-serif',
    doc: "The computer's own sans.",
  },
  serif: { title: 'Serif', stack: 'Georgia, "Times New Roman", serif', doc: 'Book serif.' },
  mono: {
    title: 'Mono',
    stack: 'ui-monospace, Menlo, Consolas, monospace',
    doc: "The computer's monospace.",
  },
  caveat: { title: 'Caveat', stack: '"Caveat", cursive', doc: 'Handwriting, a quick pen.' },
  kalam: { title: 'Kalam', stack: '"Kalam", cursive', doc: 'Handwriting, a felt marker.' },
  'jetbrains-mono': {
    title: 'JetBrains Mono',
    stack: '"JetBrains Mono", ui-monospace, monospace',
    doc: 'Technical monospace.',
  },
  'share-tech-mono': {
    title: 'Share Tech Mono',
    stack: '"Share Tech Mono", ui-monospace, monospace',
    doc: 'Instrument readout monospace.',
  },
  oswald: {
    title: 'Oswald',
    stack: '"Oswald", "Arial Narrow", sans-serif',
    doc: 'Condensed sans for bold labels.',
  },
  'bebas-neue': {
    title: 'Bebas Neue',
    stack: '"Bebas Neue", "Arial Narrow", sans-serif',
    doc: 'Tall all-caps display.',
  },
  cinzel: {
    title: 'Cinzel',
    stack: '"Cinzel", Georgia, serif',
    doc: 'Engraved classical capitals.',
  },
  'playfair-display': {
    title: 'Playfair Display',
    stack: '"Playfair Display", Georgia, serif',
    doc: 'High-contrast elegant serif.',
  },
  fredoka: {
    title: 'Fredoka',
    stack: '"Fredoka", system-ui, sans-serif',
    doc: 'Round and friendly.',
  },
  'baloo-2': {
    title: 'Baloo 2',
    stack: '"Baloo 2", system-ui, sans-serif',
    doc: 'Chunky and playful.',
  },
  orbitron: {
    title: 'Orbitron',
    stack: '"Orbitron", system-ui, sans-serif',
    doc: 'Geometric sci-fi.',
  },
  monoton: {
    title: 'Monoton',
    stack: '"Monoton", system-ui, sans-serif',
    doc: 'Multi-line neon capitals (headlines only).',
  },
  michroma: {
    title: 'Michroma',
    stack: '"Michroma", system-ui, sans-serif',
    doc: 'Wide 1970s technical.',
  },
  'courier-prime': {
    title: 'Courier Prime',
    stack: '"Courier Prime", "Courier New", monospace',
    doc: 'Typewriter.',
  },
  'saira-stencil-one': {
    title: 'Saira Stencil',
    stack: '"Saira Stencil One", system-ui, sans-serif',
    doc: 'Industrial stencil.',
  },
};
/** CSS font-family for a font reference (token, built-in font, or font asset). */
export function fontStack(font: string | undefined): string {
  if (!font) return `var(${tokenVar('font')})`;
  if ((FONT_TOKENS as readonly string[]).includes(font))
    return `var(${tokenVar(font as FontToken)})`;
  if (FONTS[font]) return FONTS[font]!.stack;
  return `"${assetFontFamily(font)}", system-ui, sans-serif`;
}
/**
 * The family a font asset is shown by: its path with every character but lower-case letters, digits and `-`
 * written as `_`, the character's code in hex, and `_`, so two paths never share a family (the page matches
 * families without regard to case, so capitals are written by their code too). Its prefix keeps it apart from
 * the second family of assetFontFamilies.
 */
export const assetFontFamily = (path: string) =>
  `dk-font-${path.replace(/[^a-z0-9-]/g, c => `_${c.charCodeAt(0).toString(16)}_`)}`;
/**
 * Every family a font asset is registered under: assetFontFamily, and the path with every character but letters,
 * digits and `-` as `_`, which plugin CSS may name. Paths that differ only in those characters or in case share
 * the second, so den-kit's own screens name a font by the first.
 */
export const assetFontFamilies = (path: string) => [
  assetFontFamily(path),
  `dk-asset-${path.replace(/[^A-Za-z0-9-]/g, '_')}`,
];

// ---- assets -----------------------------------------------------------------------------
export const IMAGE_MIMES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/svg+xml',
] as const;
export const FONT_MIMES = ['font/woff2', 'font/woff', 'font/ttf', 'font/otf'] as const;
/** An asset is referred to by its path in the work's files: `assets/` and plain names. */
export const ASSET_PATH =
  /^assets\/[A-Za-z0-9_@.][A-Za-z0-9_.@+ -]*(?:\/[A-Za-z0-9_@.][A-Za-z0-9_.@+ -]*)*$/;
export const isAssetPath = (v: unknown): v is string =>
  typeof v === 'string' && ASSET_PATH.test(v) && !v.split('/').includes('..') && v.length <= 200;
export const MAX_ASSET_BYTES = WORK_LIMITS.fileBytes;
export type AssetSource = FileSource;
/** An asset as den-kit's screens and tools see it: a file under `assets/` with what it is. */
export interface AssetMeta {
  /** Its path in the work's files. */
  id: string;
  /** Its file name. */
  name: string;
  /** Its media type. */
  mime: string;
  bytes: number;
  width?: number;
  height?: number;
  /** The SHA-256 of its contents (absent for files shipped with den-kit). */
  hash?: string;
  /** Shipped with den-kit (served at this path). */
  url?: string;
  /** Where it came from and under which licence. */
  source?: AssetSource;
}
const ASSET_VIEWS = new WeakMap<object, Record<string, AssetMeta>>();
/** The work's assets (its files under `assets/`), by path. */
export function assetsOf(files: Readonly<Record<string, WorkFile>>): Record<string, AssetMeta> {
  const known = ASSET_VIEWS.get(files);
  if (known) return known;
  const out: Record<string, AssetMeta> = {};
  for (const [path, file] of Object.entries(files)) {
    if (!path.startsWith('assets/') || !isContent(file)) continue;
    out[path] = {
      id: path,
      name: path.split('/').at(-1)!,
      mime: file.type,
      bytes: file.bytes,
      ...(file.width ? { width: file.width } : {}),
      ...(file.height ? { height: file.height } : {}),
      ...(file.hash ? { hash: file.hash } : {}),
      ...(file.url ? { url: file.url } : {}),
      ...(file.source ? { source: file.source } : {}),
    };
  }
  ASSET_VIEWS.set(files, out);
  return out;
}
/** The file an asset is in the work's files. */
export function assetFile(asset: AssetMeta): ContentFile {
  return {
    ...(asset.hash ? { hash: asset.hash } : {}),
    bytes: asset.bytes,
    type: asset.mime,
    ...(asset.width ? { width: asset.width } : {}),
    ...(asset.height ? { height: asset.height } : {}),
    ...(asset.url ? { url: asset.url } : {}),
    ...(asset.source ? { source: asset.source } : {}),
  } as ContentFile;
}
/** What an asset's contents are: their hash, or where den-kit ships the file. */
export const assetSource = (asset: AssetMeta) => asset.hash ?? asset.url ?? '';
export const isImageAsset = (a: AssetMeta | undefined) =>
  !!a && (IMAGE_MIMES as readonly string[]).includes(a.mime);
export const isFontAsset = (a: AssetMeta | undefined) =>
  !!a && (FONT_MIMES as readonly string[]).includes(a.mime);

// ---- fills, styles, text --------------------------------------------------------------
export const BLEND_MODES = [
  'normal',
  'multiply',
  'screen',
  'overlay',
  'soft-light',
  'hard-light',
  'lighten',
  'darken',
  'color-dodge',
  'color-burn',
  'difference',
  'luminosity',
] as const;
export type BlendMode = (typeof BLEND_MODES)[number];
export interface Stop {
  color: string;
  at: number;
}
interface FillCommon {
  opacity?: number;
  blend?: BlendMode;
}
export type Fill = FillCommon &
  (
    | { kind: 'color'; color: string }
    | { kind: 'linear'; angle: number; stops: Stop[] }
    | { kind: 'radial'; x: number; y: number; stops: Stop[] }
    | { kind: 'image'; asset: string; fit: 'cover' | 'contain' | 'stretch' | 'tile'; size?: number }
  );
export interface Shadow {
  /** The effect's name in the inspector, independent of its editable offsets and blur. */
  preset?: 'shadow' | 'glow';
  x: number;
  y: number;
  blur: number;
  spread: number;
  color: string;
  inset: boolean;
}
export interface ElementStyle {
  /** Layers, bottom to top (colour, gradients, pictures). */
  fill?: Fill[];
  stroke?: { color: string; width: number; style: 'solid' | 'dashed' | 'dotted' };
  radius?: number;
  opacity?: number;
  /** Drop shadows, inner shadows and glows. */
  shadows?: Shadow[];
  rotate?: number;
  blend?: BlendMode;
  blur?: number;
}
export interface TextShadow {
  /** The effect's name in the inspector, independent of its editable offsets and blur. */
  preset?: 'glow' | 'engrave';
  x: number;
  y: number;
  blur: number;
  color: string;
}
export interface TextStyle {
  /** A font token (font, labelFont, valueFont), a built-in font id, or a font asset id. */
  font?: string;
  size?: number;
  weight?: number;
  color?: string;
  align?: 'left' | 'center' | 'right';
  valign?: 'top' | 'middle' | 'bottom';
  /** Letter spacing in em. */
  spacing?: number;
  lineHeight?: number;
  case?: 'none' | 'upper' | 'lower';
  italic?: boolean;
  shadows?: TextShadow[];
  stroke?: { color: string; width: number };
}

// ---- elements -----------------------------------------------------------------------------
export const ELEMENT_KINDS = ['text', 'shape', 'image', 'svg', 'led', 'canvas', 'code'] as const;
export type ElementKind = (typeof ELEMENT_KINDS)[number];
interface ElementBase {
  id: string;
  rect: Rect;
  name?: string;
  style?: ElementStyle;
  locked?: boolean;
  hidden?: boolean;
}
/** Text. With `bind` it shows that control's value: `{value}` in the text is replaced by it (e.g. "CUTOFF {value}"). */
export interface TextElement extends ElementBase {
  kind: 'text';
  text: string;
  textStyle?: TextStyle;
  bind?: string;
}
export interface ShapeElement extends ElementBase {
  kind: 'shape';
  shape: 'rect' | 'ellipse' | 'line';
}
export interface ImageElement extends ElementBase {
  kind: 'image';
  asset: string;
  fit: 'cover' | 'contain' | 'stretch';
}
export interface SvgElement extends ElementBase {
  kind: 'svg';
  svg: string;
}
/** A lamp: threshold is a control position, or a level from -60 to 0 dBFS for `@level`. */
export interface LedElement extends ElementBase {
  kind: 'led';
  bind: string;
  color: string;
  threshold: number;
}
/** A canvas: code that draws every frame (runs in a worker) and may take the mouse. */
export interface CanvasElement extends ElementBase {
  kind: 'canvas';
  code: string;
  props: Record<string, string | number | boolean>;
}
/** A code part: a part of the screen's web project (src/parts/<part>.ts), shown in its box, with its own settings. */
export interface CodeElement extends ElementBase {
  kind: 'code';
  part: string;
  props: Record<string, string | number | boolean>;
}
export type UiElement =
  | TextElement
  | ShapeElement
  | ImageElement
  | SvgElement
  | LedElement
  | CanvasElement
  | CodeElement;

/** How one widget node looks (its own overrides on top of the plugin's look). */
export interface WidgetStyle {
  skin?: Skin;
  /** The box behind the control. */
  style?: ElementStyle;
  /** Colour tokens for this control only. */
  tokens?: Partial<Record<ColorToken, string>>;
  /** Label and value text. */
  textStyle?: TextStyle;
}

export interface Look {
  tokens: Partial<Record<TokenName, string>>;
  background?: Fill[];
  /** Default skin per control kind. */
  skins: Partial<Record<ControlKind, Skin>>;
  /** Plugin-wide CSS, scoped to the plugin. Only url(asset:PATH) may load anything. */
  css?: string;
}
export interface PluginUi {
  look: Look;
  elements: Record<string, UiElement>;
  /** Stacking order, back to front: element ids and widget node ids. Anything on the plugin that is missing here is drawn on top, in patch order. */
  order: string[];
  /** Group id → members (element or widget node ids). An id belongs to one group at most. */
  groups: Record<string, string[]>;
  /**
   * The origins the code parts need, each with a reason. The person allows them for the work on their computer
   * (the host keeps that, never the work); until then the code parts cannot reach them.
   */
  network?: NetworkNeed[];
}
export interface NetworkNeed {
  /** https://host[:port] or wss://host[:port]. */
  origin: string;
  reason: string;
}
/** An origin code parts may connect to: https or wss, a host and maybe a port, nothing more; null otherwise. */
export function networkOrigin(text: string): string | null {
  try {
    const u = new URL(text.trim());
    if (!['https:', 'wss:'].includes(u.protocol) || u.username || u.password) return null;
    if (u.pathname !== '/' || u.search || u.hash) return null;
    return `${u.protocol}//${u.host}`;
  } catch {
    return null;
  }
}
export const emptyUi = (): PluginUi => ({
  look: { tokens: {}, skins: {} },
  elements: {},
  order: [],
  groups: {},
});

export const LIMITS = {
  elements: 500,
  text: 2000,
  svg: 200_000,
  code: 64_000,
  css: 32_000,
  fills: 8,
  stops: 16,
  shadows: 6,
  props: 32,
  network: 20,
  reason: 200,
} as const;

// ---- checks ---------------------------------------------------------------------------------
export class UiCheckError extends Error {
  readonly code: string;
  readonly hint?: string;
  constructor(code: string, message: string, hint?: string) {
    super(message);
    this.name = 'UiCheckError';
    this.code = code;
    this.hint = hint;
  }
}
function bad(code: string, message: string, hint?: string): never {
  throw new UiCheckError(code, message, hint);
}

export interface CheckContext {
  assets: Readonly<Record<string, AssetMeta>>;
  /** Ids that a bind may point at (widget nodes). */
  nodes: Readonly<Record<string, unknown>>;
  /** Loading a file: keep references to missing assets or controls (reported through `warn`) instead of refusing. */
  lenient?: boolean;
  warn?(message: string): void;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
function num(v: unknown, min: number, max: number, what: string, fallback?: number): number {
  if (v === undefined && fallback !== undefined) return fallback;
  if (typeof v !== 'number' || !Number.isFinite(v)) bad('bad-value', `${what} must be a number.`);
  return Math.min(max, Math.max(min, v as number));
}
function str(v: unknown, max: number, what: string): string {
  if (typeof v !== 'string') bad('bad-value', `${what} must be text.`);
  if ((v as string).length > max) bad('too-large', `${what} is limited to ${max} characters.`);
  return v as string;
}
function oneOf<T extends string>(v: unknown, options: readonly T[], what: string, fallback?: T): T {
  if (v === undefined && fallback !== undefined) return fallback;
  if (!(options as readonly unknown[]).includes(v))
    bad('bad-value', `${what} must be one of ${options.join(', ')}.`);
  return v as T;
}
export function checkColor(v: unknown, what = 'colour'): string {
  if (!isColor(v))
    bad(
      'bad-color',
      `${what} ${JSON.stringify(v)} is not a colour.`,
      `Use a token (${COLOR_TOKENS.join(', ')}), #rrggbb, rgb()/hsl() or a CSS colour name.`,
    );
  return v as string;
}
function checkAssetRef(
  v: unknown,
  ctx: CheckContext,
  what: string,
  kind: 'image' | 'font' = 'image',
): string {
  if (!isAssetPath(v)) bad('bad-asset', `${what} must be the path of an asset (assets/…).`);
  const asset = ctx.assets[v as string];
  if (!asset) {
    if (ctx.lenient) {
      ctx.warn?.(`${what}: asset "${v}" is missing.`);
      return v as string;
    }
    bad(
      'unknown-asset',
      `No asset "${v}".`,
      Object.keys(ctx.assets).length
        ? `Assets: ${Object.keys(ctx.assets).join(', ')}`
        : 'Add the picture to the assets first.',
    );
  }
  if (asset && (kind === 'image' ? !isImageAsset(asset) : !isFontAsset(asset)))
    bad('bad-asset', `${what}: asset "${v}" is not ${kind === 'image' ? 'a picture' : 'a font'}.`);
  return v as string;
}
export function checkFont(v: unknown, ctx: CheckContext, what = 'font'): string {
  if (typeof v === 'string' && ((FONT_TOKENS as readonly string[]).includes(v) || FONTS[v]))
    return v;
  if (isAssetPath(v) && (ctx.assets[v] || ctx.lenient)) return checkAssetRef(v, ctx, what, 'font');
  return bad(
    'bad-font',
    `${what} ${JSON.stringify(v)} is not a font.`,
    `Fonts: ${Object.keys(FONTS).join(', ')}, a font token (${FONT_TOKENS.join(', ')}) or the path of a font asset.`,
  );
}
function checkStops(v: unknown): Stop[] {
  if (!Array.isArray(v) || v.length < 2 || v.length > LIMITS.stops)
    bad('bad-fill', `A gradient needs 2–${LIMITS.stops} stops.`);
  return (v as unknown[]).map((s, i) => {
    if (!isObj(s)) bad('bad-fill', 'A gradient stop is {color, at}.');
    return {
      color: checkColor(s.color, `stop ${i + 1}`),
      at: num(s.at, 0, 1, 'stop position', i / ((v as unknown[]).length - 1)),
    };
  });
}
export function checkFill(v: unknown, ctx: CheckContext): Fill {
  if (!isObj(v)) bad('bad-fill', 'A fill is an object with a kind (color, linear, radial, image).');
  const f = v as Record<string, unknown>;
  const common: FillCommon = {};
  if (f.opacity !== undefined) common.opacity = num(f.opacity, 0, 1, 'fill opacity');
  if (f.blend !== undefined) common.blend = oneOf(f.blend, BLEND_MODES, 'blend');
  switch (f.kind) {
    case 'color':
      return { kind: 'color', color: checkColor(f.color), ...common };
    case 'linear':
      return {
        kind: 'linear',
        angle: num(f.angle, -360, 360, 'gradient angle', 180),
        stops: checkStops(f.stops),
        ...common,
      };
    case 'radial':
      return {
        kind: 'radial',
        x: num(f.x, 0, 1, 'gradient centre x', 0.5),
        y: num(f.y, 0, 1, 'gradient centre y', 0.5),
        stops: checkStops(f.stops),
        ...common,
      };
    case 'image': {
      const fill: Fill = {
        kind: 'image',
        asset: checkAssetRef(f.asset, ctx, 'fill image'),
        fit: oneOf(f.fit, ['cover', 'contain', 'stretch', 'tile'] as const, 'fit', 'cover'),
        ...common,
      };
      if (f.size !== undefined) fill.size = num(f.size, 4, 4000, 'tile size');
      return fill;
    }
    default:
      return bad(
        'bad-fill',
        `Unknown fill kind ${JSON.stringify(f.kind)}.`,
        'Kinds: color, linear, radial, image.',
      );
  }
}
function checkFills(v: unknown, ctx: CheckContext): Fill[] {
  if (!Array.isArray(v)) bad('bad-fill', 'fill is a list of layers (bottom first).');
  if ((v as unknown[]).length > LIMITS.fills)
    bad('too-large', `At most ${LIMITS.fills} fill layers.`);
  return (v as unknown[]).map(f => checkFill(f, ctx));
}
function checkShadow(v: unknown): Shadow {
  if (!isObj(v)) bad('bad-style', 'A shadow is {x, y, blur, spread, color, inset}.');
  const s = v as Record<string, unknown>;
  const shadow: Shadow = {
    x: num(s.x, -500, 500, 'shadow x', 0),
    y: num(s.y, -500, 500, 'shadow y', 0),
    blur: num(s.blur, 0, 500, 'shadow blur', 0),
    spread: num(s.spread, -200, 200, 'shadow spread', 0),
    color: checkColor(s.color, 'shadow colour'),
    inset: s.inset === true,
  };
  if (s.preset === 'shadow' || s.preset === 'glow') shadow.preset = s.preset;
  return shadow;
}
export function checkStyle(v: unknown, ctx: CheckContext): ElementStyle {
  if (!isObj(v)) bad('bad-style', 'style is an object.');
  const s = v as Record<string, unknown>;
  const out: ElementStyle = {};
  for (const key of Object.keys(s))
    if (
      !['fill', 'stroke', 'radius', 'opacity', 'shadows', 'rotate', 'blend', 'blur'].includes(key)
    )
      bad(
        'bad-style',
        `Unknown style "${key}".`,
        'Style keys: fill, stroke, radius, opacity, shadows, rotate, blend, blur.',
      );
  if (s.fill !== undefined) out.fill = checkFills(s.fill, ctx);
  if (s.stroke !== undefined) {
    if (!isObj(s.stroke)) bad('bad-style', 'stroke is {color, width, style}.');
    const k = s.stroke as Record<string, unknown>;
    out.stroke = {
      color: checkColor(k.color, 'stroke colour'),
      width: num(k.width, 0, 100, 'stroke width', 1),
      style: oneOf(k.style, ['solid', 'dashed', 'dotted'] as const, 'stroke style', 'solid'),
    };
  }
  if (s.radius !== undefined) out.radius = num(s.radius, 0, 4000, 'radius');
  if (s.opacity !== undefined) out.opacity = num(s.opacity, 0, 1, 'opacity');
  if (s.shadows !== undefined) {
    if (!Array.isArray(s.shadows) || s.shadows.length > LIMITS.shadows)
      bad('bad-style', `shadows is a list of up to ${LIMITS.shadows}.`);
    out.shadows = (s.shadows as unknown[]).map(checkShadow);
  }
  if (s.rotate !== undefined) out.rotate = num(s.rotate, -360, 360, 'rotate');
  if (s.blend !== undefined) out.blend = oneOf(s.blend, BLEND_MODES, 'blend');
  if (s.blur !== undefined) out.blur = num(s.blur, 0, 200, 'blur');
  return out;
}
export function checkTextStyle(v: unknown, ctx: CheckContext): TextStyle {
  if (!isObj(v)) bad('bad-style', 'textStyle is an object.');
  const s = v as Record<string, unknown>;
  const out: TextStyle = {};
  for (const key of Object.keys(s))
    if (
      ![
        'font',
        'size',
        'weight',
        'color',
        'align',
        'valign',
        'spacing',
        'lineHeight',
        'case',
        'italic',
        'shadows',
        'stroke',
      ].includes(key)
    )
      bad(
        'bad-style',
        `Unknown text style "${key}".`,
        'Text style keys: font, size, weight, color, align, valign, spacing, lineHeight, case, italic, shadows, stroke.',
      );
  if (s.font !== undefined) out.font = checkFont(s.font, ctx);
  if (s.size !== undefined) out.size = num(s.size, 4, 600, 'text size');
  if (s.weight !== undefined)
    out.weight = Math.round(num(s.weight, 100, 900, 'weight') / 100) * 100;
  if (s.color !== undefined) out.color = checkColor(s.color, 'text colour');
  if (s.align !== undefined)
    out.align = oneOf(s.align, ['left', 'center', 'right'] as const, 'align');
  if (s.valign !== undefined)
    out.valign = oneOf(s.valign, ['top', 'middle', 'bottom'] as const, 'valign');
  if (s.spacing !== undefined) out.spacing = num(s.spacing, -0.5, 3, 'letter spacing');
  if (s.lineHeight !== undefined) out.lineHeight = num(s.lineHeight, 0.5, 4, 'line height');
  if (s.case !== undefined) out.case = oneOf(s.case, ['none', 'upper', 'lower'] as const, 'case');
  if (s.italic !== undefined) out.italic = s.italic === true;
  if (s.shadows !== undefined) {
    if (!Array.isArray(s.shadows) || s.shadows.length > LIMITS.shadows)
      bad('bad-style', `text shadows is a list of up to ${LIMITS.shadows}.`);
    out.shadows = (s.shadows as unknown[]).map(x => {
      if (!isObj(x)) bad('bad-style', 'A text shadow is {x, y, blur, color}.');
      const t = x as Record<string, unknown>;
      const shadow: TextShadow = {
        x: num(t.x, -200, 200, 'shadow x', 0),
        y: num(t.y, -200, 200, 'shadow y', 0),
        blur: num(t.blur, 0, 200, 'shadow blur', 0),
        color: checkColor(t.color, 'text shadow colour'),
      };
      if (t.preset === 'glow' || t.preset === 'engrave') shadow.preset = t.preset;
      return shadow;
    });
  }
  if (s.stroke !== undefined) {
    if (!isObj(s.stroke)) bad('bad-style', 'text stroke is {color, width}.');
    const k = s.stroke as Record<string, unknown>;
    out.stroke = {
      color: checkColor(k.color, 'text stroke colour'),
      width: num(k.width, 0, 20, 'text stroke width', 1),
    };
  }
  return out;
}
export function checkSkin(control: ControlKind, v: unknown, ctx: CheckContext): Skin {
  if (!isObj(v) || typeof v.name !== 'string') bad('bad-skin', 'A skin is {name, params}.');
  const s = v as { name: string; params?: unknown };
  const def = skinDef(control, s.name);
  if (!def)
    return bad(
      'bad-skin',
      `A ${control} has no skin "${s.name}".`,
      `Skins: ${CONTROL_SKIN_NAMES(control)}.`,
    );
  const params: Record<string, SkinParamValue> = {};
  if (s.params !== undefined) {
    if (!isObj(s.params)) bad('bad-skin', 'skin params is an object.');
    for (const [key, value] of Object.entries(s.params as Record<string, unknown>)) {
      const p = def.params.find(x => x.id === key);
      if (!p)
        bad(
          'bad-skin',
          `Skin ${def.name} has no parameter "${key}".`,
          `Parameters: ${def.params.map(x => x.id).join(', ') || 'none'}.`,
        );
      switch (p!.kind) {
        case 'number':
          params[key] = num(value, p!.min ?? -1e6, p!.max ?? 1e6, `${def.name}.${key}`);
          break;
        case 'color':
          params[key] = checkColor(value, `${def.name}.${key}`);
          break;
        case 'enum':
          params[key] = oneOf(value, p!.options as readonly string[], `${def.name}.${key}`);
          break;
        case 'boolean':
          if (typeof value !== 'boolean') bad('bad-skin', `${def.name}.${key} is true or false.`);
          params[key] = value as boolean;
          break;
        case 'asset':
          params[key] = value === '' ? '' : checkAssetRef(value, ctx, `${def.name}.${key}`);
          break;
        case 'text':
          params[key] = str(value, 200, `${def.name}.${key}`);
          break;
      }
    }
  }
  return Object.keys(params).length ? { name: def.name, params } : { name: def.name };
}
const CONTROL_SKIN_NAMES = (control: ControlKind) =>
  SKINS.filter(s => s.control === control)
    .map(s => s.name)
    .join(', ');

/** Whether setting this colour would make it refer back to itself. */
export function colorCycle(
  tokens: Partial<Record<ColorToken, string>>,
  key: string,
  value?: string,
) {
  for (let i = 0; value && i < COLOR_TOKENS.length; i++) {
    if (value === key) return true;
    value = tokens[value as ColorToken];
  }
  return false;
}

function checkTokens(
  v: unknown,
  ctx: CheckContext,
  fonts: boolean,
): Partial<Record<TokenName, string>> {
  if (!isObj(v)) bad('bad-look', 'tokens is an object.');
  const out: Partial<Record<TokenName, string>> = {};
  for (const [key, value] of Object.entries(v as Record<string, unknown>)) {
    if ((COLOR_TOKENS as readonly string[]).includes(key))
      out[key as ColorToken] = checkColor(value, `token ${key}`);
    else if (fonts && (FONT_TOKENS as readonly string[]).includes(key)) {
      if ((FONT_TOKENS as readonly string[]).includes(value as string))
        bad('bad-font', `token ${key} cannot point at another font token.`);
      out[key as FontToken] = checkFont(value, ctx, `token ${key}`);
    } else
      bad(
        'bad-look',
        `Unknown token "${key}".`,
        `Tokens: ${[...COLOR_TOKENS, ...(fonts ? FONT_TOKENS : [])].join(', ')}.`,
      );
  }
  const cycles = COLOR_TOKENS.filter(t => colorCycle(out, t, out[t]));
  for (const token of cycles) {
    const message = `The colour "${token}" refers to itself. Choose another colour.`;
    if (!ctx.lenient) bad('bad-color', message);
    ctx.warn?.(message);
    delete out[token];
  }
  return out;
}
export function checkWidgetStyle(control: ControlKind, v: unknown, ctx: CheckContext): WidgetStyle {
  if (!isObj(v)) bad('bad-style', 'A widget style is {skin, style, tokens, textStyle}.');
  const s = v as Record<string, unknown>;
  for (const key of Object.keys(s))
    if (!['skin', 'style', 'tokens', 'textStyle'].includes(key))
      bad('bad-style', `Unknown widget style "${key}".`, 'Keys: skin, style, tokens, textStyle.');
  const out: WidgetStyle = {};
  if (s.skin !== undefined) out.skin = checkSkin(control, s.skin, ctx);
  if (s.style !== undefined) out.style = checkStyle(s.style, ctx);
  if (s.tokens !== undefined)
    out.tokens = checkTokens(s.tokens, ctx, false) as Partial<Record<ColorToken, string>>;
  if (s.textStyle !== undefined) out.textStyle = checkTextStyle(s.textStyle, ctx);
  return out;
}
export function checkLook(v: unknown, ctx: CheckContext): Look {
  if (!isObj(v)) bad('bad-look', 'The look is {tokens, background, skins, css}.');
  const s = v as Record<string, unknown>;
  for (const key of Object.keys(s))
    if (!['tokens', 'background', 'skins', 'css'].includes(key))
      bad('bad-look', `Unknown look key "${key}".`, 'Keys: tokens, background, skins, css.');
  const out: Look = {
    tokens: s.tokens === undefined ? {} : checkTokens(s.tokens, ctx, true),
    skins: {},
  };
  if (s.background !== undefined) out.background = checkFills(s.background, ctx);
  if (s.skins !== undefined) {
    if (!isObj(s.skins)) bad('bad-look', 'skins is {knob: {...}, slider: {...}, ...}.');
    for (const [control, skin] of Object.entries(s.skins as Record<string, unknown>)) {
      if (!(CONTROL_KINDS as readonly string[]).includes(control))
        bad(
          'bad-look',
          `Unknown control kind "${control}".`,
          `Kinds: ${CONTROL_KINDS.join(', ')}.`,
        );
      out.skins[control as ControlKind] = checkSkin(control as ControlKind, skin, ctx);
    }
  }
  if (s.css !== undefined) out.css = str(s.css, LIMITS.css, 'css');
  return out;
}
export function checkRect(v: unknown, what = 'rect'): Rect {
  if (!isObj(v)) bad('bad-rect', `${what} must be {x, y, w, h}.`);
  const r = v as Record<string, unknown>;
  const n = (x: unknown, name: string) => {
    if (typeof x !== 'number' || !Number.isFinite(x))
      bad('bad-rect', `${what}.${name} must be a number.`);
    return x as number;
  };
  const x = n(r.x, 'x'),
    y = n(r.y, 'y'),
    w = n(r.w, 'w'),
    h = n(r.h, 'h');
  if (w <= 0 || h <= 0) bad('bad-rect', `${what} needs a positive width and height.`);
  return {
    x: Math.min(8000, Math.max(-8000, x)),
    y: Math.min(8000, Math.max(-8000, y)),
    w: Math.min(8000, w),
    h: Math.min(8000, h),
  };
}
function checkBind(v: unknown, ctx: CheckContext, allowLevel: boolean): string {
  if (
    typeof v !== 'string' ||
    !/^(@level|[a-z][a-zA-Z0-9]{0,31}(\.[a-zA-Z][a-zA-Z0-9]{0,31})?)$/.test(v)
  )
    bad(
      'bad-bind',
      `bind ${JSON.stringify(v)} must name a control${allowLevel ? ' (or @level)' : ''}.`,
    );
  if (v === '@level') {
    if (!allowLevel) bad('bad-bind', 'Text can show a control, not @level.');
    return v;
  }
  const node = (v as string).split('.')[0]!;
  if (!ctx.nodes[node]) {
    if (ctx.lenient) {
      ctx.warn?.(`bind: no control "${node}".`);
      return v as string;
    }
    bad('unknown-node', `No control "${node}" to bind to.`);
  }
  return v as string;
}
function checkProps(v: unknown): Record<string, string | number | boolean> {
  if (!isObj(v)) bad('bad-value', 'props is an object of numbers, text and true/false.');
  const entries = Object.entries(v as Record<string, unknown>);
  if (entries.length > LIMITS.props) bad('too-large', `At most ${LIMITS.props} props.`);
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of entries) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(key))
      bad('bad-value', `prop name "${key}" must be letters and digits.`);
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    else if (typeof value === 'boolean') out[key] = value;
    else if (typeof value === 'string' && value.length <= 200) out[key] = value;
    else bad('bad-value', `prop ${key} must be a number, true/false or short text.`);
  }
  return out;
}

// Stop each comment at its first closing marker, even when no SVG follows.
const SVG_START = /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--(?:(?!-->)[\s\S])*-->\s*)*<svg[\s>]/i;

/** Check (and normalise) one element. */
export function checkElement(v: unknown, ctx: CheckContext): UiElement {
  if (!isObj(v)) bad('bad-element', 'An element is an object with a kind.');
  const e = v as Record<string, unknown>;
  const kind = oneOf(e.kind, ELEMENT_KINDS, 'element kind');
  const known = ['id', 'kind', 'rect', 'name', 'style', 'locked', 'hidden', ...KIND_FIELDS[kind]];
  for (const key of Object.keys(e))
    if (!known.includes(key))
      bad('bad-element', `A ${kind} element has no "${key}".`, `Fields: ${known.join(', ')}.`);
  const base: ElementBase = { id: typeof e.id === 'string' ? e.id : '', rect: checkRect(e.rect) };
  if (e.name !== undefined) base.name = str(e.name, 80, 'name');
  if (e.style !== undefined) base.style = checkStyle(e.style, ctx);
  for (const flag of ['locked', 'hidden'] as const) {
    const value = e[flag];
    if (value === undefined) continue;
    if (!ctx.lenient && typeof value !== 'boolean')
      bad('bad-value', `${flag} must be true or false.`);
    base[flag] = value === true;
  }
  switch (kind) {
    case 'text': {
      const el: TextElement = {
        ...base,
        kind,
        text: e.text === undefined ? '' : str(e.text, LIMITS.text, 'text'),
      };
      if (e.textStyle !== undefined) el.textStyle = checkTextStyle(e.textStyle, ctx);
      if (e.bind !== undefined) el.bind = checkBind(e.bind, ctx, false);
      return el;
    }
    case 'shape':
      return {
        ...base,
        kind,
        shape: oneOf(e.shape, ['rect', 'ellipse', 'line'] as const, 'shape', 'rect'),
      };
    case 'image':
      return {
        ...base,
        kind,
        asset: checkAssetRef(e.asset, ctx, 'image'),
        fit: oneOf(e.fit, ['cover', 'contain', 'stretch'] as const, 'fit', 'contain'),
      };
    case 'svg': {
      const svg = str(e.svg, LIMITS.svg, 'svg');
      if (!SVG_START.test(svg)) bad('bad-svg', 'svg must be SVG markup starting with <svg>.');
      return { ...base, kind, svg };
    }
    case 'led':
      return {
        ...base,
        kind,
        bind: checkBind(e.bind, ctx, true),
        color: e.color === undefined ? 'accent' : checkColor(e.color, 'LED colour'),
        threshold: num(e.threshold, 0, 1, 'threshold', e.bind === '@level' ? 0 : 0.5),
      };
    case 'canvas': {
      const code = str(e.code, LIMITS.code, 'code');
      // `export default …`, or `export { draw as default }`.
      if (!/\bexport\s+default\b|\bexport\s*\{[^}]*\bas\s+default\b/.test(code))
        bad(
          'bad-code',
          'A canvas must `export default` its draw function (or {setup, draw, pointer}).',
        );
      return { ...base, kind, code, props: e.props === undefined ? {} : checkProps(e.props) };
    }
    case 'code': {
      if (typeof e.part !== 'string' || !PART_NAME.test(e.part))
        bad(
          'bad-part',
          `A code part names its part: the file src/parts/<name>.ts, where the name is lowercase letters, digits and dashes (got ${JSON.stringify(e.part ?? null)}).`,
        );
      return {
        ...base,
        kind,
        part: e.part as string,
        props: e.props === undefined ? {} : checkProps(e.props),
      };
    }
  }
}
const KIND_FIELDS: Record<ElementKind, string[]> = {
  text: ['text', 'textStyle', 'bind'],
  shape: ['shape'],
  image: ['asset', 'fit'],
  svg: ['svg'],
  led: ['bind', 'color', 'threshold'],
  canvas: ['code', 'props'],
  code: ['part', 'props'],
};
export const ELEMENT_FIELDS = (kind: ElementKind) => [
  'rect',
  'name',
  'style',
  'locked',
  'hidden',
  ...KIND_FIELDS[kind],
];

export function checkAsset(v: unknown): AssetMeta {
  if (!isObj(v)) bad('bad-asset', 'An asset is {id (its path, assets/…), mime, bytes, hash}.');
  const a = v as Record<string, unknown>;
  if (!isAssetPath(a.id))
    bad('bad-asset', `Asset path ${JSON.stringify(a.id)} must be plain names under assets/.`);
  if (typeof a.mime !== 'string' || !/^[a-z]+\/[a-z0-9.+-]+$/.test(a.mime))
    bad('bad-asset', 'An asset has a media type, such as image/png.');
  const bytes = num(a.bytes, 0, MAX_ASSET_BYTES, 'asset size');
  if ((a.bytes as number) > MAX_ASSET_BYTES)
    bad('too-large', `An asset may hold at most ${MAX_ASSET_BYTES / 1024 / 1024} MB.`);
  const out: AssetMeta = {
    id: a.id as string,
    name: (a.id as string).split('/').at(-1)!,
    mime: a.mime as string,
    bytes: Math.round(bytes),
  };
  if (a.hash !== undefined) {
    if (typeof a.hash !== 'string' || !HASH.test(a.hash))
      bad('bad-asset', 'An asset hash is sha256- and 64 hex digits.');
    out.hash = a.hash;
  }
  // The same limits as a work read again (readFiles), so what is added is kept when the work reopens.
  if (a.width !== undefined)
    out.width = Math.round(num(a.width, 1, WORK_LIMITS.pictureSide, 'width'));
  if (a.height !== undefined)
    out.height = Math.round(num(a.height, 1, WORK_LIMITS.pictureSide, 'height'));
  if (a.url !== undefined) {
    const url = str(a.url, 300, 'asset url');
    // Only den-kit's own files: no other site is ever fetched for a patch.
    if (!shippedPath(url))
      bad('bad-asset', 'An asset url must be a path inside den-kit (e.g. /showcase/wood.jpg).');
    out.url = url;
  }
  if (!out.hash && !out.url)
    bad('bad-asset', 'An asset needs its contents (a hash) or a den-kit url.');
  if (a.source !== undefined) {
    if (!isObj(a.source)) bad('bad-asset', 'source is {title, author, url, license}.');
    const s = a.source as Record<string, unknown>,
      source: AssetSource = {};
    for (const key of ['title', 'author', 'url', 'license'] as const)
      if (s[key] !== undefined)
        source[key] = str(
          s[key],
          key === 'url' ? WORK_LIMITS.sourceUrl : WORK_LIMITS.sourceText,
          `source ${key}`,
        );
    if (source.url && !/^https?:\/\//.test(source.url))
      bad('bad-asset', 'source url must be an http(s) link.');
    out.source = source;
  }
  return out;
}

// ---- reading the stack --------------------------------------------------------------------
/** Widget nodes on the plugin, in patch order. */
export function placedWidgets(doc: PatchDocument, catalog: Catalog): string[] {
  return Object.values(doc.nodes)
    .filter(n => n.panel && catalog.find(n.type)?.kind === 'widget')
    .map(n => n.id);
}
/** Everything on the plugin, back to front. `placed` lists the widget nodes on the plugin (patch order). */
export function stackOrder(ui: PluginUi, placed: readonly string[]): string[] {
  const present = new Set([...placed, ...Object.keys(ui.elements)]);
  const out = ui.order.filter(id => present.has(id));
  const seen = new Set(out);
  for (const id of [...placed, ...Object.keys(ui.elements)])
    if (!seen.has(id)) {
      out.push(id);
      seen.add(id);
    }
  return out;
}
export function groupOf(ui: PluginUi, id: string): string | undefined {
  for (const [group, members] of Object.entries(ui.groups)) if (members.includes(id)) return group;
  return undefined;
}
/** The ids plus every other member of their groups. */
export function withGroups(ui: PluginUi, ids: readonly string[]): string[] {
  const out = new Set(ids);
  for (const id of ids) {
    const g = groupOf(ui, id);
    if (g) for (const m of ui.groups[g]!) out.add(m);
  }
  return [...out];
}
/** Every asset id the plugin uses (look, elements, widget styles). */
export function assetUses(
  ui: PluginUi,
  widgetStyles: ReadonlyArray<[string, WidgetStyle | undefined]>,
): Map<string, string[]> {
  const uses = new Map<string, string[]>();
  const add = (asset: string | undefined, where: string) => {
    if (!asset) return;
    uses.set(asset, [...(uses.get(asset) ?? []), where]);
  };
  const fills = (list: Fill[] | undefined, where: string) => {
    for (const f of list ?? []) if (f.kind === 'image') add(f.asset, where);
  };
  const skin = (s: Skin | undefined, control: ControlKind | undefined, where: string) => {
    if (!s || !control) return;
    const def = skinDef(control, s.name);
    for (const p of def?.params ?? [])
      if (p.kind === 'asset' && typeof s.params?.[p.id] === 'string')
        add(s.params[p.id] as string, where);
  };
  const text = (t: TextStyle | undefined, where: string) => {
    if (t?.font && isAssetPath(t.font)) add(t.font, where);
  };
  fills(ui.look.background, 'background');
  for (const [control, s] of Object.entries(ui.look.skins))
    skin(s, control as ControlKind, `${control} skin`);
  for (const key of FONT_TOKENS) {
    const f = ui.look.tokens[key];
    if (f && !FONTS[f]) add(f, `${key} token`);
  }
  for (const target of cssUrls(ui.look.css ?? '')) add(cssAsset(target) ?? undefined, 'css');
  for (const el of Object.values(ui.elements)) {
    fills(el.style?.fill, el.id);
    if (el.kind === 'image') add(el.asset, el.id);
    if (el.kind === 'text') text(el.textStyle, el.id);
  }
  for (const [id, style] of widgetStyles) for (const asset of styleAssets(style)) add(asset, id);
  return uses;
}
/** The assets a control's style shows: pictures in its fills, its font, its skin's pictures. */
export function styleAssets(style: WidgetStyle | undefined): string[] {
  if (!style) return [];
  const out: string[] = [];
  for (const f of style.style?.fill ?? []) if (f.kind === 'image' && f.asset) out.push(f.asset);
  if (style.textStyle?.font && isAssetPath(style.textStyle.font)) out.push(style.textStyle.font);
  // Several controls have an "image" skin, each with its own picture parameters.
  const skin = style.skin;
  if (skin?.params)
    for (const [id, value] of Object.entries(skin.params))
      if (
        isAssetPath(value) &&
        SKINS.some(
          s => s.name === skin.name && s.params.some(p => p.id === id && p.kind === 'asset'),
        )
      )
        out.push(value);
  return out;
}

/** The asset a url() in look CSS names: `asset:PATH`. */
const cssAsset = (target: string): string | null => {
  const path = /^asset:(.+)$/.exec(target.trim())?.[1];
  return isAssetPath(path) ? path : null;
};
/**
 * The look's CSS for the page: a rule that applies only inside `root` (a selector den-kit
 * wrote) and loads only the work's own assets, through `resolve`. src/work/css.ts says
 * what the rule can hold.
 */
export function lookCss(
  css: string,
  scope: { root: string; prefix: string },
  resolve: (asset: string) => string | null,
): string {
  return scopedCss(css, {
    ...scope,
    url: target => {
      const asset = cssAsset(target);
      return asset === null ? null : resolve(asset);
    },
  });
}
