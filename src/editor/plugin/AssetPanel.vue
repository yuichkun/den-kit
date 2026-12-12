<script setup lang="ts">
// The patch's assets: pictures, fonts and sounds. Drop files here (or on the
// plugin), or add pictures and fonts with the button; each keeps where it came
// from and its licence, and is renamed without its extension (which says what
// the file is). A picture can go on the plugin or become its background.
import { computed, ref, watch } from 'vue';
import {
  assetFontFamily,
  isFontAsset,
  isImageAsset,
  type AssetMeta,
  assetsOf,
} from '../../work/ui.ts';
import { workAssetUses } from '../../work/asset-uses.ts';
import { splitFileName } from '../../work/files.ts';
import { placePicture } from '../../screen/edit.ts';
import { useSession } from '../context.ts';
import { vLabelled } from '../labelled.ts';

const session = useSession();
const doc = computed(() => session.doc.value);
const assets = computed(() => Object.values(assetsOf(doc.value.files)));
const current = ref<string | null>(null);
const asset = computed(() =>
  current.value ? assetsOf(doc.value.files)[current.value] : undefined,
);
// The extension says what the file is, so the name is edited without it.
const name = computed(() =>
  asset.value ? splitFileName(asset.value.name, asset.value.mime) : { stem: '', ext: '' },
);
const uses = computed(() => workAssetUses(doc.value));
const input = ref<HTMLInputElement | null>(null);
const over = ref(false);
const address = ref('');
const importing = ref(false);
watch(session.loadEpoch, () => {
  address.value = '';
});

function commit(...args: Parameters<typeof session.commit>) {
  const r = session.commit(...args);
  if (!r.ok) session.toast('warn', r.error.message);
  return r;
}
async function addFiles(files: FileList | File[] | null) {
  for (const file of Array.from(files ?? [])) {
    const meta = await session.addAssetFile(file);
    if (meta) current.value = meta.id;
  }
}
async function importUrl() {
  if (importing.value || !address.value.trim()) return;
  const epoch = session.loadEpoch.value;
  importing.value = true;
  try {
    // A download address can contain credentials. Keep only the file, as for a drop.
    const { asset } = await session.importFromUrl(address.value.trim());
    if (epoch !== session.loadEpoch.value) return;
    const meta = session.assets.place(asset, asset.name, path => !!doc.value.files[path]);
    const result = commit([{ op: 'addAsset', asset: meta }], { label: `Add ${meta.name}` });
    if (!result.ok) return;
    current.value = meta.id;
    address.value = '';
    await session.syncAssets();
  } catch {
    if (epoch === session.loadEpoch.value)
      session.toast('warn', 'Could not import this file. Check the URL or drop the file here.');
  } finally {
    importing.value = false;
  }
}
function drop(e: DragEvent) {
  over.value = false;
  e.preventDefault();
  void addFiles(e.dataTransfer?.files ?? null);
}
const size = (a: AssetMeta) =>
  `${a.bytes >= 1048576 ? `${(a.bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(a.bytes / 1024))} KB`}${a.width ? ` · ${a.width}×${a.height}` : ''}`;
function insert(a: AssetMeta) {
  const frame = { x: 0, y: 0, w: doc.value.panel.width, h: doc.value.panel.height };
  const r = commit(
    [
      {
        op: 'addElement',
        element: {
          kind: 'image',
          asset: a.id,
          fit: 'contain',
          name: a.name.replace(/\.[^.]+$/, ''),
          rect: placePicture(a, { x: frame.w / 2, y: frame.h / 2 }, frame),
        },
      },
    ],
    { label: `Put ${a.name} on the plugin` },
  );
  if (r.ok) session.select(r.created);
}
const background = (a: AssetMeta) =>
  commit(
    [{ op: 'setLook', look: { background: [{ kind: 'image', asset: a.id, fit: 'cover' }] } }],
    { label: `Background: ${a.name}` },
  );
function source(key: 'title' | 'author' | 'url' | 'license', value: string) {
  if (!asset.value) return;
  const next = { ...asset.value.source, [key]: value || undefined };
  for (const k of Object.keys(next) as Array<keyof typeof next>) if (!next[k]) delete next[k];
  commit(
    [
      {
        op: 'updateAsset',
        id: asset.value.id,
        set: { source: Object.keys(next).length ? next : null },
      },
    ],
    { label: 'Asset source' },
  );
}
function rename(a: AssetMeta, stem: string) {
  const before = new Set(Object.keys(assetsOf(doc.value.files)));
  const r = commit([{ op: 'updateAsset', id: a.id, set: { name: stem } }], {
    label: 'Rename asset',
  });
  // The renamed asset stays the one shown.
  if (r.ok)
    current.value =
      Object.keys(assetsOf(doc.value.files)).find(id => !before.has(id)) ?? current.value;
}
function remove(a: AssetMeta) {
  const r = commit([{ op: 'removeAsset', id: a.id }], { label: `Remove ${a.name}` });
  if (r.ok && current.value === a.id) current.value = null;
}
function usedBy(a: AssetMeta) {
  const refs = uses.value.get(a.id);
  return refs ? `Used by ${refs.join(', ')}` : '';
}
</script>

<template>
  <div
    class="assets"
    :class="{ over }"
    data-testid="asset-panel"
    @dragover.prevent="over = true"
    @dragleave="over = false"
    @drop="drop"
  >
    <div class="grid">
      <div v-for="a in assets" :key="a.id" class="asset">
        <button
          type="button"
          class="thumb"
          :class="{ current: a.id === current, unused: !uses.get(a.id) }"
          :title="`${a.name} (${size(a)})${uses.get(a.id) ? ` — used by ${uses.get(a.id)!.join(', ')}` : ' — not used'}`"
          :aria-label="a.name"
          :aria-expanded="a.id === current"
          :data-asset="a.id"
          @click="current = a.id === current ? null : a.id"
        >
          <img
            v-if="isImageAsset(a) && session.assetUrls.value[a.id]"
            :src="session.assetUrls.value[a.id]"
            alt=""
            draggable="false"
          />
          <span
            v-else-if="isFontAsset(a)"
            class="font"
            :style="{ fontFamily: `'${assetFontFamily(a.id)}'` }"
            >Aa</span
          >
          <span v-else class="missing">?</span>
        </button>
        <button
          type="button"
          class="remove"
          :aria-label="`Remove ${a.name}`"
          :title="usedBy(a) || `Remove ${a.name}`"
          :disabled="!!uses.get(a.id)"
          @click="remove(a)"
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
      <button
        type="button"
        class="thumb add"
        title="Add pictures or fonts (or drop files here)"
        data-testid="asset-add"
        @click="input?.click()"
      >
        +
      </button>
    </div>
    <input
      ref="input"
      type="file"
      multiple
      hidden
      accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml,.woff2,.woff,.ttf,.otf"
      data-testid="asset-input"
      @change="
        addFiles(($event.target as HTMLInputElement).files);
        ($event.target as HTMLInputElement).value = '';
      "
    />
    <div v-if="!assets.length" class="hint">
      Drop pictures (PNG, JPEG, WebP, SVG) or fonts here or on the plugin.
    </div>
    <form v-if="session.host?.fetch" class="row" @submit.prevent="importUrl">
      <input
        v-model="address"
        type="text"
        inputmode="url"
        autocomplete="off"
        spellcheck="false"
        aria-label="Asset URL"
        placeholder="https://…"
        :disabled="importing"
        @keydown.stop
      />
      <button type="submit" class="tiny" :disabled="importing || !address.trim()">
        {{ importing ? 'Importing…' : 'Import URL' }}
      </button>
    </form>
    <div v-if="asset" class="detail" data-testid="asset-detail">
      <div v-labelled class="row">
        <label>Name</label
        ><input
          type="text"
          :value="name.stem"
          data-field="name"
          @change="rename(asset, ($event.target as HTMLInputElement).value)"
        /><span v-if="name.ext" class="ext muted">{{ name.ext }}</span>
      </div>
      <div class="muted small">
        {{ asset.mime }} · {{ size(asset) }}{{ asset.url ? ' · ships with den-kit' : '' }}
      </div>
      <div v-labelled class="row">
        <label>Source</label
        ><input
          type="text"
          placeholder="title"
          :value="asset.source?.title ?? ''"
          @change="source('title', ($event.target as HTMLInputElement).value)"
        />
      </div>
      <div v-labelled class="row">
        <label>Author</label
        ><input
          type="text"
          :value="asset.source?.author ?? ''"
          @change="source('author', ($event.target as HTMLInputElement).value)"
        />
      </div>
      <div v-labelled class="row">
        <label>Link</label
        ><input
          type="text"
          placeholder="https://"
          :value="asset.source?.url ?? ''"
          @change="source('url', ($event.target as HTMLInputElement).value)"
        />
      </div>
      <div v-labelled class="row">
        <label>Licence</label
        ><input
          type="text"
          placeholder="e.g. CC0, own work"
          :value="asset.source?.license ?? ''"
          data-field="license"
          @change="source('license', ($event.target as HTMLInputElement).value)"
        />
      </div>
      <div v-if="isImageAsset(asset)" class="row actions">
        <button type="button" class="tiny" @click="insert(asset)">On the plugin</button
        ><button type="button" class="tiny" @click="background(asset)">Background</button>
      </div>
      <div class="row actions">
        <button
          type="button"
          class="tiny"
          :disabled="!!uses.get(asset.id)"
          :title="usedBy(asset)"
          @click="remove(asset)"
        >
          Remove
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.assets {
  border-radius: var(--radius-control);
  outline: 1px dashed transparent;
}
.assets.over {
  outline-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 6%, transparent);
}
.grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px;
}
.asset {
  position: relative;
  min-width: 0;
}
.thumb {
  width: 100%;
  aspect-ratio: 1;
  padding: 0;
  overflow: hidden;
  display: grid;
  place-items: center;
  background: var(--app-field);
  border: 1px solid var(--line-subtle);
}
.thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.thumb.current {
  border-color: var(--accent);
}
.thumb.unused {
  opacity: 0.75;
}
.thumb.add {
  font-size: 22px;
  color: var(--text-muted);
}
.remove {
  visibility: hidden;
  position: absolute;
  top: -3px;
  right: -3px;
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
.font {
  font-size: 22px;
}
.hint {
  color: var(--text-muted);
  font-size: 13px;
  margin-top: 6px;
}
.detail {
  margin-top: 8px;
}
.row label {
  width: 56px;
}
.row input {
  flex: 1;
  min-width: 0;
}
.ext {
  font-size: 12px;
}
.small {
  font-size: 12px;
  margin: 2px 0 4px;
}
.actions {
  flex-wrap: wrap;
}
.tiny {
  padding: 2px 8px;
  font-size: 12px;
}
</style>
