<script setup lang="ts">
// Fill layers, bottom first: colours, linear and radial gradients, pictures
// (cover, contain, stretch or tiled), each with its own opacity and blend.
import { computed } from 'vue';
import {
  BLEND_MODES,
  LIMITS,
  isImageAsset,
  type AssetMeta,
  type Fill,
  type Stop,
} from '../../work/ui.ts';
import ColorField from './ColorField.vue';
import NumberField from './NumberField.vue';
import StyleMenu from './StyleMenu.vue';
import { vLabelled } from '../labelled.ts';

const props = defineProps<{
  fills: Fill[];
  assets: Record<string, AssetMeta>;
  background?: boolean;
}>();
const emit = defineEmits<{
  (e: 'update', fills: Fill[], done: boolean): void;
  (e: 'pick'): void;
}>();
// A single background uses the inspector's type switch.
const single = computed(() => props.background && props.fills.length === 1);
const inlineColour = computed(() => !props.background && props.fills.length === 1);
const pictures = computed(() => Object.values(props.assets).filter(isImageAsset));
const set = (i: number, fill: Fill, done = true) =>
  emit(
    'update',
    props.fills.map((f, k) => (k === i ? fill : f)),
    done,
  );
const stops2 = (): Stop[] => [
  { color: '#ffffff', at: 0 },
  { color: '#000000', at: 1 },
];
function kind(i: number, kind: Fill['kind']) {
  const old = props.fills[i]!;
  const keep = {
    ...(old.opacity !== undefined ? { opacity: old.opacity } : {}),
    ...(old.blend ? { blend: old.blend } : {}),
  };
  const stops = 'stops' in old ? old.stops : stops2();
  const next: Fill =
    kind === 'color'
      ? { kind, color: 'color' in old ? old.color : stops[0]!.color, ...keep }
      : kind === 'linear'
        ? { kind, angle: 180, stops, ...keep }
        : kind === 'radial'
          ? { kind, x: 0.5, y: 0.5, stops, ...keep }
          : { kind, asset: pictures.value[0]?.id ?? '', fit: 'cover', ...keep };
  if (next.kind === 'image' && !next.asset) return;
  set(i, next);
}
const choices = ['Colour', 'Gradient', 'Picture'] as const;
function add(choice: (typeof choices)[number]) {
  let fill: Fill;
  if (choice === 'Colour') fill = { kind: 'color', color: 'accent' };
  else if (choice === 'Gradient')
    fill = {
      kind: 'linear',
      angle: 180,
      stops: [
        { color: '#ffffff33', at: 0 },
        { color: '#00000066', at: 1 },
      ],
    };
  else {
    const picture = pictures.value[0];
    if (!picture) return;
    fill = { kind: 'image', asset: picture.id, fit: 'cover' };
  }
  emit('update', [...props.fills, fill], true);
}
const move = (i: number, d: number) => {
  const list = [...props.fills];
  const [f] = list.splice(i, 1);
  list.splice(Math.max(0, Math.min(list.length, i + d)), 0, f!);
  emit('update', list, true);
};
const remove = (i: number) =>
  emit(
    'update',
    props.fills.filter((_, k) => k !== i),
    true,
  );
function stop(i: number, s: number, patch: Partial<Stop> | null, done = true) {
  const f = props.fills[i]!;
  if (!('stops' in f)) return;
  const stops =
    patch === null
      ? f.stops.filter((_, k) => k !== s)
      : f.stops.map((x, k) => (k === s ? { ...x, ...patch } : x));
  if (stops.length >= 2) set(i, { ...f, stops }, done);
}
function addStop(i: number) {
  const f = props.fills[i]!;
  if ('stops' in f && f.stops.length < LIMITS.stops)
    set(i, { ...f, stops: [...f.stops, { color: f.stops.at(-1)!.color, at: 1 }] });
}
</script>

<template>
  <div class="fills" :class="{ 'box-fills': !background }">
    <StyleMenu
      v-if="!background"
      heading="Fill"
      label="Add fill"
      :choices="fills.length < LIMITS.fills ? choices : []"
      :unavailable="pictures.length ? undefined : { Picture: 'Add a picture to Assets first' }"
      :limit="'Up to ' + LIMITS.fills + ' fill layers'"
      @add="add"
    />
    <div
      v-for="(f, i) in fills"
      :key="i"
      :class="{ layer: !single, background: single }"
      :data-fill="i"
      role="group"
      :aria-label="'Fill layer ' + (i + 1)"
    >
      <div v-if="!single" class="row head">
        <select
          :aria-label="`Fill type for layer ${i + 1}`"
          :value="f.kind"
          @change="kind(i, ($event.target as HTMLSelectElement).value as Fill['kind'])"
        >
          <option value="color">Colour</option>
          <option value="linear">Linear gradient</option>
          <option value="radial">Radial gradient</option>
          <option value="image" :disabled="!pictures.length">Picture</option>
        </select>
        <ColorField
          v-if="inlineColour && f.kind === 'color'"
          label="Fill colour"
          :value="f.color"
          :clearable="false"
          @update="(c, done) => c && set(i, { ...f, color: c }, done)"
        />
        <button
          v-if="fills.length > 1"
          type="button"
          class="tiny"
          title="Down (drawn earlier)"
          :disabled="i === 0"
          @click="move(i, -1)"
        >
          ↑
        </button>
        <button
          v-if="fills.length > 1"
          type="button"
          class="tiny"
          title="Up (drawn later)"
          :disabled="i === fills.length - 1"
          @click="move(i, 1)"
        >
          ↓
        </button>
        <button
          type="button"
          class="tiny"
          title="Remove this layer"
          :aria-label="'Remove fill layer ' + (i + 1)"
          @click="remove(i)"
        >
          ×
        </button>
      </div>
      <div v-if="f.kind === 'color' && !inlineColour" v-labelled class="row">
        <label>{{ single ? 'Overlay' : background ? 'Colour' : 'Value' }}</label
        ><ColorField
          :value="f.color"
          :clearable="false"
          @update="(c, done) => c && set(i, { ...f, color: c }, done)"
        />
        <button
          v-if="single"
          type="button"
          class="tiny"
          title="Remove this layer"
          @click="remove(i)"
        >
          ×
        </button>
      </div>
      <template v-else-if="f.kind === 'linear' || f.kind === 'radial'">
        <div v-if="single" v-labelled class="row">
          <label>Type</label>
          <select
            :value="f.kind"
            @change="kind(i, ($event.target as HTMLSelectElement).value as Fill['kind'])"
          >
            <option value="linear">Linear</option>
            <option value="radial">Radial</option>
          </select>
        </div>
        <div v-if="f.kind === 'linear'" v-labelled class="row">
          <label>Angle</label
          ><NumberField
            :value="f.angle"
            :min="-360"
            :max="360"
            :step="5"
            unit="°"
            @update="v => v !== null && set(i, { ...f, angle: v })"
          />
        </div>
        <div v-else v-labelled class="row">
          <label>Centre</label
          ><NumberField
            label="Centre X"
            :value="Math.round(f.x * 100)"
            :min="0"
            :max="100"
            unit="%"
            @update="v => v !== null && set(i, { ...f, x: v / 100 })"
          /><NumberField
            label="Centre Y"
            :value="Math.round(f.y * 100)"
            :min="0"
            :max="100"
            unit="%"
            @update="v => v !== null && set(i, { ...f, y: v / 100 })"
          />
        </div>
        <div v-for="(s, k) in f.stops" :key="k" class="row stop">
          <ColorField
            :label="`Gradient stop ${k + 1} colour`"
            :value="s.color"
            :clearable="false"
            @update="(c, done) => c && stop(i, k, { color: c }, done)"
          /><NumberField
            class="at"
            :label="`Gradient stop ${k + 1} position`"
            :value="Math.round(s.at * 100)"
            :min="0"
            :max="100"
            unit="%"
            @update="v => v !== null && stop(i, k, { at: v / 100 })"
          /><button
            v-if="f.stops.length > 2"
            type="button"
            class="tiny"
            :aria-label="`Remove gradient stop ${k + 1}`"
            @click="stop(i, k, null)"
          >
            ×
          </button>
        </div>
        <div class="row">
          <button
            type="button"
            class="tiny"
            :disabled="f.stops.length >= LIMITS.stops"
            @click="addStop(i)"
          >
            + stop
          </button>
        </div>
      </template>
      <template v-else-if="f.kind === 'image'">
        <div v-labelled class="row">
          <label>{{ background ? 'Picture' : 'Asset' }}</label
          ><select
            :value="f.asset"
            @change="set(i, { ...f, asset: ($event.target as HTMLSelectElement).value })"
          >
            <option v-for="a in pictures" :key="a.id" :value="a.id">{{ a.name }}</option>
          </select>
          <button
            v-if="single"
            type="button"
            class="tiny"
            title="Choose a picture from a file"
            aria-label="Choose picture file"
            @click="emit('pick')"
          >
            …
          </button>
        </div>
        <div v-labelled class="row">
          <label>Fit</label
          ><select
            :value="f.fit"
            @change="set(i, { ...f, fit: ($event.target as HTMLSelectElement).value as never })"
          >
            <option value="cover">cover</option>
            <option value="contain">contain</option>
            <option value="stretch">stretch</option>
            <option value="tile">tile</option></select
          ><NumberField
            v-if="f.fit === 'tile'"
            label="Tile size"
            :value="f.size ?? 256"
            :min="4"
            :max="4000"
            unit="px"
            @update="v => v !== null && set(i, { ...f, size: v })"
          />
        </div>
      </template>
      <div v-labelled class="row">
        <label>Opacity</label
        ><input
          type="range"
          min="0"
          max="1"
          step="0.01"
          :value="f.opacity ?? 1"
          @input="
            set(i, { ...f, opacity: Number(($event.target as HTMLInputElement).value) }, false)
          "
          @change="set(i, { ...f, opacity: Number(($event.target as HTMLInputElement).value) })"
        />
      </div>
      <div v-labelled class="row">
        <label>Blend</label
        ><select
          class="blend"
          :value="f.blend ?? 'normal'"
          title="Blend"
          @change="set(i, { ...f, blend: ($event.target as HTMLSelectElement).value as never })"
        >
          <option v-for="b in BLEND_MODES" :key="b" :value="b">{{ b }}</option>
        </select>
      </div>
    </div>
  </div>
</template>

<style scoped>
.fills:not(.box-fills) .layer {
  border: 1px solid var(--line-subtle);
  border-radius: var(--radius-control);
  padding: 4px 6px;
  margin: 4px 0;
  background: var(--app-chrome);
}
select {
  flex: 1;
  min-width: 0;
}
.row label {
  width: 64px;
}
.background .row label {
  width: clamp(76px, 36%, 110px);
}
.tiny {
  padding: 1px 7px;
  font-size: 12px;
}
.stop .at {
  max-width: 74px;
}
input[type='range'] {
  flex: 1;
  min-width: 0;
}
.box-fills .layer {
  padding-bottom: 8px;
  margin-bottom: 8px;
  border-bottom: 1px solid var(--line-subtle);
}
.head:has(.color-field) select {
  flex: 0 0 64px;
  padding-inline: 0;
  font-size: 12px;
}
.head .color-field :deep(.text) {
  padding-inline: 3px;
}
.box-fills .head button {
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  background: transparent;
  font-size: 16px;
}
</style>
