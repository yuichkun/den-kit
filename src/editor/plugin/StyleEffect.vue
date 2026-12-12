<script setup lang="ts">
// An applied effect stays visible with a field for its colour or radius and its own remove button.
defineProps<{ name: string }>();
defineEmits<{ remove: [] }>();
</script>

<template>
  <div class="effect" role="group" :aria-label="name">
    <div class="row">
      <label>{{ name }}</label>
      <slot />
      <button
        type="button"
        :aria-label="'Remove ' + name"
        :title="'Remove ' + name"
        @click="$emit('remove')"
      >
        ×
      </button>
    </div>
    <slot name="settings" />
  </div>
</template>

<style scoped>
.effect + .effect {
  margin-top: 8px;
  padding-top: 4px;
  border-top: 1px solid var(--line-subtle);
}
.row label {
  width: 64px;
}
button {
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  font-size: 16px;
  background: transparent;
}
</style>
