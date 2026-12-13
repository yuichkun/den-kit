<script setup lang="ts">
// A patch monitor follows its own channel as the running audio graph changes.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { DkScope } from '../screen/widgets/display.ts';
import { useSession } from './context.ts';

const props = defineProps<{ id: string; mode: 'scope' | 'meter' }>();
const session = useSession();
const display = ref<DkScope | null>(null);
const channel = computed(
  () => session.generated.value.probes.find(p => p.node === props.id)?.channel,
);
let frame = 0;
function follow() {
  // The audio engine swaps its analysers after compilation, outside Vue.
  const index = channel.value;
  if (display.value)
    display.value.analyser =
      index !== undefined && session.engine.currentHash === session.generated.value.hash
        ? (session.engine.probeAnalysers[index] ?? null)
        : null;
  frame = requestAnimationFrame(follow);
}
onMounted(follow);
onBeforeUnmount(() => cancelAnimationFrame(frame));
</script>

<template>
  <dk-scope ref="display" class="monitor" :data-probe="channel" :mode="mode" />
</template>

<style scoped>
.monitor {
  --dk-track: color-mix(in srgb, var(--mod-ink) 12%, var(--mod-fill));
  --dk-accent: var(--mod-value);
  width: 100%;
  height: 40px;
  pointer-events: none;
}
.monitor[mode='meter'] {
  height: 14px;
}
.monitor::part(canvas) {
  border-radius: var(--radius-control);
}
</style>
