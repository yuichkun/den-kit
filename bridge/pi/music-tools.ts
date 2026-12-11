// The model can inspect the instrument and edit ordinary synthesis nodes.
// Project execution and custom code use a separate capability.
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
const readable = new Set([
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
export const musicTool = (name: string) => readable.has(name);
export const record = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === 'object' && !Array.isArray(x);
const synthesisNodes = new Set([
  'den.delayFx',
  'den.envelope',
  'den.filter',
  'den.lfo',
  'den.oscillator',
  'kit.add',
  'kit.audioIn',
  'kit.cutoffMod',
  'kit.gain',
  'kit.mul',
  'kit.out',
  'kit.pitchMod',
  'kit.part',
  'kit.tremolo',
  'kit.voiceIn',
  'kit.voiceMix',
]);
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
        (['solid', 'linear', 'radial'].includes(String(layer.kind)) ||
          (layer.kind === 'image' &&
            typeof layer.asset === 'string' &&
            /^assets\/den-kit\/[a-z0-9_-]+\.(?:png|jpg|webp)$/i.test(layer.asset))),
    )
  );
}
const port = (x: unknown) => record(x) && typeof x.node === 'string' && typeof x.port === 'string';
export function musicalChanges(args: unknown) {
  if (!record(args) || !Array.isArray(args.ops) || !args.ops.length) return false;
  return args.ops.every(op => {
    if (!record(op)) return false;
    switch (op.op) {
      case 'setValue':
        return typeof op.node === 'string' && typeof op.port === 'string' && portValue(op.value);
      case 'setLook':
        return screenLook(op.look);
      case 'setBrief':
        return typeof op.brief === 'string';
      case 'addControl':
        return port(op.for) && keys(op, ['op', 'for', 'type', 'label', 'panel', 'id']);
      case 'addElement':
        return (
          record(op.element) &&
          ['text', 'shape', 'led'].includes(String(op.element.kind)) &&
          keys(op.element, ['kind', 'id', 'rect', 'text', 'textStyle', 'shape', 'label', 'bind'])
        );
      case 'updateElement':
        return record(op.set) && keys(op.set, ['rect', 'textStyle', 'label']);
      case 'removeElement':
      case 'setTheme':
        return true;
      case 'setConfig':
        return (
          op.key === 'waveform' && ['sine', 'saw', 'square', 'triangle'].includes(String(op.value))
        );
      case 'updatePart':
        return (
          typeof op.part === 'string' &&
          Object.keys(op).every(k => ['op', 'part', 'name', 'doc'].includes(k))
        );
      case 'makePart':
      case 'unpackPart':
      case 'addParam':
      case 'removeParam':
      case 'setGlide':
      case 'setCount':
      case 'setSpread':
      case 'setLabel':
      case 'setName':
      case 'move':
      case 'setPanel':
      case 'setRect':
      case 'setPanelSize':
      case 'arrange':
      case 'group':
      case 'ungroup':
      case 'disconnect':
      case 'removeNode':
        // The editor validates IDs, numeric ranges and graph topology before applying any edit.
        return true;
      case 'connect':
        return port(op.from) && port(op.to);
      case 'disconnectInput':
        return port(op.to);
      case 'addNode': {
        const n = op.node;
        return (
          record(n) &&
          typeof n.type === 'string' &&
          synthesisNodes.has(n.type) &&
          Object.keys(n).every(k =>
            [
              'id',
              'type',
              'label',
              'values',
              'config',
              'inside',
              'part',
              'count',
              'spread',
            ].includes(k),
          ) &&
          (n.config === undefined || (n.type === 'den.delayFx' && delayConfig(n.config))) &&
          (n.values === undefined || (record(n.values) && Object.values(n.values).every(portValue)))
        );
      }
      default:
        return false;
    }
  });
}
