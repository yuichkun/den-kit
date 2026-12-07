<script setup lang="ts">
// A Comment module's text on the patch, written where it is read: a double-click on it, or
// Enter while it is the only module selected, opens it for typing. Leaving the field or ⌘Enter
// saves it as one setText; Esc leaves the text as it was.
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useSession } from './context.ts';
import { typing } from './clipboard.ts';
import { claimEnter, codeEditorOpen, startScreenOpen } from './keys.ts';

const props = defineProps<{ id: string; text: string }>();
const session = useSession();
const draft = ref<string | null>(null);
const field = ref<HTMLTextAreaElement | null>(null);

function start() {
  draft.value = props.text;
  void nextTick(() => {
    field.value?.focus();
    field.value?.select();
  });
}
function end(save: boolean) {
  const text = draft.value;
  if (text === null) return;
  draft.value = null;
  if (!save || text === props.text || !session.doc.value.nodes[props.id]) return;
  const r = session.commit([{ op: 'setText', node: props.id, text }], { label: 'Comment' });
  if (!r.ok) session.toast('warn', r.error.message);
}
function key(e: KeyboardEvent) {
  if (e.isComposing) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    end(false);
  } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    end(true);
  }
}
/** Enter on this comment, the only module selected, opens it (claimed before the AI panel takes Enter for its prompt). */
function onEnter(e: KeyboardEvent): boolean {
  if (
    e.key !== 'Enter' ||
    e.metaKey ||
    e.ctrlKey ||
    e.altKey ||
    e.shiftKey ||
    e.isComposing ||
    e.defaultPrevented ||
    draft.value !== null ||
    typing(e) ||
    document.querySelector('[data-testid=palette-search]') ||
    startScreenOpen() ||
    codeEditorOpen() ||
    session.selection.value.length !== 1 ||
    session.selection.value[0] !== props.id
  )
    return false;
  e.preventDefault();
  start();
  return true;
}
// The AI panel offers Enter here before jumping to its prompt; without the panel, the window listener takes it.
const releaseEnter = claimEnter(onEnter);
onMounted(() => window.addEventListener('keydown', onEnter, true));
onBeforeUnmount(() => {
  releaseEnter();
  window.removeEventListener('keydown', onEnter, true);
});
</script>

<template>
  <textarea
    v-if="draft !== null"
    ref="field"
    v-model="draft"
    class="note-edit nodrag nopan nowheel"
    data-testid="comment-edit"
    aria-label="Comment text"
    spellcheck="false"
    maxlength="2000"
    :rows="Math.max(2, draft.split('\n').length)"
    @keydown="key"
    @blur="end(true)"
    @pointerdown.stop
    @dblclick.stop
  />
  <div v-else class="note" title="Double-click, or press Enter, to write" @dblclick.stop="start">
    {{ text || 'Comment' }}
  </div>
</template>

<style scoped>
.note {
  white-space: pre-wrap;
  color: var(--note-text);
  font-size: 12px;
  padding: 4px 6px;
  max-width: 220px;
}
.note-edit {
  display: block;
  width: 100%;
  min-width: 148px;
  max-width: 220px;
  box-sizing: border-box;
  resize: none;
  font: inherit;
  font-size: 12px;
  padding: 2px 4px;
  color: var(--note-text);
  background: var(--note-body);
  border: 2px solid var(--selection);
}
</style>
