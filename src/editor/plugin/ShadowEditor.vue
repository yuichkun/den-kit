<script setup lang="ts">
// Text and box shadows share their colour, offsets and blur. A box also has spread and inset.
import type { Shadow, TextShadow } from '../../work/ui.ts';
import ColorField from './ColorField.vue';
import NumberField from './NumberField.vue';
import StyleEffect from './StyleEffect.vue';

defineProps<{ name: string; value: Shadow | TextShadow }>();
defineEmits<{
  update: [patch: Partial<Omit<Shadow, 'preset'>> | null, done: boolean];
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
          :min="axis === 'blur' ? 0 : 'spread' in value ? -500 : -200"
          :max="'spread' in value ? 500 : 200"
          :unit="axis === 'blur' ? 'Blur' : axis.toUpperCase()"
          :label="axis === 'blur' ? 'Blur' : axis.toUpperCase() + ' offset'"
          @update="v => $emit('update', { [axis]: v ?? 0 }, true)"
        />
      </div>
      <div v-if="'spread' in value" class="row">
        <label>Spread</label>
        <NumberField
          label="Spread"
          :value="value.spread"
          :min="-200"
          :max="200"
          unit="px"
          @update="v => $emit('update', { spread: v ?? 0 }, true)"
        />
        <label class="inset">
          <input
            type="checkbox"
            :checked="value.inset"
            @change="$emit('update', { inset: ($event.target as HTMLInputElement).checked }, true)"
          />
          Inside
        </label>
      </div>
    </template>
  </StyleEffect>
</template>

<style scoped>
.row label {
  width: 64px;
}
.row label.inset {
  width: auto;
  display: inline-flex;
  gap: 4px;
  align-items: center;
}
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
