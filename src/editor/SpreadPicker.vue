<script setup lang="ts">
// Pick a layout for the copies of one parameter. The little bars illustrate
// each option, while the editable preview in StackSection shows the work.
import { ref, watch } from 'vue';
import { SPREAD_KINDS, type SpreadKind } from '../work/schema.ts';
import type { PortDef } from '../work/catalog.ts';

type Choice = SpreadKind | 'same';
const kinds: readonly Choice[] = ['same', ...SPREAD_KINDS];
const names: Record<Choice, string> = {
  same: 'No spread',
  range: 'Range',
  random: 'Random',
  harmonic: 'Harmonic',
  each: 'Draw',
};
const shapes: Record<Choice, number[]> = {
  same: [10, 10, 10, 10, 10],
  range: [4, 8, 12, 16, 20],
  random: [12, 19, 6, 14, 9],
  harmonic: [4, 11, 15, 18, 20],
  each: [5, 13, 18, 13, 5],
};
const props = defineProps<{ port: PortDef; connected: boolean; kind: Choice; open: boolean }>();
const emit = defineEmits<{ toggle: []; choose: [kind: Choice] }>();
const trigger = ref<HTMLButtonElement>();
const preview = ref<Choice>();
watch(
  () => props.open,
  () => {
    preview.value = undefined;
  },
);
function choose(kind: Choice) {
  trigger.value?.focus({ preventScroll: true });
  emit('choose', kind);
}
</script>

<template>
  <div class="spread-line">
    <span class="name">{{ port.label ?? port.id }}</span>
    <span
      v-if="connected"
      class="cable"
      data-spread-cable
      title="A cable supplies the signal. The bars preview the spread using the stored value."
    >
      <svg
        role="img"
        aria-label="Cable connected"
        width="15"
        height="15"
        viewBox="0 0 18 18"
        stroke="currentColor"
        stroke-width="1.5"
        fill="none"
        stroke-linejoin="round"
        stroke-linecap="round"
      >
        <path
          d="M2 5h5v3H2zM3.25 2v3m2.5-3v3M4.5 8v5a2.25 2.25 0 0 0 4.5 0V5a2.25 2.25 0 0 1 4.5 0v5M11 10h5v3h-5zM12.25 13v3m2.5-3v3"
        />
      </svg>
    </span>
    <button
      ref="trigger"
      class="choice"
      :data-spread-kind="port.id"
      :aria-expanded="open"
      :aria-label="`${port.label ?? port.id} spread: ${names[kind]}`"
      @click="emit('toggle')"
    >
      {{ names[kind] }}
      <svg
        width="12"
        height="12"
        viewBox="0 0 12 12"
        stroke="currentColor"
        fill="none"
        aria-hidden="true"
      >
        <path d="M2 4l4 4 4-4" stroke-width="1.5" />
      </svg>
    </button>
  </div>
  <div
    v-if="open"
    class="options"
    data-stack-options
    role="group"
    :aria-label="`Spread for ${port.label ?? port.id}`"
    @mouseleave="preview = undefined"
    @keydown.esc.stop.prevent="
      trigger?.focus();
      emit('toggle');
    "
  >
    <button
      v-for="option of kinds"
      :key="option"
      :data-kind="option"
      :aria-label="names[option]"
      :aria-pressed="kind === option"
      :title="names[option]"
      @mouseenter="preview = option"
      @focus="preview = option"
      @blur="preview = undefined"
      @click="choose(option)"
    >
      <svg width="28" height="22" viewBox="0 0 28 22" aria-hidden="true" fill="currentColor">
        <rect
          v-for="(h, k) of shapes[option]"
          :key="k"
          :x="k * 6"
          :y="21 - h"
          width="4"
          :height="h"
        />
      </svg>
    </button>
    <span class="hint">{{ names[preview ?? kind] }}</span>
  </div>
</template>

<style scoped>
.spread-line {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  min-height: 28px;
}
.name {
  min-width: 0;
  overflow-wrap: anywhere;
}
.cable {
  display: flex;
  color: var(--text-muted);
}
.spread-line .choice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex: none;
  margin-left: auto;
  min-width: 110px;
  min-height: 26px;
  background: var(--field-fill);
  border: var(--field-line);
  padding-inline: 7px;
}
.choice[aria-expanded='true'] svg {
  transform: rotate(180deg);
}
.options {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 4px;
  margin-top: 6px;
}
.options button {
  display: grid;
  place-items: center;
  height: 36px;
  padding: 0;
  border: 0;
  color: var(--text-muted);
  background: var(--app-field);
}
.options button[aria-pressed='true'] {
  color: var(--text-on-ink);
  background: var(--ink);
}
.options button:hover:not([aria-pressed='true']) {
  color: var(--accent-text);
  background: var(--app-field);
  box-shadow: inset 0 0 0 1px var(--accent-text);
}
.hint {
  grid-column: 1/-1;
  text-align: center;
  color: var(--text-muted);
  font-size: 12px;
}
</style>
