<script setup lang="ts">
// A checkbox for den-kit's name on what a person makes, such as its mark on a video. Where the person's
// account does not let them clear it, it stays checked and names the plan that does. Attributes and
// listeners go to the input.
defineOptions({ inheritAttrs: false });
defineProps<{
  checked: boolean;
  /** What says that it stays checked; null where the person may clear it. */
  stays: string | null;
}>();
</script>

<template>
  <label>
    <input v-bind="$attrs" type="checkbox" :checked="checked" :disabled="stays !== null" />
    <slot />
    <span v-if="stays" class="plan" data-testid="plan">
      <svg
        width="10"
        height="12"
        viewBox="0 0 10 12"
        fill="none"
        stroke="currentColor"
        stroke-width="1.4"
        aria-hidden="true"
      >
        <rect x="1" y="5" width="8" height="6" rx="1" />
        <path d="M3 5V3.5a2 2 0 0 1 4 0V5" /></svg
      >{{ stays }}
    </span>
  </label>
</template>

<style scoped>
label {
  display: flex;
  align-items: center;
  gap: 8px;
}
label input {
  flex: none;
  width: 15px;
  height: 15px;
  margin: 0;
  accent-color: var(--ink);
}
.plan {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--accent-text);
}
</style>
