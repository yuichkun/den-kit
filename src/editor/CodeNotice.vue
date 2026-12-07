<script setup lang="ts">
// A bar under a code editor's header that says what would happen to the code and lets
// the person choose (code-draft.ts).
import { nextTick, onMounted, ref } from 'vue';

const props = defineProps<{
  text: string;
  /** Take the keys (a question the person asked for by closing); never while they may be typing. */
  focus?: boolean;
  actions: { id: string; label: string; primary?: boolean; run: () => void }[];
}>();
const bar = ref<HTMLElement | null>(null);
// The choice takes the keys, so the question can be answered without the mouse.
onMounted(() => {
  if (props.focus) void nextTick(() => bar.value?.querySelector<HTMLElement>('button')?.focus());
});
</script>

<template>
  <div ref="bar" class="code-notice" role="alert" data-testid="code-notice">
    <span>{{ text }}</span
    ><span style="flex: 1" /><button
      v-for="a in actions"
      :key="a.id"
      :class="{ primary: a.primary }"
      :data-action="a.id"
      @click="a.run"
    >
      {{ a.label }}
    </button>
  </div>
</template>

<style scoped>
.code-notice {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 6px 12px;
  border-bottom: 1px solid var(--state-warn);
  background: color-mix(in srgb, var(--state-warn) 14%, var(--app-card));
  color: var(--text-primary);
  font-size: 13px;
}
</style>
