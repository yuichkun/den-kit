// The model can inspect the instrument and edit ordinary synthesis nodes.
// Project execution and custom code use a separate capability.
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
  'kit.tremolo',
  'kit.voiceIn',
  'kit.voiceMix',
]);
const port = (x: unknown) => record(x) && typeof x.node === 'string' && typeof x.port === 'string';
export function musicalChanges(args: unknown) {
  if (!record(args) || !Array.isArray(args.ops) || !args.ops.length) return false;
  return args.ops.every(op => {
    if (!record(op)) return false;
    switch (op.op) {
      case 'setValue':
        return (
          typeof op.node === 'string' && typeof op.port === 'string' && Number.isFinite(op.value)
        );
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
          Object.keys(n).every(k => ['id', 'type', 'label', 'values', 'inside'].includes(k)) &&
          (n.values === undefined ||
            (record(n.values) && Object.values(n.values).every(Number.isFinite)))
        );
      }
      default:
        return false;
    }
  });
}
