// The model can inspect the instrument and edit ordinary synthesis nodes.
// Project execution and custom code use a separate capability.
import { MUSIC_UI_TOPICS, synthesisNodes, toolsFor, type ToolSpec } from '../../src/ai/llm-spec.ts';
import { denBlocks } from '../../src/sound/blocks/den.ts';
import { checkConfigValue } from '../../src/work/catalog.ts';

const delaySettings = denBlocks.find(block => block.type === 'den.delayFx')!.config;
function delayConfig(value: unknown) {
  return (
    record(value) &&
    Object.entries(value).every(([key, setting]) => {
      const def = delaySettings.find(option => option.id === key);
      return (
        def && (def.kind === 'number' || def.kind === 'enum') && !checkConfigValue(def, setting)
      );
    })
  );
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
function keys(value: Record<string, unknown>, allowed: string[]) {
  return Object.keys(value).every(key => allowed.includes(key));
}
// Use typed screen decorations, built-in skins and artwork from the instrument library.
function screenLook(look: unknown) {
  if (!record(look) || !keys(look, ['tokens', 'background', 'skins'])) return false;
  if (look.background == null) return true;
  return (
    Array.isArray(look.background) &&
    look.background.every(
      layer =>
        record(layer) &&
        (['color', 'linear', 'radial'].includes(String(layer.kind)) ||
          (layer.kind === 'image' &&
            typeof layer.asset === 'string' &&
            /^assets\/den-kit\/[a-z0-9_-]+\.(?:png|jpg|webp)$/i.test(layer.asset))),
    )
  );
}
const port = (x: unknown) => record(x) && typeof x.node === 'string' && typeof x.port === 'string';
// The same table decides which operations the model sees and which reach the editor.
// The editor checks IDs, ranges, topology and conflicts before applying any edit.
type Edit = Record<string, unknown>;
const editorChecked = () => true;
const checks: Record<string, (op: Edit) => boolean> = {
  setValue: op => typeof op.node === 'string' && typeof op.port === 'string' && portValue(op.value),
  setLook: op => screenLook(op.look),
  setBrief: op => typeof op.brief === 'string',
  addControl: op => port(op.for) && keys(op, ['op', 'for', 'type', 'label', 'panel', 'id']),
  addElement: op =>
    record(op.element) &&
    ['text', 'shape', 'led'].includes(String(op.element.kind)) &&
    keys(op.element, ['kind', 'id', 'rect', 'text', 'textStyle', 'shape', 'label', 'bind']),
  updateElement: op => record(op.set) && keys(op.set, ['rect', 'textStyle', 'label']),
  removeElement: editorChecked,
  setTheme: editorChecked,
  setConfig: op =>
    op.key === 'waveform' && ['sine', 'saw', 'square', 'triangle'].includes(String(op.value)),
  updatePart: op => typeof op.part === 'string' && keys(op, ['op', 'part', 'name', 'doc']),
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
  connect: op => port(op.from) && port(op.to),
  disconnectInput: op => port(op.to),
  addNode: op => {
    const n = op.node;
    return (
      record(n) &&
      typeof n.type === 'string' &&
      synthesisNodes.has(n.type) &&
      keys(n, ['id', 'type', 'label', 'values', 'config', 'inside', 'part', 'count', 'spread']) &&
      (n.config === undefined || (n.type === 'den.delayFx' && delayConfig(n.config))) &&
      (n.values === undefined || (record(n.values) && Object.values(n.values).every(portValue)))
    );
  },
};

export function musicalChanges(args: unknown) {
  return (
    record(args) &&
    Array.isArray(args.ops) &&
    args.ops.length > 0 &&
    args.ops.every(
      op =>
        record(op) &&
        typeof op.op === 'string' &&
        Object.hasOwn(checks, op.op) &&
        checks[op.op]!(op),
    )
  );
}

const editGuide = [
  'One ops array is applied in order, checked and committed as a whole. Choose new ids so later edits can refer to them in this call.',
  'addNode takes node {id, type, label?, values?}. Use numbers or booleans for input values. Only den.delayFx takes config on creation. Use setConfig only for waveform, with a value from kit_describe_block.',
  'connect takes from and to {node, port}, with replace:true to swap an existing cable. setValue takes node, port and value.',
  'addControl takes for:{node, port}, label and optionally id, type (ui.knob, ui.slider, ui.toggle, ui.button) and panel:{x,y,w,h}. Leave panel out for automatic placement.',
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
