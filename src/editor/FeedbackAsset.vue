<script setup lang="ts">
// One asset in the feedback form's list: whether it goes with the work, what it is, and its size.
import { computed, ref } from 'vue';
import { assetType } from '../work/asset-list.ts';
import { isImageAsset, type AssetMeta } from '../work/ui.ts';
import { useAssetPeaks } from './asset-peaks.ts';
import { useSession } from './context.ts';
import { sizeText } from './size-text.ts';

const props = defineProps<{
  asset: AssetMeta;
  chosen: boolean;
  used: boolean;
  disabled: boolean;
}>();
defineEmits<{ pick: [on: boolean] }>();

const session = useSession();
const url = computed(() => session.assetUrls.value[props.asset.id]);
const badImage = ref(false);
const row = ref<HTMLElement>();
const { peaks, waveform } = useAssetPeaks(
  row,
  () => props.asset,
  () => assetType(props.asset.id) === 'audio' && url.value,
);
</script>

<template>
  <label ref="row" class="asset">
    <input
      type="checkbox"
      :checked="chosen"
      :disabled="disabled"
      @change="$emit('pick', ($event.target as HTMLInputElement).checked)"
    />
    <span class="thumb" aria-hidden="true">
      <img
        v-if="isImageAsset(asset) && url && !badImage"
        :src="url"
        alt=""
        @error="badImage = true"
      />
      <svg v-else-if="peaks" :viewBox="`0 -255 ${peaks.length} 510`" preserveAspectRatio="none">
        <path :d="waveform" stroke="currentColor" stroke-width=".78" />
      </svg>
      <svg
        v-else
        class="file"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
      >
        <path d="M6 3h8l5 5v13H6zM14 3v6h5" />
      </svg>
    </span>
    <span class="name as-written">{{ asset.name }}</span>
    <svg
      v-if="used"
      class="used"
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      role="img"
      aria-label="The work uses it"
    >
      <title>The work uses it</title>
      <path d="M6 6l3-3a3 3 0 0 1 4 4l-3 3M10 10l-3 3a3 3 0 0 1-4-4l3-3M6 10l4-4" />
    </svg>
    <span class="size">{{ sizeText(asset.bytes) }}</span>
  </label>
</template>

<style scoped>
.asset {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 28px;
  font-size: 13px;
}
.thumb {
  display: grid;
  place-items: center;
  flex: none;
  width: 44px;
  height: 22px;
  border-radius: var(--radius-control);
  background: var(--app-chrome);
  color: var(--text-muted);
  overflow: hidden;
}
.thumb img,
.thumb svg {
  width: 100%;
  height: 100%;
}
.thumb img {
  object-fit: cover;
}
.thumb .file {
  width: 16px;
  height: 16px;
}
.name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.used,
.size {
  flex: none;
  color: var(--text-muted);
}
.size {
  min-width: 52px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
</style>
