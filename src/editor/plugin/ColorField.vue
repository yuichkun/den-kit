<script setup lang="ts">
// A colour: a look token (accent, fg…), #hex, rgb()/hsl() or a CSS name. The
// swatch opens the system picker; the text takes anything valid; × goes back to
// the default. Changes go out as you pick (`live`) and when done.
import { computed, ref, useId, watch } from 'vue';
import { COLOR_TOKENS, colorCycle, isColor, type ColorToken } from '../../work/ui.ts';
import { composing } from '../keys.ts';
import { THEME_TOKENS } from '../../work/themes.ts';
import { useSession } from '../context.ts';

const props = defineProps<{
  value?: string;
  placeholder?: string;
  clearable?: boolean;
  token?: string;
  tokens?: Partial<Record<ColorToken, string>>;
}>();
const list = useId();
const choices = computed(() =>
  COLOR_TOKENS.filter(t => !props.token || !colorCycle(props.tokens ?? {}, props.token, t)),
);
const emit = defineEmits<{ (e: 'update', value: string | null, done: boolean): void }>();
const text = ref(props.value ?? '');
watch(
  () => props.value,
  v => {
    text.value = v ?? '';
  },
);
const valid = computed(() => !text.value || isColor(text.value));
const session = useSession();
/** Resolve the work's colour names before passing a CSS colour to the system picker. */
const swatch = computed(() => {
  const { panel, ui } = session.doc.value;
  let color = props.value ?? props.placeholder;
  // A reference chain can visit each token at most once.
  for (let i = 0; i <= COLOR_TOKENS.length; i++) {
    const token = COLOR_TOKENS.find(t => t === color);
    if (!token) return isColor(color) ? color : '#888888';
    color = ui.look.tokens[token] ?? THEME_TOKENS[panel.theme][token];
  }
  return '#888888';
});
function commitText() {
  if (!text.value) emit('update', null, true);
  else if (isColor(text.value)) {
    emit('update', text.value, true);
    if (props.token && colorCycle(props.tokens ?? {}, props.token, text.value))
      text.value = props.value ?? '';
  }
}
</script>

<template>
  <span class="color-field">
    <input
      class="swatch"
      type="color"
      :value="swatch"
      :title="value ?? placeholder ?? ''"
      @input="emit('update', ($event.target as HTMLInputElement).value, false)"
      @change="emit('update', ($event.target as HTMLInputElement).value, true)"
    />
    <input
      v-model="text"
      class="text"
      :class="{ bad: !valid }"
      type="text"
      :placeholder="placeholder"
      :list="list"
      spellcheck="false"
      :data-committed="value ?? ''"
      @change="commitText"
      @keydown.enter="!composing($event) && commitText()"
    />
    <button
      v-if="clearable !== false && value"
      type="button"
      class="clear"
      title="Back to the default"
      @click="emit('update', null, true)"
    >
      ×
    </button>
    <datalist :id="list">
      <option v-for="t in choices" :key="t" :value="t" />
    </datalist>
  </span>
</template>

<style scoped>
.color-field {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 1;
  min-width: 0;
}
.swatch {
  width: 26px;
  height: 24px;
  padding: 0;
  border: 1px solid var(--line-subtle);
  border-radius: var(--radius-control);
  background: none;
  flex: none;
  cursor: pointer;
}
.text {
  flex: 1;
  min-width: 0;
  font-size: 13px;
}
.text.bad {
  border-color: var(--state-danger);
}
.clear {
  padding: 0 6px;
  font-size: 13px;
}
</style>
