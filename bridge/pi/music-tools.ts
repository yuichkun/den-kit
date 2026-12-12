// The model can inspect the instrument and edit ordinary synthesis nodes.
// Project execution and custom code use a separate capability.
import {
  MUSIC_ARRANGE_EXAMPLE,
  MUSIC_CONTROL_TARGET,
  MUSIC_CONTROL_WIRING,
  MUSIC_ELEMENT_GUIDE,
  MUSIC_UI_TOPICS,
  MUSIC_WIRING_GUIDE,
  musicBackground,
  synthesisNodes,
  toolsFor,
  type ToolSpec,
} from '../../src/ai/llm-spec.ts';
import { knownField, type EditRefusal, type EditRule } from '../edit-refusal.ts';
import { denBlocks } from '../../src/sound/blocks/den.ts';
import { checkConfigValue } from '../../src/work/catalog.ts';

const delaySettings = denBlocks.find(block => block.type === 'den.delayFx')!.config;
type Problem = Pick<EditRefusal, 'rule' | 'extraField'>;
function extraField(rule: EditRule, key: string): Problem {
  return { rule, extraField: knownField(key) };
}

function delayConfig(value: unknown): Problem | undefined {
  if (!record(value)) return { rule: 'addNode.node.config.expected_object' };
  for (const [key, setting] of Object.entries(value)) {
    const def = delaySettings.find(option => option.id === key);
    if (!def || (def.kind !== 'number' && def.kind !== 'enum'))
      return extraField('addNode.node.config.extra_field', key);
    if (!checkConfigValue(def, setting)) continue;
    switch (def.id) {
      case 'maxDelaySeconds':
        return { rule: 'addNode.node.config.delay_length.invalid_value' };
      case 'tone':
        return { rule: 'addNode.node.config.tone.invalid_value' };
      case 'stereoPhaseCycles':
        return { rule: 'addNode.node.config.stereo_phase.invalid_value' };
      default:
        return { rule: 'addNode.node.config.invalid_value' };
    }
  }
}
const portValue = (value: unknown) => typeof value === 'boolean' || Number.isFinite(value);
const musicToolNames = new Set([
  'kit_get_patch',
  'kit_list_blocks',
  'kit_describe_block',
  'kit_apply_ops',
  'kit_listen',
  'kit_get_plugin',
  'kit_ui_reference',
  'kit_view_picture',
  'kit_look',
  'kit_finish',
  'kit_claim_scope',
]);

export const record = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === 'object' && !Array.isArray(x);
function checkFields(value: Record<string, unknown>, allowed: string[], rule: EditRule) {
  const extra = Object.keys(value).find(key => !allowed.includes(key));
  return extra === undefined ? undefined : extraField(rule, extra);
}
// Use typed screen decorations, built-in skins and artwork from the instrument library.
function screenLook(look: unknown): Problem | undefined {
  if (!record(look)) return { rule: 'setLook.look.expected_object' };
  const problem = checkFields(look, ['tokens', 'background', 'skins'], 'setLook.look.extra_field');
  if (problem || look.background == null) return problem;
  if (!Array.isArray(look.background)) return { rule: 'setLook.look.background.expected_list' };
  for (const layer of look.background) {
    if (!record(layer)) return { rule: 'setLook.look.background.layer.expected_object' };
    if (['color', 'linear', 'radial'].includes(String(layer.kind))) continue;
    if (layer.kind !== 'image') return { rule: 'setLook.look.background.kind.unsupported' };
    if (typeof layer.asset !== 'string' || !musicBackground(layer.asset))
      return { rule: 'setLook.look.background.asset.unsupported' };
  }
}
const port = (x: unknown) => record(x) && typeof x.node === 'string' && typeof x.port === 'string';
// The same table decides which operations the model sees and which reach the editor.
// The editor checks IDs, ranges, topology and conflicts before applying any edit.
type Edit = Record<string, unknown>;
const editorChecked = () => undefined;
const checks: Record<string, (op: Edit) => Problem | undefined> = {
  setValue: op => {
    if (typeof op.node !== 'string') return { rule: 'setValue.node.expected_string' };
    if (typeof op.port !== 'string') return { rule: 'setValue.port.expected_string' };
    if (!portValue(op.value)) return { rule: 'setValue.value.expected_number_or_boolean' };
  },
  setLook: op => screenLook(op.look),
  setBrief: op =>
    typeof op.brief === 'string' ? undefined : { rule: 'setBrief.brief.expected_string' },
  addControl: op =>
    port(op.for)
      ? checkFields(op, ['op', 'for', 'type', 'label', 'panel', 'id'], 'addControl.extra_field')
      : { rule: 'addControl.for.expected_port' },
  addElement: op => {
    if (!record(op.element)) return { rule: 'addElement.element.expected_object' };
    if (!['text', 'shape', 'led'].includes(String(op.element.kind)))
      return { rule: 'addElement.element.kind.unsupported' };
    return checkFields(
      op.element,
      ['kind', 'id', 'rect', 'text', 'textStyle', 'shape', 'label', 'bind'],
      'addElement.element.extra_field',
    );
  },
  updateElement: op =>
    record(op.set)
      ? checkFields(op.set, ['rect', 'textStyle', 'label'], 'updateElement.set.extra_field')
      : { rule: 'updateElement.set.expected_object' },
  removeElement: editorChecked,
  setTheme: editorChecked,
  setConfig: op => {
    if (op.key !== 'waveform') return { rule: 'setConfig.key.unsupported' };
    if (!['sine', 'saw', 'square', 'triangle'].includes(String(op.value)))
      return { rule: 'setConfig.value.unsupported' };
  },
  updatePart: op =>
    typeof op.part === 'string'
      ? checkFields(op, ['op', 'part', 'name', 'doc'], 'updatePart.extra_field')
      : { rule: 'updatePart.part.expected_string' },
  makePart: editorChecked,
  unpackPart: editorChecked,
  addParam: editorChecked,
  removeParam: editorChecked,
  setGlide: editorChecked,
  setCount: editorChecked,
  setSpread: editorChecked,
  setLabel: editorChecked,
  setName: editorChecked,
  move: editorChecked,
  setPanel: editorChecked,
  setRect: editorChecked,
  setPanelSize: editorChecked,
  arrange: editorChecked,
  group: editorChecked,
  ungroup: editorChecked,
  disconnect: editorChecked,
  removeNode: editorChecked,
  connect: op => {
    if (!port(op.from)) return { rule: 'connect.from.expected_port' };
    if (!port(op.to)) return { rule: 'connect.to.expected_port' };
  },
  disconnectInput: op => (port(op.to) ? undefined : { rule: 'disconnectInput.to.expected_port' }),
  addNode: op => {
    const n = op.node;
    if (!record(n)) return { rule: 'addNode.node.expected_object' };
    if (typeof n.type !== 'string' || !synthesisNodes.has(n.type))
      return { rule: 'addNode.node.type.unsupported' };
    const extra = checkFields(
      n,
      ['id', 'type', 'label', 'values', 'config', 'inside', 'part', 'count', 'spread'],
      'addNode.node.extra_field',
    );
    if (extra) return extra;
    if (n.config !== undefined) {
      if (n.type !== 'den.delayFx') return { rule: 'addNode.node.config.unsupported' };
      const config = delayConfig(n.config);
      if (config) return config;
    }
    if (n.values !== undefined) {
      if (!record(n.values)) return { rule: 'addNode.node.values.expected_object' };
      if (!Object.values(n.values).every(portValue))
        return { rule: 'addNode.node.values.expected_number_or_boolean' };
    }
  },
};

export function editRefusal(args: unknown): EditRefusal | undefined {
  if (!record(args) || !Array.isArray(args.ops))
    return { count: 0, rule: 'batch.ops.expected_list' };
  const count = args.ops.length;
  if (!count) return { count, rule: 'batch.ops.empty' };
  for (const [i, op] of args.ops.entries()) {
    const index = i + 1;
    if (!record(op) || typeof op.op !== 'string' || !Object.hasOwn(checks, op.op))
      return { index, count, rule: 'batch.op.unsupported' };
    const problem = checks[op.op]!(op);
    if (problem) return { index, count, ...problem };
  }
}

export function musicalChanges(args: unknown) {
  return !editRefusal(args);
}

const controlGuide = [
  MUSIC_CONTROL_TARGET,
  MUSIC_CONTROL_WIRING,
  'Other types are ui.slider for numbers and ui.button for gates. Optional id and panel:{x,y,w,h} with automatic placement by default. Omit range, min, max and unit. The dial uses the input’s display range extended to include its current value.',
].join(' ');

function editProblem({ rule, extraField }: EditRefusal) {
  const dot = rule.lastIndexOf('.');
  const field = rule
    .slice(0, dot)
    .replace('config.delay_length', 'config.maxDelaySeconds')
    .replace('config.stereo_phase', 'config.stereoPhaseCycles');
  const check = rule.slice(dot + 1);
  if (check === 'extra_field') {
    const name = extraField && knownField(extraField);
    return name && name !== 'other'
      ? `${field}.${name} is unsupported.`
      : `${field} has an unsupported field.`;
  }
  if (check === 'expected_port') return `${field} needs {node, port}.`;
  if (check.startsWith('expected_'))
    return `${field} requires a value of type ${check.slice(9).replaceAll('_', ' ')}.`;
  if (check === 'empty') return 'Include at least one operation in ops.';
  if (check === 'invalid_value')
    return `Invalid value for ${field}. Check kit_describe_block for the allowed settings.`;
  return `Unsupported value for ${field}.`;
}

export function editFeedback(refusal: EditRefusal) {
  const { index, count, rule } = refusal;
  const location = index ? `Edit #${index} of ${count} failed. ` : '';
  const guide =
    rule.startsWith('addElement.') || rule.startsWith('updateElement.')
      ? MUSIC_ELEMENT_GUIDE
      : rule.startsWith('addControl.')
        ? controlGuide
        : 'Check the supported operations in kit_apply_ops. Use addControl for input controls and setLook for default skins.';
  return `No changes applied. ${location}${editProblem(refusal)} ${guide} Correct all occurrences and resend the complete batch.`;
}

const editGuide = [
  'One ops array is applied in order, checked and committed as a whole. Choose new ids so later edits can refer to them in this call.',
  'addNode takes node {id, type, label?, values?}. Use numbers or booleans for input values. Only den.delayFx takes config on creation. Use setConfig only for waveform, with a value from kit_describe_block.',
  'connect takes from and to {node, port}. setValue takes node, port and value.',
  MUSIC_WIRING_GUIDE,
  controlGuide,
  MUSIC_ELEMENT_GUIDE,
  MUSIC_ARRANGE_EXAMPLE,
  'setPanel takes node and panel. setRect takes id and rect. setPanelSize takes width and height. setBrief takes brief text. setLook takes look with tokens, background and skins. See kit_ui_reference for details.',
].join(' ');

export function musicTools(subAgents: number): ToolSpec[] {
  return toolsFor({ workspace: false, subAgents })
    .filter(t => musicToolNames.has(t.name))
    .map(tool => {
      switch (tool.name) {
        case 'kit_get_patch':
          return {
            ...tool,
            description:
              'Read current modules, parameters, parts, cables and problems. Start here alongside independent reads. Use node for one module or part and from for the next page. Read again for stale or missing IDs.',
          };
        case 'kit_list_blocks':
          return {
            ...tool,
            description:
              'List module types available for addNode, optionally filtered by category.',
          };
        case 'kit_apply_ops': {
          const inputSchema = structuredClone(tool.inputSchema);
          const { ops } = inputSchema.properties as {
            ops: { items: { properties: Record<string, unknown> } };
          };
          const fields = ops.items.properties;
          fields.op = { type: 'string', enum: Object.keys(checks) };
          fields.range = { type: 'object', description: 'Only for addParam. Omit on addControl.' };
          for (const field of ['text', 'style', 'asset', 'work', 'labels', 'ranges', 'at', 'face'])
            delete fields[field];
          return { ...tool, description: editGuide, inputSchema };
        }
        case 'kit_ui_reference':
          return {
            ...tool,
            description:
              'Read the plugin design guide. Select a topic or omit it for an overview. Narrow skins by control kind.',
            inputSchema: {
              ...tool.inputSchema,
              properties: {
                topic: { type: 'string', enum: MUSIC_UI_TOPICS },
                control: { type: 'string' },
              },
            },
          };
        case 'kit_claim_scope':
          return {
            ...tool,
            inputSchema: {
              ...tool.inputSchema,
              properties: {
                scope: {
                  type: 'object',
                  description:
                    'Claim sound (all, parts or nodes) or screen (all, elements or area).',
                  properties: { sound: {}, screen: {} },
                  additionalProperties: false,
                },
                name: { type: 'string' },
              },
            },
          };
        default:
          return tool;
      }
    });
}
