<script setup lang="ts">
// Tells the person what this device began to send because their account allows it when the device's own
// answer did not (src/host/consent.ts, `untold`). It stays until they close it or open Settings, where
// they can change the answer.
import { computed } from 'vue';
import type { DataKind } from '../host/index.ts';
import { dataBegun, type DataConsentView } from './data-consent.ts';

const props = defineProps<{ data: DataConsentView; kinds: readonly DataKind[] }>();
const emit = defineEmits<{ settings: [] }>();
const place = computed(() =>
  props.data.consent.scope === 'install' ? 'this device' : 'this browser',
);
</script>

<template>
  <section class="data-notice" role="status" data-testid="data-notice">
    <p>
      <b>den-kit now sends {{ dataBegun(kinds) }} from {{ place }}.</b>
      Your account allows it, so signing in turned it on here.
    </p>
    <div class="actions">
      <button data-testid="data-notice-settings" @click="emit('settings')">Open Settings</button>
      <button class="primary" data-testid="data-notice-ok" @click="data.told()">OK</button>
    </div>
  </section>
</template>

<style scoped>
.data-notice {
  display: grid;
  gap: 10px;
  padding: 12px 14px;
  background: var(--app-chrome);
  border: 1px solid var(--line-subtle);
  border-radius: var(--radius-panel);
  box-shadow: var(--shadow-menu);
  color: var(--text-primary);
  /* It can be answered where the toasts around it let clicks through. */
  pointer-events: auto;
}
p {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
}
.actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
