<script setup lang="ts">
// Text: font (look tokens, built-in fonts, your font files), size, weight,
// colour, alignment, spacing, case, glow/engraving shadows and outline.
import { computed } from 'vue';
import {
  FONTS,
  FONT_TOKENS,
  LIMITS,
  isFontAsset,
  type AssetMeta,
  type TextShadow,
  type TextStyle,
} from '../../work/ui.ts';
import ColorField from './ColorField.vue';
import NumberField from './NumberField.vue';
import ShadowEditor from './ShadowEditor.vue';
import StyleEffect from './StyleEffect.vue';
import StyleMenu from './StyleMenu.vue';
import { vLabelled } from '../labelled.ts';

const props = defineProps<{
  value: TextStyle | undefined;
  assets: Record<string, AssetMeta>;
  short?: boolean;
}>();
const emit = defineEmits<{ (e: 'update', style: TextStyle | null, done: boolean): void }>();
const fonts = computed(() => Object.values(props.assets).filter(isFontAsset));
const t = () => props.value ?? {};
const shadows = computed(() => props.value?.shadows ?? []);
const presets = {
  Glow: { preset: 'glow', x: 0, y: 0, blur: 10, color: 'glow' },
  Engrave: { preset: 'engrave', x: 0, y: 1, blur: 0, color: '#ffffff55' },
} satisfies Record<string, TextShadow>;
const choices = computed(() => {
  const options: (keyof typeof presets | 'Outline')[] = [];
  if (shadows.value.length < LIMITS.shadows) options.push('Glow', 'Engrave');
  if (!props.value?.stroke) options.push('Outline');
  return options;
});
function presetOf(s: TextShadow): TextShadow['preset'] {
  if (s.preset) return s.preset;
  if (s.x === 0 && s.y === 0 && s.blur > 0) return 'glow';
  if (s.x === 0 && s.y === 1 && s.blur === 0) return 'engrave';
}
function nameOf(shadow: TextShadow) {
  const preset = presetOf(shadow);
  return preset === 'glow' ? 'Glow' : preset === 'engrave' ? 'Engrave' : 'Shadow';
}
function patch(p: Partial<Record<keyof TextStyle, unknown>>, done = true) {
  const next = { ...t() } as Record<string, unknown>;
  for (const [k, v] of Object.entries(p)) {
    if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length))
      delete next[k];
    else next[k] = v;
  }
  emit('update', Object.keys(next).length ? (next as TextStyle) : null, done);
}
function shadow(i: number, p: Partial<TextShadow> | null, done = true) {
  const layers = [...shadows.value];
  if (p) layers[i] = { ...layers[i]!, preset: presetOf(layers[i]!), ...p };
  else layers.splice(i, 1);
  patch({ shadows: layers }, done);
}
function add(effect: keyof typeof presets | 'Outline') {
  if (effect === 'Outline') patch({ stroke: { color: 'accent', width: 1 } });
  else patch({ shadows: [...shadows.value, presets[effect]] });
}
const TOKEN_TITLE: Record<string, string> = {
  font: 'Look: text font',
  labelFont: 'Look: label font',
  valueFont: 'Look: value font',
};
</script>

<template>
  <div class="text-style">
    <div v-labelled class="row">
      <label>Font</label
      ><select
        :value="value?.font ?? ''"
        data-field="font"
        @change="patch({ font: ($event.target as HTMLSelectElement).value })"
      >
        <option value="">(default)</option>
        <optgroup label="From the look">
          <option v-for="f in FONT_TOKENS" :key="f" :value="f">{{ TOKEN_TITLE[f] }}</option>
        </optgroup>
        <optgroup label="Fonts">
          <option v-for="(f, id) in FONTS" :key="id" :value="id" :title="f.doc">
            {{ f.title }} — {{ f.doc }}
          </option>
        </optgroup>
        <optgroup v-if="fonts.length" label="Your fonts">
          <option v-for="a in fonts" :key="a.id" :value="a.id">{{ a.name }}</option>
        </optgroup>
      </select>
    </div>
    <div v-labelled class="row">
      <label>Size</label
      ><NumberField
        :value="value?.size"
        :min="4"
        :max="600"
        unit="px"
        placeholder="auto"
        @update="v => patch({ size: v })"
      /><select
        :value="value?.weight ?? ''"
        title="Weight"
        aria-label="Weight"
        @change="patch({ weight: Number(($event.target as HTMLSelectElement).value) || null })"
      >
        <option value="">weight</option>
        <option v-for="w in [300, 400, 500, 600, 700, 800, 900]" :key="w" :value="w">
          {{ w }}
        </option>
      </select>
    </div>
    <div v-labelled class="row">
      <label>Colour</label
      ><ColorField
        :value="value?.color"
        placeholder="fg"
        @update="(c, done) => patch({ color: c }, done)"
      />
    </div>
    <template v-if="!short">
      <div v-labelled class="row">
        <label>Align</label
        ><select
          :value="value?.align ?? 'center'"
          @change="patch({ align: ($event.target as HTMLSelectElement).value })"
        >
          <option>left</option>
          <option>center</option>
          <option>right</option></select
        ><select
          :value="value?.valign ?? 'middle'"
          @change="patch({ valign: ($event.target as HTMLSelectElement).value })"
        >
          <option>top</option>
          <option>middle</option>
          <option>bottom</option>
        </select>
      </div>
      <div v-labelled class="row">
        <label>Line</label
        ><NumberField
          :value="value?.lineHeight"
          :min="0.5"
          :max="4"
          :step="0.05"
          placeholder="1.15"
          @update="v => patch({ lineHeight: v })"
        />
      </div>
    </template>
    <div v-labelled class="row">
      <label>Spacing</label
      ><NumberField
        :value="value?.spacing"
        :min="-0.5"
        :max="3"
        :step="0.01"
        unit="em"
        placeholder="0"
        @update="v => patch({ spacing: v })"
      />
    </div>
    <div v-labelled class="row">
      <label>Case</label>
      <select
        :value="value?.case ?? 'none'"
        title="Case"
        aria-label="Case"
        @change="
          patch({
            case:
              ($event.target as HTMLSelectElement).value === 'none'
                ? null
                : ($event.target as HTMLSelectElement).value,
          })
        "
      >
        <option value="none">Aa</option>
        <option value="upper">AA</option>
        <option value="lower">aa</option></select
      ><label class="it"
        ><input
          type="checkbox"
          :checked="!!value?.italic"
          @change="patch({ italic: ($event.target as HTMLInputElement).checked || null })"
        />
        <i>Italic</i></label
      >
    </div>
    <StyleMenu
      heading="Effects"
      label="Add text effect"
      :choices="choices"
      limit="All six shadows and the outline are in use"
      @add="add"
    />
    <ShadowEditor
      v-for="(sh, i) in shadows"
      :key="i"
      :name="nameOf(sh)"
      :value="sh"
      @update="(p, done) => shadow(i, p, done)"
    />
    <StyleEffect v-if="value?.stroke" name="Outline" @remove="patch({ stroke: null })">
      <ColorField
        label="Outline colour"
        :value="value.stroke.color"
        :clearable="false"
        @update="(c, done) => c && patch({ stroke: { ...value!.stroke!, color: c } }, done)"
      />
      <template #settings>
        <div v-labelled class="row">
          <label>Width</label>
          <NumberField
            :value="value.stroke.width"
            :min="0"
            :max="20"
            :step="0.5"
            unit="px"
            @update="v => patch({ stroke: { ...value!.stroke!, width: v ?? 1 } })"
          />
        </div>
      </template>
    </StyleEffect>
  </div>
</template>

<style scoped>
.row label {
  width: 64px;
}
.row label.it {
  width: auto;
  display: inline-flex;
  gap: 2px;
  align-items: center;
}
select {
  flex: 1;
  min-width: 0;
}
</style>
