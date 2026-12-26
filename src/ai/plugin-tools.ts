// The plugin's screen for the LLM: a readable account of what is on it, the
// reference for what it can ask for (look, fonts, skins, elements, custom
// canvases, the bundled pictures), and the shorthands it may use in kit_apply_ops
// (addControl, putFace, makeScreenPart, placeMyPart, wearLook; bundled pictures by
// id). Pure functions over the patch;
// llm-workspace.ts calls them.
import { codeProject } from '../workspace/template.ts';
import { controlWithValues } from '../work/bindings.ts';
import type { Catalog } from '../work/catalog.ts';
import type { Transaction } from '../work/history.ts';
import { OpError, previewIntents, type Intent } from '../work/ops.ts';
import { FaceError, faceIntents, screenPartIntents } from '../screen/faces.ts';
import { parameterOf } from '../work/parameters.ts';
import type { PatchDocument, PatchNode, XY } from '../work/schema.ts';
import { bundleHash, latest, placedUnchanged, type Library } from '../work/library.ts';
import { bundleIds } from '../work/part-ops.ts';
import {
  CONTROL_KINDS,
  CONTROL_OF,
  DEFAULT_SKIN,
  SKINS,
  type ControlKind,
  type Skin,
} from '../work/skins.ts';
import { THEME_TOKENS } from '../work/themes.ts';
import {
  COLOR_TOKENS,
  ELEMENT_FIELDS,
  ELEMENT_KINDS,
  FONTS,
  FONT_TOKENS,
  LIMITS,
  TOKEN_DOC,
  isImageAsset,
  stackOrder,
  type ColorToken,
  type Fill,
  type Look,
  type TokenName,
  type UiElement,
  type AssetMeta,
  assetsOf,
} from '../work/ui.ts';
import { PICTURE_DOC, SHOWCASE_ASSETS } from '../screen/showcase/assets.ts';
import { WORKS, findWork, lookIntents } from '../screen/showcase/index.ts';
import { ControlError, controlFor, type ControlType } from '../screen/controls.ts';
import { formatValue } from '../screen/format.ts';
import { CANVAS_CURSORS } from '../screen/canvas-api.ts';
import { partNames, textFiles, typeOfPath, type ReadAs } from '../work/files.ts';
import { fieldOf, within, type Line } from './shown.ts';
import { MUSIC_ARRANGE_EXAMPLE, MUSIC_ELEMENT_GUIDE } from './llm-spec.ts';
import { oneLine, pageOf, type Page, type Row } from './pages.ts';

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}… (${s.length} chars)` : s);
const rectText = (r: { x: number; y: number; w: number; h: number }) =>
  `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.w)},${Math.round(r.h)}`;
const isWidget = (doc: PatchDocument, catalog: Catalog, id: string) => {
  const n = doc.nodes[id];
  return !!n && !n.patchOnly && !!CONTROL_OF[n.type] && catalog.find(n.type)?.kind === 'widget';
};

function fillText(f: Fill): string {
  const extra = `${f.opacity !== undefined && f.opacity !== 1 ? ` opacity ${f.opacity}` : ''}${f.blend && f.blend !== 'normal' ? ` blend ${f.blend}` : ''}`;
  switch (f.kind) {
    case 'color':
      return `colour ${f.color}${extra}`;
    case 'linear':
      return `linear ${f.angle}° ${f.stops.map(s => `${s.color}@${s.at}`).join(' ')}${extra}`;
    case 'radial':
      return `radial at ${f.x},${f.y} ${f.stops.map(s => `${s.color}@${s.at}`).join(' ')}${extra}`;
    case 'image':
      return `picture ${f.asset} ${f.fit}${f.size ? ` ${f.size}px` : ''}${extra}`;
  }
}
function skinText(control: ControlKind, skin: Skin | undefined, from: string): string {
  const s = skin ?? { name: DEFAULT_SKIN[control] };
  const params = Object.entries(s.params ?? {})
    .map(([k, v]) => `${k} ${JSON.stringify(v)}`)
    .join(', ');
  return `${s.name} (${from}${params ? `: ${params}` : ''})`;
}

/**
 * Everything on the plugin, back to front, as one line each (exact fields as
 * JSON, so an edit can start from them), with the look, the controls kept off
 * the plugin, groups and assets. `canvas` returns one canvas element's whole code.
 * A screen too long for one answer goes on in pages: `from` is the entry a page starts at.
 */
export function describePlugin(
  doc: PatchDocument,
  catalog: Catalog,
  options: PluginOptions = {},
): string {
  const one = pluginSource(doc, catalog, options);
  return one ? one.map(l => l.text).join('\n') : pluginPage(doc, catalog, options).text;
}
interface PluginOptions {
  project?: boolean;
  /** One canvas's code. */
  canvas?: string;
  /** One decoration whole, its sources not cut. */
  element?: string;
  /** The look whole, its CSS not cut. */
  look?: boolean;
  problems?: string[];
  handEdits?: string[];
  /** How the code parts on the plugin are doing (element id → report). */ parts?: Record<
    string,
    { state: string; error?: string }
  >;
  /** The entry a page of entries alone starts at (none: the first page, which also has the lines that are not entries). */
  from?: number;
}

/**
 * One source of the plugin alone, when the options ask for one (`canvas`, `element`,
 * `look`): its lines, each with what of the work it shows whole (src/ai/shown.ts).
 * Null when they ask for the listing.
 */
export function pluginSource(
  doc: PatchDocument,
  catalog: Catalog,
  options: PluginOptions = {},
): Line[] | null {
  if (options.canvas) {
    const el = doc.ui.elements[options.canvas];
    if (!el || el.kind !== 'canvas')
      throw new Error(
        `No canvas "${options.canvas}". Canvases: ${
          Object.values(doc.ui.elements)
            .filter(e => e.kind === 'canvas')
            .map(e => e.id)
            .join(', ') || 'none'
        }.`,
      );
    return [
      {
        text: `Canvas ${el.id}${el.name ? ` ${JSON.stringify(el.name)}` : ''}, ${rectText(el.rect)}, props ${JSON.stringify(el.props)}:\n${el.code}`,
        // Only what it shows whole: not its look, lock or visibility, nor its place, which it rounds ("element" shows those).
        covers: key => ['code', 'props', 'name'].some(field => key === `element:${el.id}/${field}`),
      },
    ];
  }
  if (options.element) {
    const id = options.element;
    const el = doc.ui.elements[id];
    if (el)
      return [
        {
          text: `Decoration ${el.id}:\n${JSON.stringify(el, null, 1)}`,
          covers: key => within(key, `element:${el.id}`),
        },
      ];
    const n = isWidget(doc, catalog, id) ? doc.nodes[id]! : null;
    if (!n)
      throw new Error(
        `No decoration or control "${id}". On the plugin: ${stackOrder(doc.ui, []).join(', ') || 'nothing'}.`,
      );
    const { label, panel, style, values, config, binding, xyBindings } = controlWithValues(
      doc,
      n,
      catalog,
    );
    return [
      {
        text: `Control ${id} (${n.type}):\n${JSON.stringify({ label, panel: panel ?? null, style, values, config, binding, xyBindings }, null, 1)}`,
        covers: key =>
          within(key, `node:${id}`) &&
          (['', 'label', 'panel', 'style'].includes(fieldOf(key)) ||
            /^(value|config):/.test(fieldOf(key))),
      },
    ];
  }
  if (options.look)
    return [
      {
        text: `Look (base theme ${doc.panel.theme}):\n${JSON.stringify(doc.ui.look, null, 1)}`,
        covers: key => key === 'ui/look',
      },
    ];
  return null;
}

/**
 * The page of the plugin's listing that starts at entry `options.from`, with what of
 * the work it shows whole: the look, the decorations and the controls' places, looks
 * and values. Not a canvas's code or a long SVG (pluginSource shows those alone), nor
 * the project files' text.
 */
export function pluginPage(
  doc: PatchDocument,
  catalog: Catalog,
  options: PluginOptions = {},
): Page & {
  /** What each list shows once every entry of it was shown at one revision of the work, on one page or over several. */
  whole: Record<string, (key: string) => boolean>;
} {
  const base = THEME_TOKENS[doc.panel.theme] ?? THEME_TOKENS.graphite;
  const look = doc.ui.look;
  const lines: Row[] = [];
  const add = (text: string, covers?: Line['covers']) => lines.push({ text, covers });
  /** A line that is an entry of a list, which a later page goes on with when the screen is too long for one answer. */
  const entry = (list: string, text: string, covers?: Line['covers']) =>
    lines.push({ text, covers, list });
  add(
    `Plugin ${JSON.stringify(doc.name)}: ${doc.panel.width}×${doc.panel.height} px (design pixels; it scales to the window). Base theme: ${doc.panel.theme}.`,
    // An absent origin list has no line of its own.
    key =>
      key === 'doc/name' ||
      key === 'doc/size' ||
      key === 'doc/theme' ||
      (key === 'ui/network' && !doc.ui.network?.length),
  );
  if (doc.ui.network?.length)
    add(
      `Origins the code parts need (the person allows each one; until then it is unreachable): ${doc.ui.network.map(n => `${n.origin} (${n.reason})`).join('; ')}.`,
      key => key === 'ui/network',
    );
  if (options.handEdits?.length) {
    // The newest that fit in HAND_SHOWN, so that a long session by hand leaves the first page room for the lists.
    const all = options.handEdits;
    let kept = 0;
    for (let length = 0; kept < all.length; kept++) {
      length += all[all.length - 1 - kept]!.length + 2;
      if (length > HAND_SHOWN) break;
    }
    kept = Math.max(1, kept);
    add(
      `Changed by the person's own hand (keep these unless the request is about them${kept < all.length ? `; the ${kept} newest of ${all.length}` : ''}): ${all.slice(-kept).join('; ')}.`,
    );
  }
  const token = (t: TokenName) => `${t} ${look.tokens[t] ?? `${base[t]} (theme)`}`;
  add(`Look tokens: ${COLOR_TOKENS.map(token).join(', ')}.`);
  add(`Look fonts: ${FONT_TOKENS.map(token).join(', ')}.`);
  add(
    `Look background (bottom first): ${look.background?.length ? look.background.map(fillText).join(' | ') : `none (the bg token)`}.`,
  );
  const skins = CONTROL_KINDS.filter(k => look.skins[k]).map(
    k => `${k} ${skinText(k, look.skins[k], 'look')}`,
  );
  add(
    `Look skins: ${skins.length ? skins.join('; ') : 'none (built-in defaults)'}.${look.css ? ` Look CSS: ${clip(look.css, CSS_SHOWN)}` : ''}`,
    // The look is read once all of it was shown, its CSS too.
    (look.css ?? '').length <= CSS_SHOWN ? key => key === 'ui/look' : undefined,
  );
  const placed = Object.values(doc.nodes)
    .filter(n => n.panel && isWidget(doc, catalog, n.id))
    .map(n => n.id);
  const order = stackOrder(doc.ui, placed);
  // The short facts are lines of the first page, whatever the lists leave out of it; each entry of the lists is also
  // read alone with "element".
  const unplaced = new Set(
    Object.values(doc.nodes)
      .filter(n => !n.panel && isWidget(doc, catalog, n.id))
      .map(n => `node:${n.id}/panel`),
  );
  // The order, that a decoration not in it is gone, and that a control not in it is not placed: the order line says
  // it, and so does "On the plugin" read through, on one page or over several. A longer order than ORDER_SHOWN is
  // only that list, so that the first page keeps room for it.
  const orderShown = (key: string) =>
    key === 'ui/order' ||
    unplaced.has(key) ||
    (key.startsWith('element:') && !doc.ui.elements[key.slice(8).split('/')[0]!]);
  const orderText = order.join(', ') || 'nothing yet';
  const orderFits = orderText.length <= ORDER_SHOWN;
  add('');
  add(
    `The order on the plugin, back to front: ${orderFits ? orderText : `as "On the plugin" lists it below (${order.length} things)`}. One of them alone, whole: kit_get_plugin {"element":"<id>"}.`,
    orderFits ? orderShown : undefined,
  );
  const groups = Object.entries(doc.ui.groups);
  // An entry each, like the assets below: a list read through says what is in it and that nothing else is (`whole`).
  if (groups.length) add(`Groups (move together; ${groups.length}):`);
  for (const [g, m] of groups) entry('groups', ` ${g} = [${m.join(', ')}]`);
  const assets = Object.values(assetsOf(doc.files));
  add(
    assets.length
      ? `Assets in this patch (${assets.length}; bundled pictures can be used by id, kit_ui_reference "pictures"):`
      : 'Assets in this patch: none. Bundled pictures can be used by id (kit_ui_reference "pictures").',
  );
  for (const a of assets) {
    // What it is, then all the work keeps of it that this does not say (its type, size, contents and credit), since
    // the line counts the file as read.
    const { mime, bytes, hash, url, source } = a;
    entry(
      'assets',
      ` ${a.id} (${assetKind(a)}${a.width ? ` ${a.width}×${a.height}` : ''}${PICTURE_DOC[a.id] ? `: ${PICTURE_DOC[a.id]}` : a.source?.title ? `: ${a.source.title}` : ''}) ${oneLine({ mime, bytes, hash, url, source })}`,
      key => key === `file:${a.id}`,
    );
  }
  const worn = wornSkins(doc, catalog);
  add('');
  add(`On the plugin, back to front${worn}:`);
  if (!order.length) add(' (nothing yet)');
  for (const id of order) {
    const el = doc.ui.elements[id];
    if (el)
      entry(
        'plugin',
        ` ${elementLine(el)}${el.kind === 'code' && options.parts?.[id] ? ` — ${options.parts[id]!.state}${options.parts[id]!.error ? `: ${clip(options.parts[id]!.error!, 300)}` : ''}` : ''}`,
        elementShown(el),
      );
    else entry('plugin', ` ${widgetLine(doc, catalog, id)}`, widgetShown(doc, id));
  }
  const off = Object.values(doc.nodes).filter(
    n =>
      !n.panel &&
      isWidget(doc, catalog, n.id) &&
      !['ui.keyboard', 'ui.scope', 'ui.meter'].includes(n.type),
  );
  if (off.length) {
    add('');
    add(`${OFF_PLUGIN} (put one on with setPanel; a canvas can move them with f.set):`);
    for (const n of off) entry('off', ` ${widgetLine(doc, catalog, n.id)}`, widgetShown(doc, n.id));
  }
  if (options.project !== false) {
    const parts = partNames(doc.files);
    const sources = Object.keys(textFiles(doc.files));
    add('');
    add(
      sources.length
        ? `Screen project (in the pod; kit_bash, kit_read_file, kit_write_file): ${sources.length} files; code parts it offers: ${parts.length ? parts.map(p => `${p} (src/parts/${p}.ts)`).join(', ') : 'none yet'}.`
        : "No screen project yet: your first kit_bash or kit_write_file starts one from den-kit's template (Vite + TypeScript; its AGENTS.md explains code parts).",
    );
  }
  if (options.problems) {
    add('');
    add(options.problems.length ? `${PROBLEMS}:` : 'The checks found no problems.');
    for (const p of options.problems) entry('problems', ` - ${p}`);
  }
  const entries = lines.filter(l => l.list !== undefined).length;
  const shown = pageOf(lines, options.from, {
    lists: {
      groups: { noun: 'groups', title: 'Groups (move together; continued):' },
      assets: { noun: 'assets', title: 'Assets in this patch (continued):' },
      plugin: {
        noun: 'things on the plugin',
        title: `On the plugin, back to front${worn} (continued):`,
      },
      off: { noun: 'controls not on the plugin', title: `${OFF_PLUGIN} (continued):` },
      problems: { noun: 'problems', title: `${PROBLEMS} (continued):` },
    },
    continued: `Plugin ${JSON.stringify(doc.name)}, continued`,
    call: n => `kit_get_plugin {"from": ${n}}`,
  });
  if (shown === null)
    throw new Error(
      `There is no entry ${options.from}: the plugin lists ${entries} (the groups, the assets, what is on it, the controls not on it, then the problems). kit_get_plugin without "from" starts at the first.`,
    );
  return {
    ...shown,
    whole: {
      groups: key => key === 'ui/groups',
      // Each file of the work, and that one not listed is not there.
      assets: key => key.startsWith('file:'),
      plugin: orderShown,
    },
  };
}
const OFF_PLUGIN = 'Controls in the patch but not on the plugin';
const PROBLEMS = 'Problems found by the checks';

/** The skins controls wear from the look or the built-in ones, said once rather than on every control. */
function wornSkins(doc: PatchDocument, catalog: Catalog): string {
  const kinds = new Set(
    Object.values(doc.nodes)
      .filter(n => !n.style?.skin && isWidget(doc, catalog, n.id) && CONTROL_OF[n.type])
      .map(n => CONTROL_OF[n.type]!),
  );
  const look = doc.ui.look.skins;
  const worn = CONTROL_KINDS.filter(k => kinds.has(k)).map(
    k => `${k} ${skinText(k, look[k], look[k] ? 'look' : 'default')}`,
  );
  return worn.length ? ` (a control with no "skin" of its own wears: ${worn.join('; ')})` : '';
}

/** How long the order on the plugin, and the person's own changes, may be on kit_get_plugin's first page. */
const ORDER_SHOWN = 3000;
const HAND_SHOWN = 3000;
/** How much of the look's CSS kit_get_plugin shows ("look" shows all of it). */
export const CSS_SHOWN = 400;
/** How much of a canvas's code or an SVG the list on the plugin shows. */
const SOURCE_SHOWN = 160;

/** What elementLine shows of a decoration: all of it, except a canvas's code and an SVG too long to show. */
const elementShown = (el: UiElement) => (key: string) =>
  within(key, `element:${el.id}`) &&
  !(el.kind === 'canvas' && within(key, `element:${el.id}/code`)) &&
  !(el.kind === 'svg' && el.svg.length > SOURCE_SHOWN && within(key, `element:${el.id}/svg`));

/**
 * What widgetLine shows whole of a control: that it is there, its label, place and look, the value of an XY pad or a
 * switch, and the unit and scale of a knob or slider. Not a knob's or slider's value and range, which it rounds
 * (kit_get_patch shows them exactly).
 */
function widgetShown(doc: PatchDocument, id: string) {
  const type = doc.nodes[id]?.type;
  const values =
    type === 'ui.xy'
      ? ['value:x', 'value:y']
      : type === 'ui.knob' || type === 'ui.slider'
        ? ['config:unit', 'config:scale']
        : type === 'ui.toggle' || type === 'ui.button'
          ? ['value:value']
          : [];
  const shownFields = new Set(['', 'label', 'panel', 'style', ...values]);
  return (key: string) => within(key, `node:${id}`) && shownFields.has(fieldOf(key));
}

function elementLine(el: UiElement): string {
  const shown: Record<string, unknown> = { ...el };
  if (el.kind === 'canvas')
    shown.code = `${clip(el.code.replace(/\s+/g, ' '), SOURCE_SHOWN)} — whole code: kit_get_plugin {"canvas":"${el.id}"}${/\bpointer\s*\(/.test(el.code) ? '; it takes the mouse' : ''}`;
  if (el.kind === 'svg') shown.svg = clip(el.svg, SOURCE_SHOWN);
  return JSON.stringify(shown);
}

const ASSET_KINDS: Record<ReadAs, string> = {
  image: 'picture',
  font: 'font',
  audio: 'sound',
  video: 'video',
};
/** What an asset is, in kit_get_plugin's words: what den-kit reads it as, or its media type. */
function assetKind(a: AssetMeta): string {
  const as = typeOfPath(a.id).as;
  return as ? ASSET_KINDS[as] : `file, ${a.mime}`;
}

function widgetLine(doc: PatchDocument, catalog: Catalog, id: string): string {
  const n = controlWithValues(doc, doc.nodes[id]!, catalog);
  const control = CONTROL_OF[n.type]!;
  const out: Record<string, unknown> = { id, control, label: n.label ?? id };
  if (n.panel) out.panel = n.panel;
  // A skin from the look or the built-in one is said once, before the list (wornSkins).
  if (n.style?.skin) out.skin = skinText(control, n.style.skin, 'own');
  const { skin: _skin, ...style } = n.style ?? {};
  if (Object.keys(style).length) out.style = style;
  if (n.type === 'ui.knob' || n.type === 'ui.slider') {
    const unit = String(n.config.unit ?? '');
    const min = Number(n.config.min ?? 0),
      max = Number(n.config.max ?? 1);
    out.value = formatValue(Number(n.values.value ?? min), unit);
    out.range = `${formatValue(min, unit)} … ${formatValue(max, unit)}${n.config.scale === 'log' ? ' (log)' : ''}`;
  } else if (n.type === 'ui.xy') out.value = { x: n.values.x, y: n.values.y };
  else if (n.type === 'ui.toggle' || n.type === 'ui.button')
    out.value = n.values.value ? 'on' : 'off';
  const drives = Object.values(doc.edges)
    .filter(e => e.from.node === id)
    .map(e => `${e.from.port === 'out' ? '' : `${e.from.port} `}→ ${e.to.node}.${e.to.port}`);
  if (n.binding) drives.push('→ ' + n.binding.node + '.' + n.binding.port);
  if (n.xyBindings) out.axes = n.xyBindings;
  else if (drives.length) out.drives = drives;
  else if (['ui.knob', 'ui.slider', 'ui.toggle', 'ui.button', 'ui.xy'].includes(n.type))
    out.drives = 'nothing (not wired)';
  return JSON.stringify(out);
}

// ---- reference ------------------------------------------------------------------------------
export const UI_TOPICS = [
  'look',
  'fonts',
  'skins',
  'elements',
  'canvas',
  'code',
  'pictures',
  'looks',
  'layout',
] as const;
export type UiTopic = (typeof UI_TOPICS)[number];

/** What the LLM can ask for on the plugin, by topic (skins can be narrowed to one control kind). */
export function uiReference(
  topic: string | undefined,
  control?: string,
  catalog?: Catalog,
  workspace = true,
): string {
  switch (topic) {
    case 'look':
      return [
        'The look: {"op":"setLook","look":{...}} merges into the current look (tokens and skins key by key, null removes one; background and css replace, null removes). "replace":true replaces the whole look.',
        'tokens (the colours and fonts every control and text uses; a colour anywhere may also name a token, e.g. "accent"):',
        ...[...COLOR_TOKENS, ...FONT_TOKENS].map(t => `  ${t}: ${TOKEN_DOC[t]}`),
        'Start with tokens.bg for a solid background, or one fill for a gradient or picture.',
        `background takes up to ${LIMITS.fills} fills, bottom first. Keep unaffected layers and settings when editing. Use null to clear all fills.`,
        '  {"kind":"color","color":"#1b1d22"} · {"kind":"linear","angle":180,"stops":[{"color":"#000000","at":0},{"color":"#00000000","at":1}]} (angle: 180 = top to bottom)',
        '  {"kind":"radial","x":0.5,"y":0.4,"stops":[...]} · {"kind":"image","asset":"assets/den-kit/wood.jpg","fit":"cover"|"contain"|"stretch"|"tile","size":256}',
        '  any fill: "opacity":0..1, "blend":"multiply"|"screen"|"overlay"|"soft-light"|…',
        'colours: a token name, #rgb/#rrggbb/#rrggbbaa, rgb()/hsl() or a CSS colour name.',
        `skins: the default skin per control kind, {"knob":{"name":"ring","params":{"thickness":4}}} (kit_ui_reference "skins").`,
        'css: plugin-wide CSS, scoped to the plugin: style rules, @media, @supports, @container and @keyframes. Only url(asset:ID) loads anything; every other at-rule (@import, @font-face) and every function that loads a file (image-set()) is left out. Use it rarely (the fields above cover most needs).',
        `Base themes (setTheme): ${Object.keys(THEME_TOKENS).join(', ')} — the look's tokens sit on top of the theme.`,
      ].join('\n');
    case 'fonts':
      return [
        'Fonts (textStyle.font, or the font tokens): a font token (font, labelFont, valueFont), one of these, or a font asset id:',
        ...Object.entries(FONTS).map(([id, f]) => `  ${id}: ${f.title} — ${f.doc}`),
      ].join('\n');
    case 'skins': {
      const kinds =
        control && (CONTROL_KINDS as readonly string[]).includes(control)
          ? [control as ControlKind]
          : CONTROL_KINDS;
      return [
        'Skins: how a control kind looks. Default per kind in the look (setLook skins), or per control: {"op":"setStyle","node":"knob1","style":{"skin":{"name":"cap","params":{"shape":"chicken"}}}}.',
        'A widget style is {skin, style (its box: fill, stroke, radius, shadows…), tokens (colour tokens for this control only), textStyle (label and value text)}. setStyle replaces the whole widget style (null removes it).',
        ...kinds.flatMap(k => [
          `${k} (${Object.entries(CONTROL_OF)
            .filter(([, c]) => c === k)
            .map(([t]) => t)
            .join(', ')}):`,
          ...SKINS.filter(s => s.control === k).map(
            s =>
              `  ${s.name}: ${s.doc} Params: ${s.params.map(p => `${p.id} (${p.kind}${p.options ? ` ${p.options.join('|')}` : ''}${p.min !== undefined ? ` ${p.min}..${p.max}` : ''}, default ${JSON.stringify(p.default)}) ${p.doc}`).join('; ') || 'none'}.`,
          ),
        ]),
      ].join('\n');
    }
    case 'elements':
      return [
        MUSIC_ELEMENT_GUIDE,
        '{"op":"addElement","element":{"kind":"text","id":"title","text":"ECHO","rect":{"x":24,"y":12,"w":240,"h":48},"textStyle":{"font":"oswald","size":36,"color":"fg"}}}',
        '{"op":"addElement","element":{"kind":"shape","shape":"line","rect":{"x":24,"y":66,"w":240,"h":1}}}',
        '{"op":"addElement","element":{"kind":"led","bind":"@level","rect":{"x":280,"y":24,"w":12,"h":12}}}',
        '{"op":"updateElement","id":"title","set":{"textStyle":{"size":36,"color":"accent"}}}',
        MUSIC_ARRANGE_EXAMPLE,
        'Elements: decorations on the plugin (they never catch the mouse, except a canvas that handles it). Add: {"op":"addElement","element":{"kind":"text",…,"rect":{"x":..,"y":..,"w":..,"h":..}}} (id optional). Change: {"op":"updateElement","id":"text1","set":{field: value}} — a field is replaced whole (send the whole textStyle or style); null removes an optional field. Move or resize anything (an element or a control): {"op":"setRect","id":"..","rect":{...}}.',
        ...ELEMENT_KINDS.map(k => `  ${k}: fields ${ELEMENT_FIELDS(k).join(', ')}`),
        '  text: "text" (\\n for lines); "bind":"knob1" shows that control\'s value ("{value}" in the text marks where).',
        '  shape: "shape":"rect"|"ellipse"|"line" (a line is drawn with style.stroke).',
        '  image: "asset" (a picture asset id), "fit":"cover"|"contain"|"stretch".',
        '  svg: "svg" markup starting with <svg> (no scripts run).',
        '  led: "bind" (a control id or "@level"), "color", "threshold" 0..1. For a control, threshold is its position (default 0.5). For "@level", it spans -60 to 0 dBFS RMS (default 0).',
        '  canvas: "code" (drawing code, see kit_ui_reference "canvas"), "props" (settings the code reads as f.props).',
        '  code: "part" (a code part of the screen project: src/parts/<part>.ts, see kit_ui_reference "code"), "props" (the settings the part declares; the person changes them in the inspector).',
        'style (every element): {"fill":[fills],"stroke":{"color","width","style":"solid"|"dashed"|"dotted"},"radius","opacity","shadows":[{"x","y","blur","spread","color","inset","preset"?:"shadow"|"glow"}],"rotate","blend","blur"}.',
        'textStyle: {"font","size" (px),"weight" 100..900,"color","align":"left"|"center"|"right","valign":"top"|"middle"|"bottom","spacing" (em),"lineHeight","case":"none"|"upper"|"lower","italic","shadows":[{"x","y","blur","color","preset"?:"glow"|"engrave"}],"stroke":{"color","width"}}.',
        'Stacking: {"op":"arrange","ids":[..],"to":"front"|"back"|"forward"|"backward"}. Groups: {"op":"group","ids":[..]} / {"op":"ungroup","id":"g1"}. Remove: {"op":"removeElement","id":".."}.',
        `Limits: ${LIMITS.elements} elements, text ${LIMITS.text} chars, svg ${LIMITS.svg} chars, canvas code ${LIMITS.code} chars.`,
      ].join('\n');
    case 'canvas':
      return [
        'Canvas elements: JavaScript that draws on a canvas every frame, in a worker that has only computing and drawing (no page, no network, no storage, no importing other code, no eval, new Function or WebAssembly). export default draw(ctx, f), or { setup(ctx, f), draw(ctx, f), pointer(e, f) }.',
        'f (each frame): f.w, f.h (its size in design px; the canvas is already scaled) · f.t, f.dt (seconds) · f.level, f.peak (the sound now, 0..1) · f.wave (256 samples) · f.spectrum (64 bands, 0..1, low to high)',
        "  f.value(id) (a control's value in its units), f.norm(id) (0..1), f.xy(id), f.on(id), f.range(id) → {min, max, log, unit} · f.color(\"accent\") (the look's colours) · f.props (the element's props) · f.state (kept between frames)",
        'Each draw starts with the ctx settings from setup. Changes to those settings in draw last for that frame. Setup runs again when the canvas size or props change.',
        'With pointer(e, f), the canvas takes the mouse while the plugin plays (not while editing): e.type is "down", "move", "up", "wheel", "double" or "leave"; e.x, e.y in the canvas; e.dx, e.dy (moves since the last event; wheel: 100 a notch of a mouse wheel, less at a time from a trackpad); e.shift, e.alt, e.meta. f.pointer = {x, y, over, down, …} for drawing hover and press.',
        `  f.set(id, value) moves a control in its own units (clamped to its range; a switch takes true/false, an XY pad {x, y}); f.setNorm(id, 0..1) follows its scale (log for Hz). What one press (or one burst of wheel turns) writes is one undo step for the user. Controls need not be on the plugin: a canvas can be the face of controls kept off it. f.cursor(name): ${CANVAS_CURSORS.join(', ')}.`,
        'Keep draw and pointer fast. A handler that takes over 1.5 s stops the canvas. When the canvas is busy, consecutive moves share their latest position and total dx and dy. Clear the canvas yourself (ctx.clearRect(0, 0, f.w, f.h)). Use f.color(token) so the canvas follows the look. An error shows in the canvas with its line number.',
        'Example: export default { draw(ctx, f) { ctx.clearRect(0, 0, f.w, f.h); ctx.fillStyle = f.color("accent"); ctx.fillRect(0, f.h * (1 - f.norm("knob1")), f.w, f.h * f.norm("knob1")); }, pointer(e, f) { if (e.type === "down" || (e.type === "move" && f.pointer.down)) f.setNorm("knob1", 1 - e.y / f.h); } };',
      ].join('\n');
    case 'code':
      if (!workspace)
        return 'Code tools are unavailable here. Keep existing code part builds and use updateElement to change their rect and props. For new drawing or interaction use kit_ui_reference "canvas".';
      return [
        "Code parts: parts of the work's screen project, a real web project (Vite + TypeScript, ESLint, git) in the pod — a Linux environment in the person's browser with bash, Node and npm. kit_bash runs commands in its folder; kit_read_file / kit_write_file read and write its files. Its AGENTS.md is the guide: read it first.",
        "A part is src/parts/<name>.ts (name: lowercase letters, digits, dashes) with export default part({ props?, interactive?, mount(root, kit) }). kit gives: kit.value(id) / kit.norm(id) / kit.on(id, fn) (the patch's controls; src/kit/controls.ts lists them with their ranges and is made by den-kit), kit.set(id, v) / kit.setNorm(id, n) with kit.begin() / kit.end() around a drag (one undo step), kit.audio.level / peak / wave (256) / spectrum (64), kit.frame(fn) (one animation loop), kit.props, kit.look and the --dk-* CSS variables, kit.size, kit.mode, kit.asset(id).",
        "For a live sound list, call await kit.assets.list({ type: 'audio' }) in refresh(), run it once on mount and return kit.assets.onChange(refresh). Omit the filter for all files under assets/. Each entry has path, name, type (audio, image, font, other), mime, bytes, available and duration (seconds or null until known). Read the file with await kit.asset(entry.path) when available. This lists files for a screen. Patch audio uses Samplers or fixed codebox paths.",
        "Check src/kit/index.ts and src/kit/runtime.ts for kit.assets in this work. If missing, keep the musician's files intact and explain how to merge those two files from a fresh project.",
        'Put it on the plugin: {"op":"addElement","element":{"kind":"code","part":"<name>","rect":{...},"props":{...}}}; the same part can be placed several times with different props. It takes the mouse while the plugin plays unless it says interactive: false (a backdrop behind controls).',
        'Any npm package works if it has no native binary (three, gsap, d3, pixi.js, …). Check with npm run check and npm run lint; see it with kit_look (it draws code parts and reports their errors, also in kit_get_plugin).',
      ].join('\n');
    case 'pictures':
      return [
        'Bundled pictures (use the id in a fill, an image element or a skin param; it is added to the patch when used):',
        ...Object.values(SHOWCASE_ASSETS)
          .filter(isImageAsset)
          .map(
            a =>
              `  ${a.id}: ${PICTURE_DOC[a.id] ?? a.source?.title ?? a.name}${a.width ? ` ${a.width}×${a.height}` : ''}`,
          ),
        'Pictures the user added are in kit_get_plugin under Assets. kit_import_asset adds one from a public URL.',
      ].join('\n');
    case 'looks':
      return [
        'Ready looks from den-kit\'s showcase works. {"op":"wearLook","work":"lofi"} puts one on the plugin (its base theme, colour and font tokens, background, default skins and CSS, with the pictures they use); the layout and the decorations stay, and follow the new colours where they use tokens. A good start; adjust from there.',
        ...WORKS.map(
          w =>
            `  ${w.id}: ${w.title} — ${w.prompt}.${catalog ? ` ${lookSummary(w.build(catalog).ui.look)}` : ''}`,
        ),
      ].join('\n');
    case 'layout':
      return [
        'Layout that reads well:',
        '  Margins of 16–24 px from the plugin edge; line controls up (same y for a row, same size for the same kind) and keep even gaps (12–24 px).',
        '  Sizes that play well: knob 72–110 × 84–124 (with label and value), slider 40–60 × 140–220, switch 80–110 × 40–56, XY pad from 160 × 160.',
        '  Text: labels and values at least 11 px, a title 28–56 px; contrast of at least 4.5:1 with what is behind it (3:1 for large titles).',
        '  Nothing opaque over a control; a backdrop (a shape behind a row of controls) goes below them in the stack.',
        '  Every control labelled (its own label, or a text next to it); group what belongs together (a panel, a line, spacing).',
        '  Prefer tokens over fixed colours so the screen survives a change of look; use fixed colours for text printed on a picture or a plate.',
        '  Grow the plugin if it is crowded: {"op":"setPanelSize","width":720,"height":440}.',
      ].join('\n');
    default:
      return [
        `The plugin screen reference. Topics (kit_ui_reference {"topic": …}): ${UI_TOPICS.join(', ')} (skins also takes "control": ${CONTROL_KINDS.join(', ')}).`,
        'Controls on the plugin are widget modules (ui.knob, ui.slider, ui.toggle, ui.button, ui.xy, ui.keyboard, ui.scope, ui.meter) with a "panel" rect; decorations are elements (text, shape, image, svg, led, canvas, code); the look holds the colour and font tokens, the background and the default skins.',
        uiReference('layout'),
      ].join('\n');
  }
}

// ---- shorthands in kit_apply_ops ----------------------------------------------------------------
const libraryIds = new Set(Object.keys(SHOWCASE_ASSETS));
function strings(v: unknown, out: Set<string>) {
  if (typeof v === 'string') {
    if (libraryIds.has(v)) out.add(v);
    return;
  }
  if (Array.isArray(v)) {
    for (const x of v) strings(x, out);
    return;
  }
  if (v && typeof v === 'object') for (const x of Object.values(v)) strings(x, out);
}

/**
 * Turn the LLM's shorthands into ordinary intents: addControl (a control for a
 * module input, ranged and placed like the inspector does), putFace,
 * makeScreenPart, placeMyPart, wearLook, and bundled pictures (by id, added to
 * the patch when an edit uses one). `origin[i]` is the index
 * of the LLM's op that intent i came from (for error messages).
 */
export function expandOps(
  doc: PatchDocument,
  catalog: Catalog,
  ops: unknown[],
  context: { myParts?: Library } = {},
): { intents: Intent[]; origin: number[]; notes: string[] } {
  const intents: Intent[] = [],
    origin: number[] = [],
    notes: string[] = [];
  const ids = new Set<string>();
  let preview: ReturnType<typeof previewIntents> | undefined;
  let here = doc;
  let seen = 0;
  function workSoFar() {
    while (seen < intents.length) {
      preview ??= previewIntents(doc, catalog);
      here = preview(intents[seen]!, origin[seen]!);
      seen++;
    }
    return here;
  }
  const added = new Set<string>();
  const addAsset = (id: string, at: number) => {
    if (assetsOf(doc.files)[id] || added.has(id) || !SHOWCASE_ASSETS[id]) return;
    added.add(id);
    intents.push({ op: 'addAsset', asset: SHOWCASE_ASSETS[id]! });
    origin.push(at);
  };
  ops.forEach((raw, at) => {
    const op = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    if (op.op === 'addControl') {
      const target = (op.for && typeof op.for === 'object' ? op.for : {}) as {
        node?: unknown;
        port?: unknown;
      };
      try {
        const made = controlFor(
          workSoFar(),
          catalog,
          {
            node: String(target.node ?? ''),
            port: String(target.port ?? ''),
            publish: op.publish === true,
            type: op.type as ControlType | undefined,
            label: typeof op.label === 'string' ? op.label : undefined,
            panel: op.panel as never,
            style: op.style as never,
            id: typeof op.id === 'string' ? op.id : undefined,
          },
          ids,
        );
        ids.add(made.id);
        if (!made.placed)
          notes.push(
            `${made.id} went into the bottom-right corner: the plugin has no free space for it (grow it with setPanelSize, or give a panel rect).`,
          );
        for (const i of made.intents) {
          intents.push(i);
          origin.push(at);
        }
      } catch (error) {
        if (error instanceof ControlError)
          throw new OpError(
            error.message,
            at,
            'bad-control',
            'addControl is {"op":"addControl","for":{"node":"filter1","port":"cutoff"},"type"?:"ui.knob"|"ui.slider"|"ui.toggle"|"ui.button","label"?,"panel"?,"style"?,"id"?}.',
          );
        throw error;
      }
      return;
    }
    if (op.op === 'putFace') {
      // On the patch as the edits before it leave it (a face just changed, a use just placed).
      const here = workSoFar();
      try {
        const place =
          op.at && typeof op.at === 'object' ? (op.at as { x: number; y: number }) : undefined;
        const made = faceIntents(here, catalog, String(op.node ?? ''), { at: place, taken: ids });
        for (const i of made.intents) {
          intents.push(i);
          origin.push(at);
          if (i.op === 'addNode' && i.node.id) ids.add(i.node.id);
          if (i.op === 'addElement' && typeof i.element.id === 'string') ids.add(i.element.id);
        }
        notes.push(...made.notes);
      } catch (error) {
        if (error instanceof FaceError)
          throw new OpError(
            error.message,
            at,
            'bad-face',
            'putFace is {"op":"putFace","node":"<a use of a part, in the main patch>","at"?:{"x":24,"y":96}}.',
          );
        throw error;
      }
      return;
    }
    if (op.op === 'makeScreenPart') {
      const here = workSoFar();
      try {
        const made = screenPartIntents(
          here,
          Array.isArray(op.ids) ? op.ids.map(String) : [],
          typeof op.name === 'string' ? op.name : undefined,
        );
        for (const i of made.intents) {
          intents.push(i);
          origin.push(at);
        }
        ids.add(made.use);
        notes.push(
          `${made.use} is the screen part “${made.name}” (part ${made.part}); its decorations are its face.`,
          ...made.notes,
        );
      } catch (error) {
        if (error instanceof FaceError)
          throw new OpError(
            error.message,
            at,
            'bad-face',
            'makeScreenPart is {"op":"makeScreenPart","ids":["<decorations on the plugin>"],"name"?:"Logo"}.',
          );
        throw error;
      }
      return;
    }
    if (op.op === 'placeMyPart') {
      // As the person places one: another use when the patch, as the edits before it leave it, has that version
      // unchanged; else it comes in with ids fixed now (free there, and not named by the other edits), so it lands as tried.
      const entry = context.myParts?.parts[String(op.id ?? '')];
      if (!entry)
        throw new OpError(
          `There is no "${String(op.id ?? '')}" in My parts.`,
          at,
          'unknown-my-part',
          `My parts: ${
            Object.values(context.myParts?.parts ?? {})
              .map(p => p.id)
              .join(', ') || 'none yet'
          } (kit_list_blocks lists them).`,
        );
      const here = workSoFar();
      const placed = placedUnchanged(here, entry, context.myParts!);
      if (placed) {
        intents.push({
          op: 'addNode',
          node: {
            type: 'kit.part',
            part: placed.id,
            ...(typeof op.node === 'string' ? { id: op.node } : {}),
            ...(typeof op.inside === 'string' ? { inside: op.inside } : {}),
            ...(op.pos && typeof op.pos === 'object' ? { pos: op.pos as XY } : {}),
          },
        });
        origin.push(at);
        return;
      }
      const v = latest(entry);
      // A placeMyPart's own id names the My part, not anything in the patch.
      const named = new Set(
        ops.flatMap(o => {
          const x = (o && typeof o === 'object' ? o : {}) as Record<string, unknown>;
          const n = x.node as Record<string, unknown> | undefined;
          return [
            x.op === 'placeMyPart' ? undefined : x.id,
            x.node,
            n && typeof n === 'object' ? n.id : undefined,
          ].filter((s): s is string => typeof s === 'string');
        }),
      );
      const ids = bundleIds(here, v.bundle, {}, undefined, named);
      for (const intent of codeProject(here.files, v.bundle.code)) {
        intents.push(intent);
        origin.push(at);
      }
      intents.push({
        op: 'importPart',
        bundle: v.bundle,
        from: { id: entry.id, version: v.version, hash: bundleHash(v.bundle) },
        ids,
        ...(typeof op.node === 'string' ? { node: op.node } : {}),
        ...(typeof op.inside === 'string' ? { inside: op.inside } : {}),
        ...(op.pos && typeof op.pos === 'object' ? { pos: op.pos as XY } : {}),
      });
      origin.push(at);
      return;
    }
    if (op.op === 'wearLook') {
      const work = findWork(String(op.work ?? ''));
      if (!work)
        throw new OpError(
          `No look "${String(op.work ?? '')}".`,
          at,
          'bad-look',
          `Looks: ${WORKS.map(w => w.id).join(', ')} (kit_ui_reference "looks").`,
        );
      for (const i of lookIntents(doc, work.build(catalog))) {
        intents.push(i);
        origin.push(at);
      }
      return;
    }
    if (op.op === 'addAsset' && op.asset && typeof op.asset === 'object') {
      const id = String((op.asset as { id?: unknown }).id ?? '');
      if (SHOWCASE_ASSETS[id] && Object.keys(op.asset).every(k => k === 'id' || k === 'name')) {
        addAsset(id, at);
        return;
      }
    }
    const used = new Set<string>();
    strings(op, used);
    for (const id of used) addAsset(id, at);
    intents.push(op as unknown as Intent);
    origin.push(at);
  });
  return { intents, origin, notes };
}

/** "+ text "NEBULA"", "look", "ktime on the plugin" — a short account of a screen edit. */
export function describeUiOp(op: Intent): string | null {
  switch (op.op) {
    case 'addElement': {
      const e = op.element as Record<string, unknown>;
      return `+ ${op.element.kind}${typeof e.text === 'string' ? ` “${e.text.length > 24 ? `${e.text.slice(0, 23)}…` : e.text}”` : typeof e.name === 'string' ? ` ${e.name}` : ''}`;
    }
    case 'updateElement':
      return `${op.id}: ${Object.keys(op.set).join(', ')}`;
    case 'removeElement':
      return `− ${op.id}`;
    case 'setRect':
      return `place ${op.id}`;
    case 'setControlType':
      return `${op.node} as ${op.type}`;
    case 'setXYBindings':
      return op.bindings
        ? `${op.node} plays ${op.bindings.x} and ${op.bindings.y}`
        : `unlink ${op.node}`;
    case 'setPatchOnly':
      return op.patchOnly ? `unpublish ${op.node}` : `publish ${op.node}`;
    case 'setPanel':
      return op.panel ? `${op.node} on the plugin` : `${op.node} off the plugin`;
    case 'setStyle':
      return `style ${op.node}`;
    case 'setLook':
      return `look: ${Object.keys(op.look).join(', ')}`;
    case 'setPanelSize':
      return `size ${op.width}×${op.height}`;
    case 'arrange':
      return `${op.to}: ${op.ids.join(', ')}`;
    case 'group':
      return `group ${op.ids.join(', ')}`;
    case 'ungroup':
      return `ungroup ${op.id}`;
    case 'addAsset':
      return `+ picture ${op.asset.id}`;
    case 'removeAsset':
      return `− asset ${op.id}`;
    case 'setTheme':
      return `theme ${op.theme}`;
    default:
      return null;
  }
}

/** A look in a line: its colours, fonts, background and skins. */
function lookSummary(look: Look): string {
  const t = look.tokens;
  const colors = COLOR_TOKENS.filter(k => t[k])
    .map(k => `${k} ${t[k]}`)
    .join(', ');
  const fonts = [...new Set(FONT_TOKENS.map(k => t[k]).filter(Boolean))].join('/');
  const bg = look.background?.length ? look.background.map(fillText).join(' | ') : 'plain';
  const skins = Object.entries(look.skins)
    .map(([k, v]) => `${k} ${v!.name}`)
    .join(', ');
  return `Colours: ${colors}. Fonts: ${fonts || 'theme'}. Background: ${bg}.${skins ? ` Skins: ${skins}.` : ''}`;
}

/**
 * What the person changed on the screen by hand since the patch was loaded
 * (newest last): the AI is told, so it keeps those choices unless asked.
 */
export function handEdits(
  entries: readonly Transaction[],
  doc: PatchDocument,
  catalog: Catalog,
): string[] {
  const start = entries.map(t => !!t.replaced).lastIndexOf(true) + 1;
  const things = new Map<string, Set<string>>();
  const note = (id: string, what: string) => {
    if (!things.has(id)) things.set(id, new Set());
    things.get(id)!.add(what);
  };
  for (const tx of entries.slice(start)) {
    if (tx.author.kind !== 'human') continue;
    for (const op of tx.ops) {
      // What an undo left of an AI request in the person's step is not the person's own.
      if (tx.carried?.includes(op)) continue;
      if (op.op === 'addElement') note(op.element.id, 'added it');
      else if (op.op === 'setElement') note(op.id, op.field === 'rect' ? 'place' : op.field);
      else if (
        op.op === 'addNode' &&
        op.node.panel &&
        isWidget({ ...doc, nodes: { ...doc.nodes, [op.node.id]: op.node } }, catalog, op.node.id)
      )
        note(op.node.id, 'added it');
      else if (
        op.op === 'setField' &&
        ['panel', 'style', 'label'].includes(op.field) &&
        isWidget(doc, catalog, op.node)
      )
        note(op.node, op.field === 'panel' ? 'place' : op.field);
      else if (op.op === 'setSize') note('the plugin', 'size');
      else if (op.op === 'setUi' && op.field === 'look') {
        const from = (op.from ?? { tokens: {}, skins: {} }) as Look,
          to = (op.to ?? { tokens: {}, skins: {} }) as Look;
        for (const k of new Set([...Object.keys(from.tokens), ...Object.keys(to.tokens)]))
          if (from.tokens[k as TokenName] !== to.tokens[k as TokenName])
            note('the look', `${k} token`);
        if (JSON.stringify(from.background) !== JSON.stringify(to.background))
          note('the look', 'background');
        for (const k of new Set([...Object.keys(from.skins), ...Object.keys(to.skins)]))
          if (
            JSON.stringify(from.skins[k as ControlKind]) !==
            JSON.stringify(to.skins[k as ControlKind])
          )
            note('the look', `${k} skin`);
        if (from.css !== to.css) note('the look', 'css');
      }
    }
  }
  return [...things]
    .filter(([id]) => id.startsWith('the ') || doc.ui.elements[id] || doc.nodes[id])
    .map(([id, what]) => `${id} (${[...what].join(', ')})`);
}

/** Did an edit change the plugin screen or a code part's inputs? */
export function screenChanged(
  before: PatchDocument,
  after: PatchDocument,
  catalog: Catalog,
): boolean {
  if (
    (before.ui !== after.ui || before.panel !== after.panel) &&
    JSON.stringify([before.ui, before.panel]) !== JSON.stringify([after.ui, after.panel])
  )
    return true;
  if (Object.values(after.ui.elements).some(element => element.kind === 'code')) {
    // The draft shares unchanged file entries with the original work.
    const paths = Object.keys(before.files);
    if (
      paths.length !== Object.keys(after.files).length ||
      paths.some(path => before.files[path] !== after.files[path])
    )
      return true;
    // Generated controls include off-screen controls. Live values arrive separately.
    const definition = (node: PatchNode | undefined) => {
      const control = node && parameterOf(node, catalog);
      return control ? JSON.stringify({ ...control, value: undefined }) : null;
    };
    for (const id of new Set([...Object.keys(before.nodes), ...Object.keys(after.nodes)])) {
      const a = before.nodes[id],
        b = after.nodes[id];
      if (a !== b && definition(a) !== definition(b)) return true;
    }
  }
  const face = (doc: PatchDocument) => {
    // Losing the last cable leaves a visible control with nothing to play.
    const wired = new Set(Object.values(doc.edges).map(e => e.from.node));
    return JSON.stringify(
      Object.values(doc.nodes)
        .filter(n => n.panel && isWidget(doc, catalog, n.id))
        .map(n => [
          n.id,
          n.type,
          n.binding,
          n.xyBindings,
          n.panel,
          n.style,
          n.label,
          n.config,
          wired.has(n.id),
        ]),
    );
  };
  return face(before) !== face(after);
}

/** The colour tokens in effect (theme + look). */
export function effectiveColors(doc: PatchDocument): Record<ColorToken, string> {
  const base = THEME_TOKENS[doc.panel.theme] ?? THEME_TOKENS.graphite;
  return Object.fromEntries(COLOR_TOKENS.map(t => [t, doc.ui.look.tokens[t] ?? base[t]])) as Record<
    ColorToken,
    string
  >;
}
