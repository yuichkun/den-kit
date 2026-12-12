<script setup lang="ts">
// The box of an element or a widget: fill layers, border, corners, opacity,
// shadows and glows, rotation, blend and blur.
import { computed } from 'vue';
import {
  BLEND_MODES,
  LIMITS,
  type AssetMeta,
  type ElementStyle,
  type Fill,
  type Shadow,
} from '../../work/ui.ts';
import ColorField from './ColorField.vue';
import FillList from './FillList.vue';
import NumberField from './NumberField.vue';
import ShadowEditor from './ShadowEditor.vue';
import StyleEffect from './StyleEffect.vue';
import StyleMenu from './StyleMenu.vue';
import { vLabelled } from '../labelled.ts';

const props = defineProps<{
  value: ElementStyle | undefined;
  assets: Record<string, AssetMeta>;
  shape?: string;
}>();
const emit = defineEmits<{ (e: 'update', style: ElementStyle | null, done: boolean): void }>();
const s = () => props.value ?? {};
function patch(p: Partial<Record<keyof ElementStyle, unknown>>, done = true) {
  const next = { ...s() } as Record<string, unknown>;
  for (const [k, v] of Object.entries(p)) {
    if (v === null || v === undefined || (Array.isArray(v) && !v.length)) delete next[k];
    else next[k] = v;
  }
  emit('update', Object.keys(next).length ? (next as ElementStyle) : null, done);
}
const shadows = computed(() => props.value?.shadows ?? []);
const presets = {
  Shadow: { preset: 'shadow', x: 0, y: 4, blur: 10, spread: 0, color: '#00000088', inset: false },
  Glow: { preset: 'glow', x: 0, y: 0, blur: 16, spread: 2, color: 'glow', inset: false },
} satisfies Record<string, Shadow>;
type BoxEffect = keyof typeof presets | 'Blur';
const choices = computed(() => {
  const options: BoxEffect[] = [];
  if (shadows.value.length < LIMITS.shadows) options.push('Shadow', 'Glow');
  if (props.value?.blur === undefined) options.push('Blur');
  return options;
});
function add(effect: BoxEffect) {
  if (effect === 'Blur') patch({ blur: 4 });
  else patch({ shadows: [...shadows.value, presets[effect]] });
}
function presetOf(shadow: Shadow) {
  return shadow.preset ?? (shadow.x === 0 && shadow.y === 0 && shadow.blur > 0 ? 'glow' : 'shadow');
}
function shadow(i: number, p: Partial<Shadow> | null, done: boolean) {
  const layers = [...shadows.value];
  if (p) layers[i] = { ...layers[i]!, preset: presetOf(layers[i]!), ...p };
  else layers.splice(i, 1);
  patch({ shadows: layers }, done);
}
</script>

<template>
  <div class="style-editor">
    <div class="sub">Fill</div>
    <FillList
      :fills="value?.fill ?? []"
      :assets="assets"
      @update="(fills: Fill[], done: boolean) => patch({ fill: fills }, done)"
    />
    <div v-labelled class="row">
      <label>{{ shape === 'line' ? 'Line' : 'Border' }}</label
      ><ColorField
        :value="value?.stroke?.color"
        placeholder="none"
        @update="
          (c, done) =>
            patch(
              {
                stroke: c
                  ? {
                      color: c,
                      width: value?.stroke?.width ?? 1,
                      style: value?.stroke?.style ?? 'solid',
                    }
                  : null,
              },
              done,
            )
        "
      />
    </div>
    <div v-if="value?.stroke" v-labelled class="row">
      <label>Width</label
      ><NumberField
        :value="value.stroke.width"
        :min="0"
        :max="100"
        unit="px"
        @update="v => patch({ stroke: { ...value!.stroke!, width: v ?? 1 } })"
      /><select
        :value="value.stroke.style"
        @change="
          patch({
            stroke: { ...value!.stroke!, style: ($event.target as HTMLSelectElement).value },
          })
        "
      >
        <option>solid</option>
        <option>dashed</option>
        <option>dotted</option>
      </select>
    </div>
    <div v-if="shape !== 'ellipse' && shape !== 'line'" v-labelled class="row">
      <label>Corners</label
      ><NumberField
        :value="value?.radius"
        :min="0"
        :max="4000"
        unit="px"
        placeholder="0"
        @update="v => patch({ radius: v || null })"
      />
    </div>
    <div v-labelled class="row">
      <label>Opacity</label
      ><input
        type="range"
        min="0"
        max="1"
        step="0.01"
        :value="value?.opacity ?? 1"
        @input="patch({ opacity: Number(($event.target as HTMLInputElement).value) }, false)"
        @change="
          patch({
            opacity:
              Number(($event.target as HTMLInputElement).value) === 1
                ? null
                : Number(($event.target as HTMLInputElement).value),
          })
        "
      />
    </div>
    <div v-labelled class="row">
      <label>Rotate</label
      ><NumberField
        :value="value?.rotate"
        :min="-360"
        :max="360"
        unit="°"
        placeholder="0"
        @update="v => patch({ rotate: v || null })"
      />
    </div>
    <div v-labelled class="row">
      <label>Blend</label
      ><select
        :value="value?.blend ?? 'normal'"
        @change="
          patch({
            blend:
              ($event.target as HTMLSelectElement).value === 'normal'
                ? null
                : ($event.target as HTMLSelectElement).value,
          })
        "
      >
        <option v-for="b in BLEND_MODES" :key="b" :value="b">{{ b }}</option>
      </select>
    </div>
    <StyleMenu
      heading="Effects"
      label="Add box effect"
      :choices="choices"
      limit="All six shadows and blur are in use"
      @add="add"
    />
    <ShadowEditor
      v-for="(sh, i) in shadows"
      :key="i"
      :name="presetOf(sh) === 'glow' ? 'Glow' : 'Shadow'"
      :value="sh"
      @update="(p, done) => shadow(i, p, done)"
    />
    <StyleEffect v-if="value?.blur !== undefined" name="Blur" @remove="patch({ blur: null })">
      <NumberField
        label="Radius"
        :value="value.blur"
        :min="0"
        :max="200"
        unit="px"
        @update="v => patch({ blur: v ?? 0 })"
      />
    </StyleEffect>
  </div>
</template>

<style scoped>
.sub {
  margin: 8px 0 2px;
  font-size: 12px;
  color: var(--text-muted);
  text-transform: var(--case-control);
  letter-spacing: 0.06em;
}
.row label {
  width: 64px;
}
input[type='range'] {
  flex: 1;
  min-width: 0;
}
select {
  flex: 1;
  min-width: 0;
}
</style>
