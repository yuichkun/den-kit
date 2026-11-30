// Every usage record den-kit may make, and what each may hold (docs/usage.md, Help improve
// den-kit, says when each is made). A value is true or false, a count, a time in milliseconds,
// a size in bytes, or one word from a list written in den-kit's own code. No kind of value
// takes text, so nothing a person typed or named, and nothing from a work, fits in a record:
// fitProps drops a record whose values are anything else.
import { KIT_TOOL_NAMES } from '../../ai/llm-spec.ts';
import { WORKS } from '../../screen/showcase/index.ts';
import { catalog } from '../../sound/blocks/index.ts';
import type { ResolvedOp } from '../../work/ops.ts';
import { STARTERS } from '../../work/starters.ts';
import { ELEMENT_KINDS } from '../../work/ui.ts';
import type { UsageValue } from '../../host/usage-batch.ts';
import { THEMES } from '../theme.ts';

/** What a value is: true or false, a whole number of things, milliseconds or bytes, or one of these words. */
export type ValueKind = 'flag' | 'count' | 'ms' | 'bytes' | readonly string[];

/** A word for what is not on a list (a module type or a tool den-kit does not know). */
export const OTHER = 'other';
/** The module types of den-kit's catalog. */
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
const WHO = ['person', 'ai'] as const;
const VIA = ['typed', 'voice'] as const;

export const EVENTS = {
  'app.start': { first: 'flag', open_ms: 'ms' },
  'app.stop': { open_ms: 'ms' },
  'app.active': {
    front_ms: 'ms',
    inputs: 'count',
    notes: 'count',
    sound_ms: 'ms',
    part_moves: 'count',
  },
  'usage.dropped': { records: 'count' },
  'view.show': { view: ['patch', 'plugin', 'code', 'project'], edit: 'flag', full: 'flag' },
  'start.show': { first: 'flag' },
  'work.start': {
    how: ['prompt', 'example', 'sound', 'part', 'empty', 'import'],
    example: EXAMPLES,
    look: EXAMPLES,
    sound: STARTERS,
  },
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
  'module.add': { module: MODULES },
  'module.remove': { module: MODULES },
  'element.add': { kind: ELEMENT_KINDS },
  'element.remove': { kind: ELEMENT_KINDS },
  'value.set': { what: ['value', 'setting'], module: MODULES, input: INPUTS },
  'asset.add': { kind: ['image', 'font', 'audio', 'video', OTHER], bytes: 'bytes' },
  undo: { by: [...WHO, 'part', OTHER], start: 'flag' },
  redo: { by: [...WHO, 'part', OTHER], start: 'flag' },
  'sound.compile': {
    status: ['ok', 'error', 'timeout', 'superseded', 'crashed', 'disposed'],
    modules: 'count',
    bytes: 'bytes',
  },
  'audio.state': { state: ['off', 'starting', 'running', 'suspended', 'error'] },
  'midi.state': { state: ['on', 'denied', 'unsupported'], inputs: 'count' },
  'ai.state': { state: ['off', 'starting', 'ok', 'login', 'error'] },
  'ai.request': {
    status: ['applied', 'reply', 'stopped', 'failed', 'unavailable'],
    via: VIA,
    attached: 'count',
    sketch: 'flag',
    agents: 'count',
    tools: 'count',
  },
  'ai.add': { via: VIA, attached: 'count', sketch: 'flag' },
  'ai.tool': { tool: TOOLS, ok: 'flag', sub: 'flag' },
  'workspace.state': {
    state: [
      'off',
      'unavailable',
      'booting',
      'syncing',
      'installing',
      'starting',
      'ready',
      'failed',
    ],
  },
  'work.export': { ok: 'flag', bytes: 'bytes', modules: 'count', playable: 'flag' },
  'work.import': { ok: 'flag', bytes: 'bytes', modules: 'count', repairs: 'count' },
  'settings.change': { item: ['theme', 'ai'], theme: THEMES.map(theme => theme.id) },
} as const satisfies Record<string, Record<string, ValueKind>>;

export type EventName = keyof typeof EVENTS;
type ValueOf<K> = K extends 'flag'
  ? boolean
  : K extends 'count' | 'ms' | 'bytes'
    ? number
    : K extends readonly (infer Word)[]
      ? Word
      : never;
/** The values a record of this name may hold; each is left out when it is not known. */
export type Props<N extends EventName> = {
  -readonly [P in keyof (typeof EVENTS)[N]]?: ValueOf<(typeof EVENTS)[N][P]>;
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
} as const satisfies Record<ResolvedOp['op'], keyof (typeof EVENTS)['edit']>;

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

const WORDS = new Map<readonly string[], Set<string>>();
const has = (list: readonly string[], word: string) => {
  let words = WORDS.get(list);
  if (!words) WORDS.set(list, (words = new Set(list)));
  return words.has(word);
};

/**
 * The values of a record as they may be sent: counts, times and sizes as whole numbers, and a
 * value that is undefined left out. Null when the name is not a record's, or a value is not
 * what the record may hold.
 */
export function fitProps(
  name: string,
  props: Readonly<Record<string, unknown>>,
): Record<string, UsageValue> | null {
  if (!Object.hasOwn(EVENTS, name)) return null;
  const kinds: Record<string, ValueKind> = EVENTS[name as EventName];
  const fitted: Record<string, UsageValue> = {};
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined) continue;
    if (!Object.hasOwn(kinds, key)) return null;
    const kind = kinds[key]!;
    if (kind === 'flag') {
      if (typeof value !== 'boolean') return null;
      fitted[key] = value;
    } else if (typeof kind === 'string') {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
      fitted[key] = Math.round(value);
    } else {
      if (typeof value !== 'string' || !has(kind, value)) return null;
      fitted[key] = value;
    }
  }
  return fitted;
}
