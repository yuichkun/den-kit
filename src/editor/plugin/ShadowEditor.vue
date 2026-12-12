<script setup lang="ts">
// Edit the colour, offsets and blur of a text shadow.
import type { TextShadow } from '../../work/ui.ts';
import ColorField from './ColorField.vue';
import NumberField from './NumberField.vue';
import StyleEffect from './StyleEffect.vue';

defineProps<{ name: string; value: TextShadow }>();
defineEmits<{
  update: [patch: Partial<Omit<TextShadow, 'preset'>> | null, done: boolean];
}>();
</script>

<template>
  <StyleEffect :name="name" @remove="$emit('update', null, true)">
    <ColorField
      :label="name + ' colour'"
      :value="value.color"
      :clearable="false"
      @update="(c, done) => c && $emit('update', { color: c }, done)"
    />
    <template #settings>
      <div class="row offsets">
        <NumberField
          v-for="axis in ['x', 'y', 'blur'] as const"
          :key="axis"
          :value="value[axis]"
          :min="axis === 'blur' ? 0 : -200"
          :max="200"
          :unit="axis === 'blur' ? 'Blur' : axis.toUpperCase()"
          :label="axis === 'blur' ? 'Blur' : axis.toUpperCase() + ' offset'"
          @update="v => $emit('update', { [axis]: v ?? 0 }, true)"
        />
      </div>
    </template>
  </StyleEffect>
</template>

<style scoped>
.offsets {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr)) minmax(0, 1.2fr);
}
.offsets .number-field {
  position: relative;
}
.offsets :deep(.unit) {
  position: absolute;
  inset-inline-start: 6px;
  pointer-events: none;
}
.offsets :deep(input) {
  padding-inline-start: 18px;
  text-align: right;
}
.offsets :deep(.number-field:last-child input) {
  padding-inline-start: 34px;
}
</style>
