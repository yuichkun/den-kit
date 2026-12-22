<script setup lang="ts">
import { computed } from 'vue';
import ActivityIndicator from '../screen/ActivityIndicator.vue';
import type { AI } from '../host/ai.ts';
import { useSession } from './context.ts';

const props = defineProps<{ bridge: AI }>();
/** Where den-kit manages the AI's connections, Settings sets the AI up; elsewhere the AI starts again. */
const setUp = useSession().feature('aiConnections').is === 'available' ? 'settings' : 'restart';
const status = computed(() => {
  const state = props.bridge.state.value;
  if (state.connection === 'connecting')
    return { text: 'Connecting…', title: 'Connecting to AI', cls: 'wait' };
  if (state.connection !== 'online')
    return { text: 'AI offline', title: state.detail, cls: 'error', action: 'restart' };
  const runtime = state.runtime;
  switch (runtime.state) {
    case 'starting':
      return { text: 'AI starting…', title: 'Starting AI', cls: 'wait' };
    case 'setup':
      return {
        text: 'Set up AI',
        title: runtime.fix,
        cls: 'wait',
        action: setUp,
      };
    case 'error':
      return {
        text: 'Reconnect AI',
        title: [runtime.detail, runtime.fix].filter(Boolean).join(' '),
        cls: 'error',
        action: 'restart',
      };
    case 'ok': {
      const usage = runtime.plan?.rateLimit;
      const percent = usage?.usedPercent ?? 0;
      const reset = usage?.resetsAt ? new Date(usage.resetsAt * 1000).toLocaleString() : '';
      return {
        text: percent >= 50 ? `${runtime.model} ${percent}%` : runtime.model,
        title: [
          runtime.model,
          runtime.plan?.name,
          usage ? `${percent}% used` : '',
          reset ? `Resets ${reset}` : '',
        ]
          .filter(Boolean)
          .join(' · '),
        cls: percent >= 90 ? 'error' : percent >= 70 ? 'wait' : 'ok',
        action: 'settings',
      };
    }
  }
});
function activate() {
  if (status.value.action === 'settings') window.dispatchEvent(new Event('den-kit:open-settings'));
  else props.bridge.restart();
}
</script>
<template>
  <span class="ai-status" data-testid="ai-status" :data-state="bridge.state.value.connection">
    <button
      v-if="status.action"
      class="chip clickable"
      :class="status.cls"
      :title="status.title"
      @click="activate"
    >
      ● {{ status.text }}
    </button>
    <span v-else class="chip" :class="status.cls" :title="status.title" role="status">
      <ActivityIndicator />{{ status.text }}
    </span>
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
