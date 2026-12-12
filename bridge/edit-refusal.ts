// Only fixed diagnostic codes cross the process boundary. The last segment names the failed check.
const rules = [
  'batch.ops.expected_list',
  'batch.ops.empty',
  'batch.op.unsupported',
  'setValue.node.expected_string',
  'setValue.port.expected_string',
  'setValue.value.expected_number_or_boolean',
  'setLook.look.expected_object',
  'setLook.look.extra_field',
  'setLook.look.background.expected_list',
  'setLook.look.background.layer.expected_object',
  'setLook.look.background.kind.unsupported',
  'setLook.look.background.asset.unsupported',
  'setBrief.brief.expected_string',
  'addControl.for.expected_port',
  'addControl.extra_field',
  'addElement.element.expected_object',
  'addElement.element.kind.unsupported',
  'addElement.element.extra_field',
  'updateElement.set.expected_object',
  'updateElement.set.extra_field',
  'setConfig.key.unsupported',
  'setConfig.value.unsupported',
  'updatePart.part.expected_string',
  'updatePart.extra_field',
  'connect.from.expected_port',
  'connect.to.expected_port',
  'disconnectInput.to.expected_port',
  'addNode.node.expected_object',
  'addNode.node.type.unsupported',
  'addNode.node.extra_field',
  'addNode.node.config.unsupported',
  'addNode.node.config.expected_object',
  'addNode.node.config.extra_field',
  'addNode.node.config.delay_length.invalid_value',
  'addNode.node.config.tone.invalid_value',
  'addNode.node.config.stereo_phase.invalid_value',
  'addNode.node.config.invalid_value',
  'addNode.node.values.expected_object',
  'addNode.node.values.expected_number_or_boolean',
] as const;

// A model can invent field names. Only recognize common editor properties.
const fields = [
  'style',
  'pos',
  'position',
  'panel',
  'rect',
  'range',
  'unit',
  'min',
  'max',
  'default',
  'value',
  'values',
  'config',
  'label',
  'labels',
  'name',
  'color',
  'fill',
  'stroke',
  'radius',
  'opacity',
  'font',
  'size',
  'textStyle',
  'skin',
  'skins',
  'css',
  'theme',
  'type',
  'id',
  'node',
  'port',
  'bind',
  'locked',
  'visible',
  'threshold',
  'text',
  'width',
  'height',
  'x',
  'y',
  'w',
  'h',
  'asset',
  'background',
  'waveform',
];

export type EditRule = (typeof rules)[number];
export interface EditRefusal {
  index?: number;
  count: number;
  rule: EditRule;
  extraField?: string;
}

export function knownField(key: string) {
  return fields.includes(key) ? key : 'other';
}

// Rebuild at the JSONL boundary so even a future extension of the IPC type stays private.
export function recordedRefusal(refusal: EditRefusal): EditRefusal | undefined {
  const { index, count, rule, extraField } = refusal;
  if (!rules.includes(rule) || !Number.isSafeInteger(count) || count < 0) return;
  if (index !== undefined && (!Number.isSafeInteger(index) || index < 1 || index > count)) return;
  return {
    index,
    count,
    rule,
    ...(rule.endsWith('.extra_field') && extraField && { extraField: knownField(extraField) }),
  };
}
