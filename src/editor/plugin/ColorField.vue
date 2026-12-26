<script setup lang="ts">
// A colour: a look token (accent, fg…), #hex, rgb()/hsl() or a CSS name. The
// swatch opens the system picker; the text takes anything valid; × goes back to
// the default. Changes go out as you pick (`live`) and when done.
import { computed, useId } from 'vue';
import { draftText } from '../inspector-draft.ts';
import { COLOR_TOKENS, TOKEN_DOC, colorCycle, isColor, type ColorToken } from '../../work/ui.ts';
import { composing } from '../keys.ts';
import { THEME_TOKENS } from '../../work/themes.ts';
import { useSession } from '../context.ts';
import { resolveColour } from './colour-preview.ts';

const props = defineProps<{
  value?: string;
  label?: string;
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
const { text, cancel, changed } = draftText(() => props.value ?? '');
const valid = computed(() => !text.value || isColor(text.value));
const session = useSession();
/** A control's overrides refer to each other first, then inherit the plugin's colours. */
const swatch = computed(() => {
  const { panel, ui } = session.doc.value;
  const local = props.tokens ? resolveColour(props.value, props.tokens) : props.value;
  const color = resolveColour(local ?? props.placeholder, {
    ...THEME_TOKENS[panel.theme],
    ...ui.look.tokens,
  });
  return isColor(color) ? color : '#888888';
});
function commitText() {
  if (!changed.value) return;
  if (!text.value) emit('update', null, true);
  else if (isColor(text.value)) {
    emit('update', text.value, true);
    if (props.token && colorCycle(props.tokens ?? {}, props.token, text.value))
      text.value = props.value ?? '';
  }
}
</script>

<template>
  <span class="color-field" :class="{ palette: token }">
    <input
      class="swatch"
      type="color"
      :aria-label="label"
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
      :aria-label="label"
      :placeholder="placeholder"
      :list="list"
      spellcheck="false"
      :data-committed="value ?? ''"
      @change="commitText"
      @keydown.escape="cancel"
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
      <option v-for="t in choices" :key="t" :value="t" :label="TOKEN_DOC[t]" />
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
.palette {
  display: grid;
  grid-template-columns: 22px minmax(0, 1fr) 18px;
  gap: 3px;
}
.swatch {
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid var(--line-subtle);
  border-radius: var(--radius-control);
  background: none;
  flex: none;
  cursor: pointer;
}
.swatch::-webkit-color-swatch-wrapper {
  padding: 0;
}
.swatch::-webkit-color-swatch {
  border: 0;
}
.text {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.palette .text {
  padding-inline: 3px;
  font: 12px var(--font-mono);
}
.text::placeholder {
  color: var(--text-muted);
}
.text.bad {
  border-color: var(--state-danger);
}
.clear {
  padding: 0;
  width: 18px;
  height: 24px;
  border: 0;
  color: var(--text-muted);
  background: transparent;
  font-size: 15px;
}
</style>
