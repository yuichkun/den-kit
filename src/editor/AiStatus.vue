<script setup lang="ts">
// The optional AI host can retry a disconnected session from the panel.
import { computed } from 'vue';
import type { AI } from '../host/ai.ts';

const props = defineProps<{ bridge: AI }>();
const b = props.bridge;
// The host words the status for the people who use it (src/host/ai.ts).
const technical = b.wording.technical;
const bridgeTitle = computed(() =>
  !technical
    ? 'The AI connection was lost. Click to reconnect.'
    : b.state.value === 'online'
      ? 'AI bridge connected'
      : b.detail.value || 'AI offline',
);
</script>

<template>
  <span class="ai-status" data-testid="ai-status" :data-state="b.state.value">
    <span
      v-if="b.state.value !== 'online'"
      class="chip off"
      :title="bridgeTitle"
      @click="b.retryNow()"
      >● AI offline</span
    >
  </span>
</template>

<style scoped>
.ai-status {
  display: inline-flex;
  gap: 4px;
}
.chip {
  font-size: 11px;
  padding: 3px 8px;
  border-radius: var(--radius-control);
  background: var(--app-field);
  white-space: nowrap;
  cursor: default;
  font-variant-numeric: tabular-nums;
}
.chip.off {
  cursor: pointer;
  color: var(--text-muted);
}
</style>
