// Every usage record den-kit makes and what each may hold. This file is the one list of them:
// docs/usage-data.md says in words when each record is made and what its values mean, and a
// test keeps the two in step. A value is a flag, a number, or a word that den-kit's own code
// wrote; nothing here takes text, so nothing a person typed or named, and nothing of a work's
// content, fits in a record. `fit` lets go of a record with any other value.
//
// What may change here, so that records of different versions can be read together: a record
// name and a value keep their meaning for good; values and words are only added; a name that
// was removed is not used again. A record that covers a kind of data the question
// (src/editor/data-consent.ts) does not name needs a new version of the question first.
import { KIT_TOOL_NAMES } from '../../ai/llm-spec.ts';
import { USAGE_FORMAT, type UsageValue } from '../../host/usage.ts';
import { WORKS } from '../../screen/showcase/index.ts';
import { catalog } from '../../sound/blocks/index.ts';
import type { Category } from '../../work/catalog.ts';
import type { ResolvedOp } from '../../work/ops.ts';
import { STARTERS } from '../../work/starters.ts';
import { ELEMENT_KINDS } from '../../work/ui.ts';
import { THEMES } from '../theme.ts';

/**
 * What a value is:
 * - `flag`: true or false.
 * - `count`: a whole number of things. `ms`: a time in milliseconds.
 * - `bytes`, `tokens`: a size, rounded to its two leading digits.
 * - `ref`: the number of another record of the same run.
 * - `code`: a lowercase word from den-kit's code or the AI runtime's lists (an issue's code, an effort).
 * - `model`: the ID an AI service gives one of its models.
 * - a list: one of its words.
 */
export type ValueKind =
  | 'flag'
  | 'count'
  | 'ms'
  | 'bytes'
  | 'tokens'
  | 'ref'
  | 'code'
  | 'model'
  | readonly string[];

const CODE = /^[a-z][a-z0-9-]{0,47}$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,47}$/;

/** The word for what is on no list (a module type or a tool den-kit does not know). */
export const OTHER = 'other';

const MODULES: readonly string[] = [...catalog.list().map(def => def.type), OTHER];
/** The names the catalog gives the inputs and settings of its module types. A part's and a codebox's own are not among them. */
const INPUTS: readonly string[] = [
  ...new Set(
    catalog
      .list()
      .flatMap(def => [
        ...(typeof def.inputs === 'function' ? [] : def.inputs.map(port => port.id)),
        ...def.config.map(config => config.id),
      ]),
  ),
];
const EXAMPLES: readonly string[] = WORKS.map(work => work.id);
const TOOLS: readonly string[] = [...KIT_TOOL_NAMES, OTHER];
const VIEWS = ['sound', 'ui', 'code'] as const;
const WHO = ['person', 'ai'] as const;
/** Whose change an undo takes back. */
const AUTHORS = [...WHO, 'part', OTHER] as const;
const WAY_KINDS = ['sign-in', 'key', 'local', 'account'] as const;

/** The module categories, as `work.state` counts the modules of each. */
export const CATEGORY_COUNTS = {
  voice: 'in_voice',
  source: 'in_source',
  filter: 'in_filter',
  envelope: 'in_envelope',
  modulation: 'in_modulation',
  fx: 'in_fx',
  dynamics: 'in_dynamics',
  math: 'in_math',
  io: 'in_io',
  ui: 'in_ui',
  code: 'in_code',
  part: 'in_part',
} as const satisfies Record<Exclude<Category, 'mine'>, string>;

export const RECORDS = {
  // ---- den-kit itself and the time spent in it ----
  'app.start': {
    first: 'flag',
    startup_ms: 'ms',
    restore: ['ok', 'none', 'broken'],
    from: ['share', 'site'],
  },
  'app.state': {
    theme: THEMES.map(theme => theme.id),
    clip: 'flag',
    mute: 'flag',
    ai_route: 'code',
    ai_kind: WAY_KINDS,
    ai_model: 'model',
    ai_effort: 'code',
    ai_speed: 'code',
    ai_ready: 'flag',
    crashes: 'flag',
    midi: ['off', 'on', 'denied', 'unsupported'],
    width: 'count',
    height: 'count',
    inspector: 'flag',
    ai_panel: 'flag',
    touch: 'flag',
    persisted: 'flag',
  },
  'app.active': {
    view: VIEWS,
    front_ms: 'ms',
    inputs: 'count',
    notes_screen: 'count',
    notes_keys: 'count',
    notes_midi: 'count',
    sound_ms: 'ms',
    part_sets: 'count',
    blocked: 'count',
    underruns: 'count',
    underrun_ms: 'ms',
    long_tasks: 'count',
    long_ms: 'ms',
  },
  'app.stop': { open_ms: 'ms' },
  'usage.lost': { dropped: 'count', invalid: 'count', off: 'count' },
  'consent.set': { where: ['first', 'settings', 'account', 'signout'], version: 'count' },

  // ---- works ----
  'start.show': { first: 'flag' },
  'work.start': {
    how: ['example', 'starter', 'empty', 'describe', 'part', 'import'],
    name: [...EXAMPLES, ...STARTERS],
    look: EXAMPLES,
  },
  'work.import': {
    ok: 'flag',
    reason: ['not-a-work', 'damaged', 'newer', 'older', 'json', 'too-large', OTHER],
    bytes: 'bytes',
    modules: 'count',
    repairs: 'count',
    repair: 'code',
  },
  'work.export': {
    ok: 'flag',
    bytes: 'bytes',
    modules: 'count',
    playable: 'flag',
    missing: 'count',
  },
  'work.state': {
    modules: 'count',
    cables: 'count',
    codeboxes: 'count',
    parts: 'count',
    elements: 'count',
    controls: 'count',
    assets: 'count',
    ...(Object.fromEntries(Object.values(CATEGORY_COUNTS).map(key => [key, 'count'])) as Record<
      (typeof CATEGORY_COUNTS)[keyof typeof CATEGORY_COUNTS],
      'count'
    >),
    bytes: 'bytes',
    effect: 'flag',
  },
  'work.module': { type: MODULES, n: 'count' },
  'work.element': { kind: ELEMENT_KINDS, n: 'count' },

  // ---- changes to a work ----
  edit: {
    by: WHO,
    add_node: 'count',
    remove_node: 'count',
    add_edge: 'count',
    remove_edge: 'count',
    set_value: 'count',
    set_config: 'count',
    set_field: 'count',
    set_doc: 'count',
    set_size: 'count',
    add_element: 'count',
    remove_element: 'count',
    set_element: 'count',
    set_ui: 'count',
    add_part: 'count',
    remove_part: 'count',
    set_part: 'count',
    set_file: 'count',
  },
  'module.add': { type: MODULES },
  'module.remove': { type: MODULES },
  'element.add': { kind: ELEMENT_KINDS },
  'element.remove': { kind: ELEMENT_KINDS },
  'value.set': { what: ['value', 'setting'], type: MODULES, input: INPUTS },
  'asset.add': { kind: ['image', 'font', 'audio', 'video', OTHER], bytes: 'bytes' },
  undo: { by: AUTHORS, age_ms: 'ms', of: 'ref' },
  redo: { by: AUTHORS, age_ms: 'ms', of: 'ref' },
  'view.show': { view: VIEWS, edit: 'flag', full: 'flag' },
  'settings.show': { section: ['ai', 'look', 'sound', 'data', 'account', 'updates'] },
  'settings.change': {
    item: ['theme', 'clip', 'mute', 'ai-way', 'ai-model', 'ai-effort', 'ai-speed', 'crashes'],
    theme: THEMES.map(theme => theme.id),
    on: 'flag',
    route: 'code',
    model: 'model',
    effort: 'code',
    speed: 'code',
  },

  // ---- sound ----
  'sound.compile': {
    result: ['ok', 'error', 'timeout', 'superseded', 'crashed', 'disposed'],
    modules: 'count',
    bytes: 'bytes',
    effect: 'flag',
    first: 'flag',
    issue: 'code',
    errors: 'count',
    warnings: 'count',
  },
  'audio.state': {
    state: ['off', 'starting', 'running', 'suspended', 'error'],
    rate: 'count',
    latency_ms: 'ms',
    reason: ['rate', 'resume', 'host', 'interrupted', 'closed', OTHER],
  },
  'audio.muted': { kind: ['once', 'held'] },
  'midi.state': { state: ['on', 'denied', 'unsupported'], inputs: 'count' },

  // ---- the AI and code parts ----
  'ai.state': {
    state: ['connecting', 'offline', 'refused', 'starting', 'setup', 'error', 'ok'],
    kind: WAY_KINDS,
    route: 'code',
  },
  'ai.request': {
    result: ['applied', 'nothing', 'reply', 'stopped', 'failed'],
    kind: WAY_KINDS,
    route: 'code',
    model: 'model',
    effort: 'code',
    speed: 'code',
    attachments: 'count',
    sketch: 'flag',
    screen: 'flag',
    agents: 'count',
    tools: 'count',
    first_change_ms: 'ms',
    tokens_in: 'tokens',
    tokens_cached: 'tokens',
    tokens_out: 'tokens',
    tokens_reasoning: 'tokens',
    window_pct: 'count',
    fresh: 'flag',
    error: [
      'auth',
      'quota',
      'busy',
      'attachment',
      'context',
      'timeout',
      'connection',
      'permission',
      'refused',
      'unavailable',
      OTHER,
    ],
  },
  'ai.add': { attachments: 'count', sketch: 'flag', screen: 'flag' },
  'ai.tool': { tool: TOOLS, sub: 'flag', ok: 'flag' },
  'link.open': { link: ['get-ai', 'data-list', 'data-policy'] },
  'workspace.state': {
    state: ['ready', 'failed', 'unavailable', 'off'],
    boot_ms: 'ms',
    sync_ms: 'ms',
    install_ms: 'ms',
    builder_ms: 'ms',
    crashes: 'count',
    reason: ['booting', 'syncing', 'installing', 'starting'],
  },
  'permission.set': { kind: ['network', 'microphone', 'camera', 'midi'], on: 'flag' },

  // ---- sharing, recording, the account and updates ----
  'share.show': { signed_in: 'flag' },
  'share.publish': {
    ok: 'flag',
    update: 'flag',
    bytes: 'bytes',
    files: 'count',
    reason: ['signin', 'too-large', 'not-found', 'network', 'invalid', 'build', OTHER],
  },
  'share.stop': { ok: 'flag' },
  'share.link': { action: ['copy', 'open'] },
  'record.take': {
    target: ['audio', 'window', 'ui'],
    result: ['saved', 'canceled', 'failed'],
    mark: 'flag',
    reason: ['declined', 'refused', 'error'],
  },
  'account.state': { state: ['in', 'out'], for: ['share', 'settings', 'feedback'] },
  'update.state': {
    state: ['current', 'downloading', 'ready', 'error', 'move'],
    reason: ['check', 'download'],
  },
} as const satisfies Record<string, Record<string, ValueKind>>;

export type RecordName = keyof typeof RECORDS;
type ValueOf<K> = K extends 'flag'
  ? boolean
  : K extends 'count' | 'ms' | 'bytes' | 'tokens' | 'ref'
    ? number
    : K extends 'code' | 'model'
      ? string
      : K extends readonly (infer Word)[]
        ? Word
        : never;
/** The values a record of this name may hold; each is left out when it is not known. */
export type Props<N extends RecordName> = {
  -readonly [P in keyof (typeof RECORDS)[N]]?: ValueOf<(typeof RECORDS)[N][P]>;
};

/** The count an `edit` record keeps of each kind of operation. */
export const OP_COUNTS = {
  addNode: 'add_node',
  removeNode: 'remove_node',
  addEdge: 'add_edge',
  removeEdge: 'remove_edge',
  setValue: 'set_value',
  setConfig: 'set_config',
  setField: 'set_field',
  setDoc: 'set_doc',
  setSize: 'set_size',
  addElement: 'add_element',
  removeElement: 'remove_element',
  setElement: 'set_element',
  setUi: 'set_ui',
  addPart: 'add_part',
  removePart: 'remove_part',
  setPart: 'set_part',
  setFile: 'set_file',
} as const satisfies Record<ResolvedOp['op'], keyof (typeof RECORDS)['edit']>;

/** The word for a module type: the type when the catalog has it. */
export const moduleWord = (type: string | undefined): string =>
  type !== undefined && catalog.has(type) ? type : OTHER;
/** The catalog's own name of an input or a setting of a module type; undefined for a name that comes from a work. */
export function inputWord(type: string | undefined, name: string): string | undefined {
  const def = type === undefined ? undefined : catalog.find(type);
  if (!def) return undefined;
  const fixed =
    (typeof def.inputs !== 'function' && def.inputs.some(port => port.id === name)) ||
    def.config.some(config => config.id === name);
  return fixed ? name : undefined;
}
/** The word for a tool the AI called. */
export const toolWord = (tool: string): string => (KIT_TOOL_NAMES.has(tool) ? tool : OTHER);
/** A word of the `code` kind, or undefined when the text is not one. */
export const codeWord = (text: string | undefined): string | undefined =>
  text !== undefined && CODE.test(text) ? text : undefined;
/**
 * The word for a model the AI is reached by `way` with: its ID. A local model's name is the person's own, so
 * it is only said to be local, and no model is named while the way is not known.
 */
export function modelWord(
  way: { kind: (typeof WAY_KINDS)[number] } | null | undefined,
  model: string,
): string | undefined {
  if (!way) return undefined;
  return way.kind === 'local' ? 'local' : model || undefined;
}

/** A size as it is sent: its two leading digits, the rest zeros. */
export function twoDigits(size: number): number {
  const whole = Math.round(size);
  if (whole < 100) return whole;
  const unit = 10 ** (Math.floor(Math.log10(whole)) - 1);
  return Math.round(whole / unit) * unit;
}

const WORDS = new Map<readonly string[], Set<string>>();
const has = (list: readonly string[], word: string) => {
  let words = WORDS.get(list);
  if (!words) WORDS.set(list, (words = new Set(list)));
  return words.has(word);
};

/**
 * The values of a record as they are sent: numbers whole and sizes rounded, and a value that is undefined
 * left out. Null when the name is not a record's, or a value is not what the record may hold.
 */
export function fit(
  name: string,
  props: Readonly<Record<string, unknown>>,
): Record<string, UsageValue> | null {
  if (!Object.hasOwn(RECORDS, name)) return null;
  const kinds: Record<string, ValueKind> = RECORDS[name as RecordName];
  const fitted: Record<string, UsageValue> = {};
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined) continue;
    if (!Object.hasOwn(kinds, key)) return null;
    const kind = kinds[key]!;
    if (kind === 'flag') {
      if (typeof value !== 'boolean') return null;
      fitted[key] = value;
    } else if (kind === 'code' || kind === 'model') {
      if (typeof value !== 'string' || !(kind === 'code' ? CODE : MODEL).test(value)) return null;
      fitted[key] = value;
    } else if (typeof kind === 'string') {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
      const whole = kind === 'bytes' || kind === 'tokens' ? twoDigits(value) : Math.round(value);
      if (!Number.isSafeInteger(whole)) return null;
      fitted[key] = whole;
    } else {
      if (typeof value !== 'string' || !has(kind, value) || !USAGE_FORMAT.word.test(value))
        return null;
      fitted[key] = value;
    }
  }
  return fitted;
}
