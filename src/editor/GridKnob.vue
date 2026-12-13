<script setup lang="ts">
// A knob inside a module: a disc with a pointer, a 270° track and an arc in the value's
// color, all from the module's colors (KitNode). Vertical drag (Shift = fine), wheel,
// double-click resets. Emits one gesture id per drag so history merges it. A drag ends
// when it is let go, also when the release is lost: on a move with the main button up,
// or when the browser takes the pointer capture away.
import { computed, ref } from 'vue';
import { clampPortValue, type PortDef } from '../work/catalog.ts';
import { patchKnobRange } from './patch-knob.ts';
import { formatValue } from './grid-style.ts';

const props = withDefaults(
  defineProps<{
    value: number;
    port: PortDef;
    size?: 'big' | 'small';
    color?: string;
    label?: string;
    published?: boolean;
    bipolar?: boolean;
    disabled?: boolean;
  }>(),
  { size: 'big', color: 'var(--knob-arc, var(--accent))' },
);
const emit = defineEmits<{ (e: 'change', value: number, gesture: string): void }>();
const active = ref(false);
const hover = ref(false);
const range = computed(() => patchKnobRange(props.port));
const u = computed(() => range.value.position(props.value));
const D = computed(() => (props.size === 'big' ? 46 : 26));
const R = computed(() => D.value / 2 - (props.size === 'big' ? 3 : 2.5));
const polar = (deg: number, r: number) => {
  const a = ((deg - 90) * Math.PI) / 180;
  return [D.value / 2 + r * Math.cos(a), D.value / 2 + r * Math.sin(a)];
};
const arc = (a0: number, a1: number, r = R.value) => {
  if (Math.abs(a1 - a0) < 0.5) return '';
  const [x0, y0] = polar(Math.min(a0, a1), r),
    [x1, y1] = polar(Math.max(a0, a1), r);
  return `M${x0} ${y0} A${r} ${r} 0 ${Math.abs(a1 - a0) > 180 ? 1 : 0} 1 ${x1} ${y1}`;
};
const dialAngle = (position: number) => -135 + 270 * Math.min(1, Math.max(0, position));
const angle = computed(() => dialAngle(u.value));
const zeroAngle = computed(() =>
  props.bipolar || (range.value.min < 0 && range.value.max > 0)
    ? dialAngle(range.value.position(0))
    : -135,
);
const pointer = computed(() => {
  const inner = props.size === 'big' ? R.value * 0.12 : R.value * 0.2;
  const [x0, y0] = polar(angle.value, inner);
  const [x1, y1] = polar(angle.value, R.value * (props.size === 'big' ? 0.62 : 0.62));
  return { x0, y0, x1, y1 };
});
const shown = computed(() => formatValue(props.value, props.port.unit));

function down(e: PointerEvent) {
  if (props.disabled || e.button !== 0) return;
  e.stopPropagation();
  e.preventDefault();
  const el = e.currentTarget as Element;
  el.setPointerCapture(e.pointerId);
  active.value = true;
  const gesture = `knob-${Math.random().toString(36).slice(2)}`;
  const y0 = e.clientY,
    u0 = u.value;
  const move = (m: PointerEvent) => {
    if (m.pointerId !== e.pointerId) return;
    if ((m.buttons & 1) === 0) return up();
    emit(
      'change',
      range.value.valueAt(u0 + (y0 - m.clientY) / (m.shiftKey ? 900 : 180), 6),
      gesture,
    );
  };
  const up = () => {
    active.value = false;
    el.removeEventListener('pointermove', move as EventListener);
    el.removeEventListener('pointerup', up);
    el.removeEventListener('pointercancel', up);
    el.removeEventListener('lostpointercapture', up);
  };
  el.addEventListener('pointermove', move as EventListener);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  el.addEventListener('lostpointercapture', up);
}
function wheel(e: WheelEvent) {
  if (props.disabled) return;
  if (e.ctrlKey || e.metaKey) return;
  const direction = Math.sign(e.deltaY || (e.shiftKey ? e.deltaX : 0));
  if (!direction) return;
  e.preventDefault();
  e.stopPropagation();
  emit(
    'change',
    props.port.integer
      ? clampPortValue(
          props.port,
          props.value - direction * Math.sign(range.value.max - range.value.min),
        )
      : range.value.valueAt(u.value - direction * (e.shiftKey ? 0.005 : 0.02), 6),
    `wheel-${Math.floor(Date.now() / 600)}`,
  );
}
function reset() {
  if (!props.disabled) emit('change', Number(props.port.default ?? 0), `reset-${Date.now()}`);
}
</script>

<template>
  <div
    class="grid-knob nodrag nowheel"
    :class="[size, { active, disabled }]"
    :title="(label ? `${label}: ${shown}` : shown) + (published ? ' · Published to UI' : '')"
    @pointerenter="hover = true"
    @pointerleave="hover = false"
  >
    <svg
      :width="D"
      :height="D"
      :viewBox="`0 0 ${D} ${D}`"
      @pointerdown="down"
      @wheel="wheel"
      @dblclick.stop="reset"
    >
      <path :d="arc(-135, 135)" class="track" :stroke-width="size === 'big' ? 4 : 3" />
      <path
        :d="arc(zeroAngle, angle)"
        :style="{ stroke: color }"
        :stroke-width="size === 'big' ? 4 : 3"
        fill="none"
        stroke-linecap="butt"
      />
      <circle
        :cx="D / 2"
        :cy="D / 2"
        :r="R - (size === 'big' ? 5 : 4)"
        :class="size === 'big' ? 'disc-big' : 'disc-small'"
      />
      <line
        :x1="pointer.x0"
        :y1="pointer.y0"
        :x2="pointer.x1"
        :y2="pointer.y1"
        :class="size === 'big' ? 'ptr-big' : 'ptr-small'"
      />
    </svg>
    <div
      v-if="size === 'big' && label !== undefined"
      class="label"
      :class="{ live: active || hover }"
    >
      <span class="name">
        <i v-if="published" class="ui-mark" :data-published-port="port.id" aria-hidden="true"></i>
        <span>{{ label }}</span>
      </span>
      <span v-if="active || hover" class="value">{{ shown }}</span>
    </div>
  </div>
</template>

<style scoped>
.grid-knob {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1px;
  user-select: none;
}
.grid-knob svg {
  cursor: ns-resize;
  display: block;
  overflow: visible;
}
.grid-knob.disabled svg {
  cursor: default;
  opacity: 0.4;
}
.track {
  stroke: color-mix(in srgb, var(--mod-ink, var(--text-primary)) 22%, transparent);
  fill: none;
}
.disc-big {
  fill: var(--mod-ink, var(--text-primary));
}
.disc-small {
  fill: color-mix(
    in srgb,
    var(--mod-ink, var(--text-primary)) 16%,
    var(--mod-fill, var(--app-chrome))
  );
  stroke: color-mix(in srgb, var(--mod-ink, var(--text-primary)) 30%, transparent);
  stroke-width: 1;
}
.ptr-big {
  stroke: var(--mod-fill, var(--app-chrome));
  stroke-width: 3;
  stroke-linecap: round;
}
.ptr-small {
  stroke: var(--mod-ink, var(--text-primary));
  stroke-width: 2;
  stroke-linecap: round;
}
.label {
  position: relative;
  display: flex;
  justify-content: center;
  font-size: 12px;
  color: var(--mod-ink, var(--text-primary));
  white-space: nowrap;
  line-height: 14px;
  min-width: 40px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.name {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.big:not(:only-child) .name:has(.ui-mark) {
  max-width: 46px;
}
.name .ui-mark {
  width: 13px;
  height: 13px;
}
.name span {
  overflow: hidden;
  text-overflow: ellipsis;
}
.label.live {
  color: var(--mod-value, var(--accent-text));
}
/* Keep the name's space in the row, even when the value is wider than the dial. */
.label.live .name {
  visibility: hidden;
}
.value {
  position: absolute;
  z-index: 1;
  pointer-events: none;
  letter-spacing: -0.05em;
  background: var(--mod-fill);
}
/* An end dial has a neighbor on just one side. Let a long value extend outward,
   leaving 2px of the 8px gap beside a full-width name on the next dial. */
.big:first-child:not(:only-child) .value {
  translate: min(0px, 29px - 50%) 0;
}
.big:last-child:not(:only-child) .value {
  translate: max(0px, 50% - 29px) 0;
}
.active .disc-big {
  fill: var(--knob-arc, var(--accent));
}
</style>
