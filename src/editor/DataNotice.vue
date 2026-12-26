<script setup lang="ts">
// Keeps account notices on the editor until the person sees them, even across a restart.
import { computed } from 'vue';
import type { DataKind } from '../host/index.ts';
import { DATA_UNCONFIRMED, dataBegun, type DataConsentView } from './data-consent.ts';

const props = defineProps<{ data: DataConsentView; kinds: readonly DataKind[] }>();
const emit = defineEmits<{ settings: [] }>();
const place = computed(() =>
  props.data.consent.scope === 'install' ? 'this device' : 'this browser',
);
</script>

<template>
  <section
    class="data-notice"
    :role="data.state?.unconfirmed ? 'alert' : 'status'"
    data-testid="data-notice"
  >
    <p v-if="data.state?.unconfirmed">{{ DATA_UNCONFIRMED }}</p>
    <p v-if="kinds.length">
      <b>den-kit now sends {{ dataBegun(kinds) }} from {{ place }}.</b>
      Your account allows it, so signing in turned it on here.
    </p>
    <div class="actions">
      <button v-if="kinds.length" data-testid="data-notice-settings" @click="emit('settings')">
        Open Settings
      </button>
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
