<script setup lang="ts">
// Compact drag-to-change value for an unconnected input (an AudioParam).
// Horizontal drag changes it (shift = fine), double-click to type (Enter or
// leaving the field sets it; Esc or an empty field leaves it as it was). The field
// opens focused, with the value selected: `autofocus` works once per page, and keys
// that miss the field reach the patch, where Backspace deletes the selected module.
import { computed, nextTick, ref } from 'vue';
import { clampPortValue, type PortDef } from '../work/catalog.ts';
import { patchKnobRange } from './patch-knob.ts';
import { useSession } from './context.ts';
import { formatValue, parseValue } from './grid-style.ts';
import { composing } from './keys.ts';
import { vDraft } from './inspector-draft.ts';

const props = defineProps<{
  node: string;
  port: PortDef;
  value: number | boolean | undefined;
  showNumber?: boolean;
}>();
const session = useSession();
const editing = ref(false);
const editableValue = computed(() => String(props.value ?? props.port.default ?? ''));
const input = ref<HTMLInputElement>();
const shown = computed(() => {
  if (props.port.type === 'gate') return props.value ? 'on' : 'off';
  const value = Number(props.value ?? props.port.default ?? 0);
  if (props.port.integer) return props.port.unit ? `${value} ${props.port.unit}` : String(value);
  if (props.showNumber && !props.port.unit) return String(Number(value.toPrecision(6)));
  return formatValue(value, props.port.unit);
});
const set = (value: number | boolean, gesture?: string) => {
  const r = session.commit(
    [{ op: 'setValue', node: props.node, port: props.port.id, value, clamp: true }],
    { gesture, label: `Set ${props.node}.${props.port.id}` },
  );
  if (!r.ok) session.toast('warn', r.error.message);
  return r.ok;
};
function down(e: PointerEvent) {
  if (e.button !== 0) return;
  if (props.port.type === 'gate') {
    set(!props.value);
    return;
  }
  e.stopPropagation();
  const el = e.currentTarget as HTMLElement;
  el.setPointerCapture(e.pointerId);
  const gesture = `drag-${props.node}-${props.port.id}-${Date.now()}`;
  const startX = e.clientX,
    v0 = Number(props.value ?? props.port.default ?? 0);
  const range = patchKnobRange(props.port);
  const u0 = range.position(v0);
  const move = (m: PointerEvent) => {
    if (m.pointerId !== e.pointerId) return;
    if ((m.buttons & 1) === 0) return up();
    const u = u0 + (m.clientX - startX) / (m.shiftKey ? 1200 : 240);
    set(range.valueAt(u, 5), gesture);
  };
  const up = () => {
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', up);
    el.removeEventListener('pointercancel', up);
    el.removeEventListener('lostpointercapture', up);
  };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  el.addEventListener('lostpointercapture', up);
}
async function startEdit() {
  if (props.port.type === 'gate') return;
  editing.value = true;
  await nextTick();
  input.value?.focus();
  input.value?.select();
}
function finish(e: Event) {
  if (!editing.value) return; // Esc cancelled: the blur that follows keeps the value
  editing.value = false;
  const text = (e.target as HTMLInputElement).value;
  if (!text.trim() || text === editableValue.value) return;
  const port = props.port;
  const name = port.label ?? port.id;
  const value = parseValue(text, port.unit);
  if (value === undefined) {
    session.toast('warn', `"${text}" is not a value for ${name}.`);
    return;
  }
  const rounded = port.integer ? Math.round(value) : value;
  const bounded = clampPortValue(port, rounded);
  if (set(bounded) && bounded !== rounded) {
    const direction = bounded < rounded ? 'up' : 'down';
    session.toast(
      'warn',
      `${name} goes ${direction} to ${formatValue(bounded, port.unit)}; it is set to that.`,
    );
  }
}
</script>

<template>
  <input
    v-if="editing"
    ref="input"
    v-draft="[node, editableValue]"
    type="text"
    :aria-label="port.label ?? port.id"
    class="value-input nodrag"
    @keydown.enter="!composing($event) && finish($event)"
    @keydown.escape="!composing($event) && (editing = false)"
    @blur="finish"
  />
  <span
    v-else
    class="value-field nodrag"
    :class="{ gate: port.type === 'gate', on: port.type === 'gate' && !!value }"
    :title="
      port.type === 'gate'
        ? `${port.id}: click to toggle`
        : `${port.id}: drag to change, double-click to type`
    "
    @pointerdown="down"
    @dblclick.stop="startEdit"
    >{{ shown }}</span
  >
</template>

<style scoped>
.value-field,
.value-input {
  min-width: 0;
  width: 100%;
  min-height: 26px;
  text-align: right;
  padding: 3px 4px;
  border: var(--field-line);
  border-radius: var(--radius-control);
  background: var(--field-fill);
  font-variant-numeric: tabular-nums;
  font-size: 12px;
}
.value-field {
  display: grid;
  align-items: center;
  white-space: nowrap;
  color: var(--accent-text);
  cursor: ew-resize;
  touch-action: none;
}
.value-field.gate {
  cursor: pointer;
  color: var(--text-muted);
}
.value-field.gate.on {
  color: var(--state-warn);
}
</style>
