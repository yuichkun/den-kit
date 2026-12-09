<script setup lang="ts">
// Compact drag-to-change value for an unconnected input (an AudioParam).
// Horizontal drag changes it (shift = fine), double-click to type (Enter or
// leaving the field sets it; Esc or an empty field leaves it as it was). The field
// opens focused, with the value selected: `autofocus` works once per page, and keys
// that miss the field reach the patch, where Backspace deletes the selected module.
import { computed, nextTick, ref } from 'vue';
import { clampPortValue, type PortDef } from '../work/catalog.ts';
import { knobConfig } from '../screen/controls.ts';
import { useSession } from './context.ts';
import { formatValue, parseValue } from './grid-style.ts';
import { composing } from './keys.ts';

const props = defineProps<{ node: string; port: PortDef; value: number | boolean | undefined }>();
const session = useSession();
const editing = ref(false);
const text = ref('');
const input = ref<HTMLInputElement>();
// The plugin's knobs' range: a log input that would start at 0 drags from a small step (1 ms for a time).
const min = computed(() => knobConfig(props.port).min);
const max = computed(() => knobConfig(props.port).max);
const log = computed(() => props.port.scale === 'log' && min.value > 0);
const shown = computed(() => {
  if (props.port.type === 'gate') return props.value ? 'on' : 'off';
  return formatValue(Number(props.value ?? props.port.default ?? 0), props.port.unit);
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
  if (props.port.type === 'gate') {
    set(!props.value);
    return;
  }
  if (e.button !== 0) return;
  e.stopPropagation();
  const el = e.currentTarget as HTMLElement;
  el.setPointerCapture(e.pointerId);
  const gesture = `drag-${props.node}-${props.port.id}-${Date.now()}`;
  const startX = e.clientX,
    v0 = Number(props.value ?? props.port.default ?? 0);
  const u0 = log.value
    ? Math.log(Math.max(v0, min.value) / min.value) / Math.log(max.value / min.value)
    : (v0 - min.value) / (max.value - min.value || 1);
  const move = (m: PointerEvent) => {
    const u = Math.min(1, Math.max(0, u0 + (m.clientX - startX) / (m.shiftKey ? 1200 : 240)));
    const v = log.value
      ? min.value * (max.value / min.value) ** u
      : min.value + (max.value - min.value) * u;
    set(Number(v.toPrecision(5)), gesture);
  };
  const up = () => {
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', up);
  };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up);
}
async function startEdit() {
  if (props.port.type === 'gate') return;
  text.value = String(props.value ?? props.port.default ?? '');
  editing.value = true;
  await nextTick();
  input.value?.focus();
  input.value?.select();
}
function finish() {
  if (!editing.value) return; // Esc cancelled: the blur that follows keeps the value
  editing.value = false;
  if (!text.value.trim()) return; // nothing typed: the value stays (Number('') is 0)
  const port = props.port;
  const name = port.label ?? port.id;
  const value = parseValue(text.value, port.unit);
  if (value === undefined) {
    session.toast('warn', `"${text.value}" is not a value for ${name}.`);
    return;
  }
  const bounded = clampPortValue(port, value);
  if (set(bounded) && bounded !== value) {
    const direction = bounded < value ? 'up' : 'down';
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
    v-model="text"
    class="value-input nodrag"
    @keydown.enter="!composing($event) && finish()"
    @keydown.escape="!composing($event) && (editing = false)"
    @blur="finish"
  />
  <span
    v-else
    class="value-field nodrag"
    :class="{ gate: port.type === 'gate', on: port.type === 'gate' && !!value }"
    :title="`${port.id}: drag to change, double-click to type`"
    @pointerdown="down"
    @dblclick.stop="startEdit"
    >{{ shown }}</span
  >
</template>

<style scoped>
.value-field {
  display: inline-block;
  min-width: 64px;
  text-align: right;
  padding: 2px 8px;
  border-radius: var(--radius-control);
  background: var(--app-field);
  color: var(--accent-text);
  cursor: ew-resize;
  font-variant-numeric: tabular-nums;
  font-size: 12px;
}
.value-field.gate {
  cursor: pointer;
  color: var(--text-muted);
}
.value-field.gate.on {
  color: var(--state-warn);
}
.value-input {
  width: 64px;
  font-size: 11px;
  padding: 0 3px;
}
</style>
