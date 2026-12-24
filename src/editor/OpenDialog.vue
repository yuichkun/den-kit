<script setup lang="ts">
// Asks before a file the person opens with den-kit from their system replaces the work (opened-files.ts).
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { useSession } from './context.ts';
import { holdKeys } from './keys.ts';

defineProps<{ /** The file's name. */ name: string }>();
const emit = defineEmits<{ answer: [open: boolean] }>();
const session = useSession();
const dialog = ref<HTMLDialogElement | null>(null);
/** The rest of the page is inert while the dialog is open, so App.vue shows its notices in here. */
defineExpose({ dialog });

let releaseKeys: (() => void) | undefined;
onMounted(() => {
  releaseKeys = holdKeys(() => {});
  dialog.value!.showModal();
  // den-kit can come to the front while the person types in another app: a key pressed then replaces nothing.
  dialog.value!.focus();
});
onBeforeUnmount(() => {
  releaseKeys?.();
  dialog.value?.close();
});
</script>

<template>
  <dialog
    ref="dialog"
    tabindex="-1"
    aria-modal="true"
    aria-labelledby="open-dialog-title"
    aria-describedby="open-dialog-replaces"
    data-testid="open-dialog"
    @cancel.prevent="emit('answer', false)"
  >
    <h2 id="open-dialog-title">
      Open <span class="as-written">{{ name }}</span
      >?
    </h2>
    <p id="open-dialog-replaces">
      This will replace “<span class="as-written">{{ session.doc.value.name }}</span
      >” and its autosave.
    </p>
    <div class="actions">
      <button @click="emit('answer', false)">Cancel</button>
      <button class="primary" @click="emit('answer', true)">Open</button>
    </div>
  </dialog>
</template>

<style scoped>
dialog {
  width: min(460px, 94vw);
  max-height: 90vh;
  padding: 24px;
  background: var(--app-chrome);
  border: 1px solid var(--line-subtle);
  border-radius: var(--radius-panel);
  box-shadow: var(--shadow-dialog);
  color: var(--text-primary);
  overflow: auto;
  overflow-wrap: anywhere;
}
dialog:focus {
  outline: none;
}
dialog::backdrop {
  background: color-mix(in srgb, var(--app-canvas) 60%, transparent);
}
h2 {
  margin: 0 0 8px;
  font: var(--weight-title) 20px var(--font-control);
  text-transform: var(--case-control);
  letter-spacing: var(--tracking-control);
}
p {
  margin: 0;
  font-size: 14px;
  line-height: 1.55;
}
.actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 20px;
}
.actions button {
  padding: 8px 18px;
}
</style>
