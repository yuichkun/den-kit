<script setup lang="ts">
// An in-place edit is one setText when the person leaves the field or presses the save shortcut.
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { useKeys, useSession } from './context.ts';
import { composing } from './keys.ts';

const props = defineProps<{ id: string }>();
const emit = defineEmits<{ close: [] }>();
const session = useSession();
const keyName = useKeys();
const field = ref<HTMLTextAreaElement | null>(null);
const epoch = session.loadEpoch.value;
const original = session.doc.value.nodes[props.id]?.text ?? '';
const draft = ref(original);
let closed = false;

function end(save: boolean) {
  if (closed) return;
  closed = true;
  emit('close');
  if (!save || epoch !== session.loadEpoch.value || draft.value === original) return;
  const node = session.doc.value.nodes[props.id];
  if (node?.type !== 'kit.comment' || node.text === draft.value) return;
  if (
    (node.text ?? '') !== original &&
    !confirm('The comment changed while you were typing. Replace it with your text?')
  )
    return;
  const r = session.commit([{ op: 'setText', node: props.id, text: draft.value }], {
    label: 'Comment',
  });
  if (!r.ok) session.toast('warn', r.error.message);
}
function key(e: KeyboardEvent) {
  if (composing(e)) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    end(false);
  } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    end(true);
  }
}
// A replacement can give another module the same id.
const off = session.onTransaction(tx => {
  if (tx.ops.some(op => op.op === 'removeNode' && op.node.id === props.id)) end(false);
});
function leavePage() {
  end(true);
}
onMounted(() => {
  field.value?.focus();
  field.value?.select();
  window.addEventListener('pagehide', leavePage, true);
});
onBeforeUnmount(() => {
  end(false);
  off();
  window.removeEventListener('pagehide', leavePage, true);
});
</script>

<template>
  <textarea
    ref="field"
    v-model="draft"
    class="as-written nodrag nopan nowheel"
    data-testid="comment-edit"
    aria-label="Comment text"
    :title="`${keyName('mod+Enter')} to save, Esc to cancel`"
    spellcheck="false"
    maxlength="2000"
    rows="2"
    @keydown="key"
    @blur="end(true)"
    @pointerdown.stop
    @dblclick.stop
  />
</template>

<style scoped>
textarea {
  width: 100%;
  min-height: 3.5em;
  max-height: 12em;
  field-sizing: content;
  resize: none;
  font-size: 12px;
  padding: 4px 6px;
  color: var(--note-text);
  background: var(--note-body);
}
</style>
