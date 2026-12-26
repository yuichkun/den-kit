// Give precise feedback on malformed input before calling the editor. The shared
// schema determines the operations. The editor validates the entire transaction.
import { APPLY_OPS, CONTROL_GUIDE, MUSIC_ELEMENT_GUIDE } from '../../src/ai/llm-spec.ts';
import type { PatchNode } from '../../src/work/schema.ts';
import { ELEMENT_KINDS, ELEMENT_FIELDS, type ElementKind } from '../../src/work/ui.ts';
import { knownField, type EditRefusal, type EditRule } from '../edit-refusal.ts';

type Problem = Pick<EditRefusal, 'rule' | 'extraField'>;
export const record = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === 'object' && !Array.isArray(x);
function checkFields(
  value: Record<string, unknown>,
  allowed: string[],
  rule: EditRule,
): Problem | undefined {
  const extra = Object.keys(value).find(key => !allowed.includes(key));
  if (extra !== undefined) return { rule, extraField: knownField(extra) };
}
const portValue = (x: unknown) => typeof x === 'boolean' || Number.isFinite(x);
const port = (x: unknown) => record(x) && typeof x.node === 'string' && typeof x.port === 'string';

// Check the shape here. The editor has the actual catalog, including the
// inputs that depend on these settings or on a part just created in this batch.
function checkNode(n: unknown): Problem | undefined {
  if (!record(n)) return { rule: 'addNode.node.expected_object' };
  if (typeof n.type !== 'string' || !n.type) return { rule: 'addNode.node.type.unsupported' };
  const fields: Array<keyof PatchNode> = [
    'type',
    'id',
    'label',
    'pos',
    'config',
    'values',
    'panel',
    'style',
    'inside',
    'count',
    'spread',
    'stepped',
  ];
  if (n.type === 'kit.part') fields.push('part');
  if (n.type === 'kit.comment') fields.push('text');
  if (n.type === 'kit.codebox') fields.push('code', 'ports');
  const extra = checkFields(n, fields, 'addNode.node.extra_field');
  if (extra) return extra;
  if (n.id !== undefined && typeof n.id !== 'string')
    return { rule: 'addNode.node.id.expected_string' };
  if (
    n.pos !== undefined &&
    (!record(n.pos) || !Number.isFinite(n.pos.x) || !Number.isFinite(n.pos.y))
  )
    return { rule: 'addNode.node.pos.expected_point' };
  if (n.code !== undefined && typeof n.code !== 'string')
    return { rule: 'addNode.node.code.expected_string' };
  if (n.text !== undefined && typeof n.text !== 'string')
    return { rule: 'addNode.node.text.expected_string' };
  if (n.config !== undefined && !record(n.config))
    return { rule: 'addNode.node.config.expected_object' };
  if (n.values !== undefined) {
    if (!record(n.values)) return { rule: 'addNode.node.values.expected_object' };
    if (!Object.values(n.values).every(portValue))
      return { rule: 'addNode.node.values.expected_number_or_boolean' };
  }
}

const checks: Record<string, (op: Record<string, unknown>) => Problem | undefined> = {
  addNode: op => checkNode(op.node),
  setValue: op => {
    if (typeof op.node !== 'string') return { rule: 'setValue.node.expected_string' };
    if (typeof op.port !== 'string') return { rule: 'setValue.port.expected_string' };
    if (!portValue(op.value)) return { rule: 'setValue.value.expected_number_or_boolean' };
  },
  setConfig: op => {
    if (typeof op.node !== 'string') return { rule: 'setConfig.node.expected_string' };
    if (typeof op.key !== 'string') return { rule: 'setConfig.key.expected_string' };
    if (op.value !== null && typeof op.value !== 'string' && !portValue(op.value))
      return { rule: 'setConfig.value.unsupported' };
  },
  connect: op => {
    if (!port(op.from)) return { rule: 'connect.from.expected_port' };
    if (!port(op.to)) return { rule: 'connect.to.expected_port' };
  },
  disconnectInput: op => (port(op.to) ? undefined : { rule: 'disconnectInput.to.expected_port' }),
  setLook: op => {
    if (!record(op.look)) return { rule: 'setLook.look.expected_object' };
    const { background } = op.look;
    if (background != null) {
      if (!Array.isArray(background)) return { rule: 'setLook.look.background.expected_list' };
      if (!background.every(record))
        return { rule: 'setLook.look.background.layer.expected_object' };
    }
    return checkFields(
      op.look,
      ['tokens', 'background', 'skins', 'css'],
      'setLook.look.extra_field',
    );
  },
  updatePart: op =>
    typeof op.part === 'string'
      ? checkFields(
          op,
          ['op', 'part', 'name', 'doc', 'labels', 'ranges', 'face'],
          'updatePart.extra_field',
        )
      : { rule: 'updatePart.part.expected_string' },
  addControl: op =>
    port(op.for)
      ? checkFields(
          op,
          ['op', 'for', 'publish', 'id', 'type', 'label', 'panel', 'style'],
          'addControl.extra_field',
        )
      : { rule: 'addControl.for.expected_port' },
  addElement: op => {
    if (!record(op.element)) return { rule: 'addElement.element.expected_object' };
    const kind = op.element.kind as ElementKind;
    if (!ELEMENT_KINDS.includes(kind)) return { rule: 'addElement.element.kind.unsupported' };
    return checkFields(
      op.element,
      ['id', 'kind', ...ELEMENT_FIELDS(kind)],
      'addElement.element.extra_field',
    );
  },
  updateElement: op =>
    record(op.set)
      ? checkFields(op.set, ELEMENT_KINDS.flatMap(ELEMENT_FIELDS), 'updateElement.set.extra_field')
      : { rule: 'updateElement.set.expected_object' },
};
export function editRefusal(args: unknown): EditRefusal | undefined {
  if (!record(args) || !Array.isArray(args.ops))
    return { count: 0, rule: 'batch.ops.expected_list' };
  const count = args.ops.length;
  if (!count) return { count, rule: 'batch.ops.empty' };
  for (const [i, op] of args.ops.entries()) {
    const index = i + 1;
    if (!record(op) || typeof op.op !== 'string' || !APPLY_OPS.includes(op.op))
      return { index, count, rule: 'batch.op.unsupported' };
    const problem = Object.hasOwn(checks, op.op) ? checks[op.op]!(op) : undefined;
    if (problem) return { index, count, ...problem };
  }
}

export function musicalChanges(args: unknown) {
  return !editRefusal(args);
}

function editProblem({ rule, extraField }: EditRefusal) {
  const dot = rule.lastIndexOf('.');
  const field = rule.slice(0, dot);
  const check = rule.slice(dot + 1);
  if (check === 'extra_field') {
    const name = extraField && knownField(extraField);
    return name && name !== 'other'
      ? `${field}.${name} is unsupported.`
      : `${field} has an unsupported field.`;
  }
  if (check === 'expected_port') return `${field} needs {node, port}.`;
  if (check === 'expected_point') return `${field} needs numbers {x, y}.`;
  if (check.startsWith('expected_'))
    return `${field} requires a value of type ${check.slice(9).replaceAll('_', ' ')}.`;
  if (check === 'empty') return 'Include at least one operation in ops.';
  return `Unsupported value for ${field}.`;
}

export function editFeedback(refusal: EditRefusal) {
  const { index, count, rule } = refusal;
  const location = index ? `Edit #${index} of ${count} failed. ` : '';
  const guide =
    rule.startsWith('addElement.') || rule.startsWith('updateElement.')
      ? MUSIC_ELEMENT_GUIDE
      : rule.startsWith('addControl.')
        ? CONTROL_GUIDE
        : 'Check the supported operations in kit_apply_ops. Use kit_describe_block for ports and kit_ui_reference for screen elements.';
  return `No changes applied. ${location}${editProblem(refusal)} ${guide} Correct all occurrences and resend the complete batch.`;
}
