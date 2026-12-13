<script setup lang="ts">
// The whole name opens its explanation. The label still names the editable field.
defineProps<{ name: string; field: string; expanded: boolean }>();
defineEmits<{ toggle: [] }>();
</script>

<template>
  <span class="help-label" :class="{ explained: expanded }">
    <label
      ><slot>{{ name }}</slot></label
    >
    <button
      type="button"
      :aria-label="`About ${name}`"
      :aria-expanded="expanded"
      :data-help="field"
      @click="$emit('toggle')"
    >
      <svg
        viewBox="0 0 16 16"
        width="13"
        height="13"
        fill="none"
        stroke="currentColor"
        stroke-width="1.4"
        aria-hidden="true"
      >
        <circle cx="8" cy="8" r="6.5" />
        <path d="M6 6a2 2 0 0 1 4 0c0 1.6-2 1.6-2 3" stroke-linecap="round" />
        <circle cx="8" cy="11.4" r=".85" fill="currentColor" stroke="none" />
      </svg>
    </button>
  </span>
</template>

<style scoped>
.help-label {
  display: flex;
  align-items: center;
  gap: 3px;
  position: relative;
  min-width: 0;
  min-height: 26px;
}
.help-label label {
  width: auto;
  min-width: 0;
  flex: 0 1 auto;
  font-size: 12px;
  overflow-wrap: anywhere;
}
.help-label button {
  display: grid;
  place-items: center;
  flex: none;
  color: var(--text-muted);
  background: transparent;
  border: 0;
  padding: 0;
  clip-path: none;
}
.help-label button::before {
  content: '';
  position: absolute;
  inset: 0;
}
.help-label:is(:hover, .explained) :is(button, label) {
  color: var(--accent-text);
}
</style>
