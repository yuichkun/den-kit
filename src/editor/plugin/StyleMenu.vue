<script setup lang="ts" generic="T extends string">
// A heading and its add menu. Each instance anchors its popover to its own button.
import { ref, useId } from 'vue';

const props = defineProps<{
  heading: string;
  label: string;
  choices: readonly T[];
  limit: string;
  unavailable?: Partial<Record<T, string>>;
}>();
const emit = defineEmits<{ add: [choice: T] }>();
const menuId = useId();
const menu = ref<HTMLElement>();

function add(choice: T) {
  menu.value?.hidePopover();
  if (props.choices.includes(choice) && !props.unavailable?.[choice]) emit('add', choice);
}
function navigate(event: KeyboardEvent) {
  const buttons = [
    ...(event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('button:enabled'),
  ];
  const index = buttons.indexOf(event.target as HTMLButtonElement);
  const step = event.key === 'ArrowUp' ? -1 : 1;
  buttons[(index + step + buttons.length) % buttons.length]?.focus();
}
</script>

<template>
  <div class="style-heading" :style="{ '--menu-anchor': '--add-' + menuId }">
    <h3>{{ heading }}</h3>
    <button
      type="button"
      :popovertarget="menuId"
      aria-haspopup="menu"
      :aria-label="label"
      :title="choices.length ? label : limit"
      :disabled="!choices.length"
    >
      +
    </button>
    <div
      :id="menuId"
      ref="menu"
      class="style-menu"
      popover
      role="menu"
      :aria-label="label"
      @keydown.down.prevent.stop="navigate"
      @keydown.up.prevent.stop="navigate"
      @keydown.esc.stop
    >
      <button
        v-for="(option, i) in choices"
        :key="option"
        type="button"
        role="menuitem"
        :autofocus="i === 0"
        :disabled="!!unavailable?.[option]"
        :title="unavailable?.[option]"
        @click="add(option)"
      >
        {{ option }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.style-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 10px;
}
.style-heading h3 {
  margin: 0;
}
.style-heading > button {
  anchor-name: var(--menu-anchor);
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  font-size: 16px;
  background: transparent;
}
.style-menu {
  position-anchor: var(--menu-anchor);
  inset: auto;
  top: anchor(bottom);
  right: anchor(right);
  position-try-fallbacks: flip-block;
  margin: 4px 0;
  padding: 4px;
  min-width: 126px;
  background: var(--app-card);
  border: 1px solid var(--line-subtle);
  border-radius: var(--radius-panel);
  box-shadow: var(--shadow-menu);
}
.style-menu button {
  display: block;
  width: 100%;
  padding: 6px 10px;
  background: transparent;
  border: 0;
  text-align: left;
}
</style>
