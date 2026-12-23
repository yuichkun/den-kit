<script setup lang="ts">
// den-kit's question about the data it may send (src/host/consent.ts), over everything else until the
// person answers: each kind the host can send, unchecked, the receiver's privacy policy, and Continue. A
// kind left unchecked is not sent. Settings changes the answer later.
import { onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import ActivityIndicator from '../screen/ActivityIndicator.vue';
import { DATA_LIST_URL, type DataChoice } from '../host/consent.ts';
import { DATA_TITLE, dataLater, dataText, type DataConsentView } from './data-consent.ts';
import { holdKeys } from './keys.ts';

const props = defineProps<{ data: DataConsentView }>();
/** The host could not confirm the answer. */
const emit = defineEmits<{ unkept: [] }>();
const { consent } = props.data;
const text = dataText(consent);
const checked = reactive<DataChoice>({ usage: false, crashes: false });
const dialog = ref<HTMLDialogElement | null>(null);

async function answer() {
  if (!(await props.data.set({ ...checked }))) emit('unkept');
}

let releaseKeys: (() => void) | undefined;
onMounted(() => {
  releaseKeys = holdKeys(() => {});
  dialog.value!.showModal();
  // Nothing is checked by a key pressed before the person has read the question.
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
    aria-labelledby="data-consent-title"
    data-testid="data-consent"
    @cancel.prevent
  >
    <h2 id="data-consent-title">{{ DATA_TITLE }}</h2>
    <p>
      Choose what den-kit may send to <span class="as-written">{{ consent.receiver }}</span
      >.
    </p>
    <div v-for="kind in consent.kinds" :key="kind" class="kind">
      <input
        :id="`data-consent-${kind}`"
        v-model="checked[kind]"
        type="checkbox"
        :disabled="data.busy"
        :data-testid="`data-consent-${kind}`"
      />
      <div>
        <label :for="`data-consent-${kind}`"
          ><b>{{ text[kind].title }}</b> — {{ text[kind].detail }}</label
        >
        <a
          v-if="kind === 'usage'"
          :href="DATA_LIST_URL"
          target="_blank"
          rel="noopener noreferrer"
          data-testid="data-consent-list"
          >See everything that is sent</a
        >
      </div>
    </div>
    <p class="later">{{ dataLater(consent) }}</p>
    <div class="actions">
      <a
        :href="consent.policy"
        target="_blank"
        rel="noopener noreferrer"
        data-testid="data-consent-policy"
        >Privacy policy</a
      >
      <button
        class="primary"
        :disabled="data.busy"
        data-testid="data-consent-continue"
        @click="answer"
      >
        <template v-if="data.busy"><ActivityIndicator />Saving…</template>
        <template v-else>Continue</template>
      </button>
    </div>
  </dialog>
</template>

<style scoped>
dialog {
  width: min(560px, 94vw);
  max-height: 90vh;
  padding: 24px;
  background: var(--app-chrome);
  border: 1px solid var(--line-subtle);
  border-radius: var(--radius-panel);
  box-shadow: var(--shadow-dialog);
  color: var(--text-primary);
  overflow: auto;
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
.kind {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin-top: 16px;
  font-size: 14px;
  line-height: 1.55;
}
.kind input {
  flex: none;
  margin: 4px 0 0;
}
.kind label {
  display: block;
  cursor: pointer;
}
a {
  display: inline-block;
  margin-top: 6px;
  color: var(--accent-text);
}
a:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}
.later {
  margin-top: 16px;
  color: var(--text-muted);
  font-size: 13px;
}
.actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  margin-top: 20px;
}
.actions a {
  margin-top: 0;
  font-size: 13px;
}
.actions button {
  padding: 8px 18px;
}
</style>
