<script setup lang="ts">
// One file in the work's Assets panel. The play control auditions a sound without
// changing the selection that will be dragged onto the patch.
import ActivityIndicator from '../../screen/ActivityIndicator.vue';
import { computed, ref, watch } from 'vue';
import { soundDuration } from '../../sound/duration.ts';
import { assetType } from '../../work/asset-list.ts';
import { isOtherSound } from '../../work/files.ts';
import { assetFontFamily, isFontAsset, isImageAsset, type AssetMeta } from '../../work/ui.ts';
import { useSession } from '../context.ts';
import { endAssetDrag } from '../asset-drag.ts';

const props = defineProps<{
  asset: AssetMeta;
  active: boolean;
  selected: boolean;
  playing: boolean;
  size: string;
  protectedBy: string;
  inline: boolean;
}>();
defineEmits<{
  select: [event: MouseEvent];
  drag: [event: DragEvent];
  preview: [];
  remove: [];
}>();

const session = useSession();
const url = computed(() => session.assetUrls.value[props.asset.id]);
const audio = computed(() => assetType(props.asset.id) === 'audio' && !props.inline);
const seconds = ref<number | null>();
const badImage = ref(false);
watch(
  () => (props.active && audio.value ? url.value : undefined),
  async (src, _, onCleanup) => {
    seconds.value = undefined;
    if (!src) return;
    let stale = false;
    onCleanup(() => {
      stale = true;
    });
    const duration = await soundDuration(src, session.assets);
    if (!stale) seconds.value = duration;
  },
  { immediate: true },
);
watch(url, () => {
  badImage.value = false;
});

const problem = computed(() => {
  if (props.inline) return '';
  if (!url.value) return session.loadingAssets.value.has(props.asset.id) ? '' : 'Missing file';
  if (isOtherSound(props.asset.id, props.asset.mime)) return 'Unsupported audio';
  if (seconds.value === null) return 'Unreadable audio';
  if (badImage.value) return 'Unreadable image';
  return '';
});
// A reopened work can have hundreds of sounds. Ask for peaks only for the
// rows in view and drop pending requests when a row scrolls away or changes.
const thumb = ref<HTMLButtonElement>();
const peaks = ref<Uint8Array | null>(null);
watch(
  [thumb, () => props.active && audio.value && !problem.value && url.value],
  ([row, src], _, onCleanup) => {
    peaks.value = null;
    if (!row || !src) return;
    let request: AbortController | undefined;
    const observer = new IntersectionObserver(entries => {
      request?.abort();
      if (!entries.at(-1)?.isIntersecting) return;
      const controller = new AbortController();
      request = controller;
      void session.assets.waveform(props.asset, controller.signal).then(result => {
        if (controller.signal.aborted) return;
        peaks.value = result;
        observer.disconnect();
      });
    });
    observer.observe(row);
    onCleanup(() => {
      request?.abort();
      observer.takeRecords();
      observer.disconnect();
    });
  },
);
const waveform = computed(() =>
  Array.from(peaks.value ?? [], (peak, i) => {
    const height = Math.max(8, peak);
    return `M${i + 0.5} -${height}V${height}`;
  }).join(''),
);

const loading = computed(
  () => !problem.value && ((!props.inline && !url.value) || (audio.value && seconds.value == null)),
);
const info = computed(() => {
  if (problem.value) return problem.value;
  if (loading.value) return 'Loading…';
  if (!audio.value) return props.size;
  const s = seconds.value!;
  if (s < 1) return `${Math.max(1, Math.round(s * 1000))} ms`;
  if (s < 60) return `${s.toFixed(2)} s`;
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
});
</script>

<template>
  <div class="asset" :class="{ selected }">
    <button
      v-if="audio"
      type="button"
      class="preview"
      data-testid="asset-preview"
      :class="{ playing }"
      :aria-label="`${playing ? 'Stop' : 'Preview'} ${asset.name}`"
      :title="problem || (playing ? 'Stop' : 'Preview')"
      :disabled="!playing && (!url || !!problem)"
      @click="$emit('preview')"
    >
      <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
        <path v-if="playing" d="M3 3h10v10H3z" />
        <path v-else d="M4 2 14 8 4 14z" />
      </svg>
    </button>
    <button
      type="button"
      ref="thumb"
      class="thumb as-written"
      :title="`${asset.id} (${size}) — ${protectedBy || 'No known uses'}${problem ? ' — ' + problem : ''}`"
      :aria-pressed="selected"
      :data-asset="asset.id"
      :draggable="!inline"
      @dragstart="$emit('drag', $event)"
      @dragend="endAssetDrag"
      @click="$emit('select', $event)"
    >
      <img
        v-if="active && isImageAsset(asset) && url && !badImage"
        :src="url"
        alt=""
        draggable="false"
        @error="badImage = true"
      />
      <span
        v-else-if="isFontAsset(asset) && url"
        class="font"
        aria-hidden="true"
        :style="{ fontFamily: `'${assetFontFamily(asset.id)}'` }"
        >Aa</span
      >
      <svg
        v-else-if="!audio"
        class="file"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        aria-hidden="true"
      >
        <path d="M6 3h8l5 5v13H6zM14 3v6h5M9 13h7M9 17h5" />
      </svg>
      <svg
        v-if="peaks"
        class="waveform"
        data-testid="asset-waveform"
        :viewBox="`0 -255 ${peaks.length} 510`"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <path :d="waveform" stroke="currentColor" stroke-width=".78" />
      </svg>
      <span class="name">{{ asset.name }}</span>
      <span class="info" :class="{ problem }"><ActivityIndicator v-if="loading" />{{ info }}</span>
      <svg
        v-if="protectedBy"
        class="used"
        width="13"
        height="13"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        aria-hidden="true"
      >
        <path d="M6 6l3-3a3 3 0 0 1 4 4l-3 3M10 10l-3 3a3 3 0 0 1-4-4l3-3M6 10l4-4" />
      </svg>
    </button>
    <button
      v-if="!inline"
      type="button"
      class="remove"
      :aria-label="`Remove ${asset.name}`"
      :title="protectedBy || `Remove ${asset.name}`"
      :disabled="!!protectedBy"
      @click="$emit('remove')"
    >
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
        <path
          d="M2 2l8 8M10 2l-8 8"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
        />
      </svg>
    </button>
  </div>
</template>

<style scoped>
.asset {
  position: relative;
  display: flex;
  align-items: center;
  min-width: 0;
  border-radius: var(--radius-control);
  border: 1px solid transparent;
}
.asset.selected {
  background: var(--app-field);
  border-color: var(--selection);
}
.thumb,
.preview {
  display: flex;
  align-items: center;
  background: transparent;
  border: 0;
}
.thumb {
  position: relative;
  isolation: isolate;
  flex: 1;
  min-width: 0;
  min-height: 36px;
  gap: 7px;
  padding: 4px 28px 4px 5px;
  font-family: var(--font-ui);
  font-size: 13px;
}
.waveform {
  position: absolute;
  inset: 4px;
  width: calc(100% - 8px);
  height: calc(100% - 8px);
  color: var(--accent-text);
  opacity: 0.17;
  pointer-events: none;
  z-index: -1;
}
.thumb[draggable='true'] {
  cursor: grab;
}
.thumb[draggable='true']:active {
  cursor: grabbing;
}
.preview,
.thumb img,
.file,
.font {
  flex: none;
  width: 24px;
  height: 24px;
  padding: 0;
  border-radius: var(--radius-control);
}
.preview,
.font {
  display: grid;
  place-items: center;
}
.preview {
  margin-left: 5px;
  margin-right: 2px;
  color: var(--accent-text);
}
.preview.playing,
.preview.playing:hover:not(:disabled) {
  background: var(--accent);
  color: var(--text-on-accent);
}
.thumb img {
  object-fit: cover;
}
.file,
.info,
.used {
  color: var(--text-muted);
}
.font {
  font-size: 17px;
}
.name {
  text-overflow: ellipsis;
  white-space: nowrap;
  overflow: hidden;
  text-align: left;
  flex: 1;
}
.info {
  flex: none;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.waveform ~ .info {
  color: color-mix(in srgb, var(--text-muted) 56%, var(--text-primary));
}
.info.problem {
  color: var(--state-warn);
}
.used {
  position: absolute;
  right: 9px;
}
.remove {
  visibility: hidden;
  position: absolute;
  top: 6px;
  right: 3px;
  width: 24px;
  height: 24px;
  display: grid;
  place-items: center;
  padding: 0;
  border: 1px solid var(--app-card);
  border-radius: 50%;
  clip-path: none;
  background: var(--ink);
  color: var(--text-on-ink);
}
.asset:hover .remove,
.asset:focus-within .remove {
  visibility: visible;
}
.asset:not(:hover) .thumb:focus:not(:focus-visible) + .remove {
  visibility: hidden;
}
.remove:hover:not(:disabled) {
  background: var(--accent);
  color: var(--text-on-accent);
}
.remove:disabled {
  opacity: 1;
  background: var(--app-card);
  border-color: var(--line-subtle);
  color: var(--text-muted);
  cursor: not-allowed;
}
</style>
