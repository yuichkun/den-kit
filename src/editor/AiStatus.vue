<script setup lang="ts">
// The AI's status in the AI panel's header: signed in, starting, needing sign-in or
// broken, as the host words it, and usage when it runs high.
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
.chip.clickable {
  cursor: pointer;
}
.chip.ok {
  color: var(--state-ok);
}
.chip.error {
  color: var(--state-danger);
}
.chip.wait {
  color: var(--state-warn);
}
.chip.off {
  color: var(--text-muted);
}
</style>
