<script setup lang="ts">
// One work's files, shared across views. Selection belongs to this list, independently
// of the canvas. Only the visible part of a selection can be dragged or removed.
import ActivityIndicator from '../../screen/ActivityIndicator.vue';
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { assetType, listAssets } from '../../work/asset-list.ts';
import { mayReadAssetsInCode, workAssetUses } from '../../work/asset-uses.ts';
import { isText, SOUND_FORMATS, splitFileName } from '../../work/files.ts';
import { assetsOf, isImageAsset, type AssetMeta } from '../../work/ui.ts';
import { stopsSound } from '../../screen/computer-keys.ts';
import { placePicture } from '../../screen/edit.ts';
import { endAssetDrag, startAssetDrag } from '../asset-drag.ts';
import { useAudition } from '../audition.ts';
import { useSession } from '../context.ts';
import { composing, shortcutCode } from '../keys.ts';
import { vLabelled } from '../labelled.ts';
import { sizeText } from '../size-text.ts';
import AssetRow from './AssetRow.vue';

const props = defineProps<{ active: boolean }>();
const session = useSession();
const { playing, toggle, stop } = useAudition(session, () => props.active);
const doc = session.doc;
const files = computed(() => doc.value.files);
const assets = computed(() => listAssets(files.value));
const uses = computed(() => (props.active ? workAssetUses(doc.value) : null));
const checkCode = computed(() => props.active && mayReadAssetsInCode(doc.value));
function protectedBy(a: AssetMeta) {
  const refs = uses.value?.get(a.id);
  if (refs) return `used by ${refs.join(', ')}`;
  return isText(files.value[a.id]) ? 'edit this text file in Code' : '';
}

const query = ref('');
const kind = ref('all');
const list = ref<HTMLElement>();
const visible = computed(() => {
  const search = query.value.trim().toLowerCase();
  return assets.value.filter(
    a =>
      (kind.value === 'all' || kind.value === assetType(a.id)) &&
      a.name.toLowerCase().includes(search),
  );
});
const selected = shallowRef(new Set<string>());
const picked = computed(() => visible.value.filter(a => selected.value.has(a.id)));
const hidden = computed(() => selected.value.size - picked.value.length);
const asset = computed(() => (picked.value.length === 1 ? picked.value[0] : undefined));
const name = computed(() =>
  asset.value ? splitFileName(asset.value.name, asset.value.mime) : { stem: '', ext: '' },
);
let anchor = '';
function select(ids: string[]) {
  selected.value = new Set(ids);
  anchor = ids[0] ?? '';
}
function pick(id: string, e: MouseEvent | KeyboardEvent) {
  const extend = e.ctrlKey || e.metaKey;
  const from = visible.value.findIndex(a => a.id === anchor);
  if (e.shiftKey && from >= 0) {
    const to = visible.value.findIndex(a => a.id === id);
    const range = visible.value.slice(Math.min(from, to), Math.max(from, to) + 1);
    selected.value = new Set([...(extend ? selected.value : []), ...range.map(a => a.id)]);
  } else if (extend) {
    const next = new Set(selected.value);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    selected.value = next;
    anchor = id;
  } else {
    select(e instanceof MouseEvent && asset.value?.id === id ? [] : [id]);
  }
}
function selectVisible(all: boolean) {
  const next = new Set(selected.value);
  for (const a of visible.value) {
    if (all) next.add(a.id);
    else next.delete(a.id);
  }
  selected.value = next;
  anchor = all ? (visible.value[0]?.id ?? '') : '';
}
watch(assets, () => {
  const remaining = [...selected.value].filter(id => doc.value.files[id]);
  if (selected.value.size !== remaining.length) select(remaining);
});
watch(visible, rows => {
  if (playing.value && !rows.some(a => a.id === playing.value)) stop();
});
function drag(e: DragEvent, id: string) {
  startAssetDrag(e, session, selected.value.has(id) ? picked.value.map(a => a.id) : [id]);
}
onBeforeUnmount(endAssetDrag);

function commit(...args: Parameters<typeof session.commit>) {
  const r = session.commit(...args);
  if (!r.ok) session.toast('warn', r.error.message);
  return r;
}
const input = ref<HTMLInputElement>();
const over = ref(false);
const showUrl = ref(false);
const address = ref('');
const importing = ref(false);
watch(session.loadEpoch, () => {
  select([]);
  kind.value = 'all';
  query.value = address.value = '';
  showUrl.value = importing.value = over.value = false;
  if (list.value) list.value.scrollTop = 0;
});
async function addFiles(files?: FileList | null) {
  if (!files?.length) return;
  const added = await session.addAssetFiles(Array.from(files));
  const last = added.at(-1);
  if (last)
    select(added.length > 1 && added.every(a => assetType(a.id) === 'audio') ? [] : [last.id]);
}
const canImportUrl = session.feature('importFromUrl').is === 'available';
async function importUrl() {
  if (importing.value || !address.value.trim()) return;
  const epoch = session.importEpoch;
  const work = session.loadEpoch.value;
  importing.value = true;
  try {
    // A download address can contain credentials. Keep only the file, as for a drop.
    const { asset } = await session.importFromUrl(address.value.trim());
    if (epoch !== session.importEpoch) return;
    const meta = session.assets.place(asset, asset.name, path => !!doc.value.files[path]);
    const result = commit([{ op: 'addAsset', asset: meta }], { label: `Add ${meta.name}` });
    if (!result.ok) return;
    select([meta.id]);
    address.value = '';
    await session.syncAssets();
  } catch {
    if (epoch === session.importEpoch)
      session.toast('warn', 'Could not import this file. Check the URL or drop the file here.');
  } finally {
    if (work === session.loadEpoch.value) importing.value = false;
  }
}
async function copyPath(path: string) {
  try {
    await navigator.clipboard.writeText(path);
    session.toast('info', 'Asset path copied.');
  } catch {
    session.toast('warn', `Could not copy the asset path. Select and copy ${path}.`);
  }
}
const size = (a: AssetMeta) => `${sizeText(a.bytes)}${a.width ? ` · ${a.width}×${a.height}` : ''}`;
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
    { label: `Add ${a.name} to the UI` },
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
function rename(a: AssetMeta, field: HTMLInputElement) {
  const before = assetsOf(doc.value.files);
  const r = commit([{ op: 'updateAsset', id: a.id, set: { name: field.value } }], {
    label: 'Rename asset',
  });
  if (!r.ok) {
    field.value = name.value.stem;
    return;
  }
  const path = Object.keys(assetsOf(doc.value.files)).find(id => !before[id]);
  if (path) select([path]);
}

// The prompt refers to these files only. Any edit or change in the visible
// selection dismisses it, so a confirmation can never affect a replacement.
const pending = shallowRef<AssetMeta[]>([]);
const removable = computed(() => pending.value.filter(a => !protectedBy(a)));
const cancel = ref<HTMLButtonElement>();
const add = ref<HTMLButtonElement>();
// The focused control can disappear on removal. Keep the next key in the list.
function focusRow(index: number) {
  void nextTick(() => {
    const rows = list.value?.querySelectorAll<HTMLButtonElement>('[data-asset]');
    if (props.active) (rows?.[Math.min(index, rows.length - 1)] ?? add.value)?.focus();
  });
}
function cancelRemoval() {
  const index = visible.value.indexOf(pending.value[0]!);
  pending.value = [];
  focusRow(index);
}
watch(
  [selected, query, kind, doc, () => props.active],
  () => {
    if (pending.value.length) pending.value = [];
  },
  { flush: 'sync' },
);

function askRemove(rows: AssetMeta[]) {
  if (!rows.length) return;
  if (rows.length === 1 && !protectedBy(rows[0]!) && !checkCode.value) {
    remove(rows);
    return;
  }
  pending.value = rows;
  void nextTick(() => cancel.value?.focus());
}
function remove(rows: AssetMeta[]) {
  if (!rows.length) return;
  const index = visible.value.indexOf(rows[0]!);
  commit(
    rows.map(a => ({ op: 'removeAsset', id: a.id })),
    {
      label: rows.length === 1 ? `Remove ${rows[0]!.name}` : `Remove ${rows.length} files`,
    },
  );
  focusRow(index);
}
function keys(e: KeyboardEvent) {
  if (stopsSound(e)) return;
  const target = e.target as HTMLElement;
  const mod = e.ctrlKey || e.metaKey;
  if (composing(e)) {
    e.stopPropagation();
    return;
  }
  if (target instanceof HTMLInputElement && target.type === 'text') {
    e.stopPropagation();
    if (e.key === 'Escape' || (e.key === 'Enter' && target.closest('.detail'))) {
      e.preventDefault();
      if (e.key === 'Escape' && target.dataset.committed !== undefined)
        target.value = target.dataset.committed;
      focusRow(asset.value ? visible.value.indexOf(asset.value) : 0);
    }
    return;
  }
  const selectAll = mod && shortcutCode(e) === 'KeyA';
  if (mod && !selectAll) return;
  e.stopPropagation();
  if (e.key === 'Escape') {
    if (pending.value.length) cancelRemoval();
    else select([]);
  } else if (selectAll) {
    selectVisible(true);
  } else if (e.key === 'Delete' || e.key === 'Backspace') {
    if (!pending.value.length && !e.repeat) askRemove(picked.value);
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const row = target.closest('.asset');
    if (!row) return;
    const next = e.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling;
    const button = next?.querySelector<HTMLButtonElement>('[data-asset]');
    if (button) {
      button.focus();
      pick(button.dataset.asset!, e);
    }
  } else return;
  e.preventDefault();
}
</script>

<template>
  <div
    class="assets"
    :class="{ over }"
    data-testid="asset-panel"
    @keydown="keys"
    @dragover.prevent="over = !!$event.dataTransfer?.types.includes('Files')"
    @dragleave="over = false"
    @drop.prevent="
      over = false;
      addFiles($event.dataTransfer?.files);
    "
  >
    <div class="tools">
      <div class="row">
        <button
          type="button"
          ref="add"
          class="primary"
          :title="`Add audio (${SOUND_FORMATS}), pictures or fonts`"
          aria-label="Add files"
          data-testid="asset-add"
          @click="input?.click()"
        >
          Add files…
        </button>
        <button
          v-if="canImportUrl"
          type="button"
          :aria-expanded="showUrl"
          :disabled="importing"
          @click="showUrl = !showUrl"
        >
          From URL
        </button>
      </div>
      <input
        ref="input"
        type="file"
        multiple
        hidden
        accept=".wav,.mp3,.ogg,.flac,.m4a,image/png,image/jpeg,image/webp,image/gif,image/svg+xml,.woff2,.woff,.ttf,.otf"
        data-testid="asset-input"
        @change="
          addFiles(($event.target as HTMLInputElement).files);
          ($event.target as HTMLInputElement).value = '';
        "
      />
      <form v-if="canImportUrl && showUrl" class="row" @submit.prevent="importUrl">
        <input
          v-model="address"
          type="text"
          inputmode="url"
          autocomplete="off"
          spellcheck="false"
          aria-label="Asset URL"
          placeholder="https://…"
          :disabled="importing"
        />
        <button type="submit" :disabled="importing || !address.trim()">
          <ActivityIndicator v-if="importing" />{{ importing ? 'Importing…' : 'Import URL' }}
        </button>
      </form>
    </div>
    <div v-if="assets.length" class="browse">
      <div class="row">
        <input
          v-model="query"
          type="text"
          data-testid="asset-search"
          aria-label="Search assets"
          placeholder="Search files"
          spellcheck="false"
        />
        <select v-model="kind" data-testid="asset-type" aria-label="Asset type">
          <option value="all">All types</option>
          <option value="audio">Audio</option>
          <option value="image">Images</option>
          <option value="font">Fonts</option>
          <option value="other">Other</option>
        </select>
      </div>
      <div class="selection">
        <input
          type="checkbox"
          aria-label="Select all visible files"
          :disabled="!visible.length"
          :checked="!!visible.length && picked.length === visible.length"
          :indeterminate="picked.length > 0 && picked.length < visible.length"
          @change="selectVisible(($event.target as HTMLInputElement).checked)"
        />
        <span class="muted" aria-live="polite">
          {{
            picked.length ? `${picked.length} selected` : `${visible.length} of ${assets.length}`
          }}
          {{ hidden ? ` · ${hidden} hidden` : '' }}
        </span>
        <button
          v-if="picked.length > 1"
          type="button"
          data-testid="asset-remove-selection"
          @click="askRemove(picked)"
        >
          Remove…
        </button>
      </div>
    </div>
    <div ref="list" class="list">
      <details v-if="session.importWarnings.value.length" class="warnings">
        <summary>{{ session.importWarnings.value.length }} import warnings</summary>
        <p v-for="(message, index) in session.importWarnings.value" :key="index">{{ message }}</p>
        <button
          type="button"
          @click="
            session.importWarnings.value = [];
            focusRow(0);
          "
        >
          Dismiss
        </button>
      </details>
      <div v-if="!assets.length" class="hint">
        Drop audio ({{ SOUND_FORMATS }}), pictures (PNG, JPEG, WebP, GIF, SVG) or fonts here.
      </div>
      <div v-else-if="!visible.length" class="hint">No matching files.</div>
      <AssetRow
        v-for="a in visible"
        :key="a.id"
        :asset="a"
        :active="active"
        :selected="selected.has(a.id)"
        :playing="playing === a.id"
        :size="size(a)"
        :protected-by="protectedBy(a)"
        :inline="isText(files[a.id])"
        @select="pick(a.id, $event)"
        @drag="drag($event, a.id)"
        @preview="toggle(a)"
        @remove="askRemove([a])"
      />
    </div>
    <div v-if="pending.length" class="detail confirmation" role="group" aria-label="Remove files">
      <strong v-if="removable.length"
        >Remove {{ removable.length }} of {{ pending.length }}?</strong
      >
      <strong v-else>These files must stay.</strong>
      <div class="pending-files" tabindex="0">
        <div v-for="a in pending" :key="a.id">
          {{ a.id }}{{ protectedBy(a) ? ` — kept, ${protectedBy(a)}` : '' }}
        </div>
      </div>
      <p v-if="checkCode">Code may refer to these paths. Check it before removing files.</p>
      <div class="row">
        <button ref="cancel" type="button" @click="cancelRemoval">Cancel</button>
        <button
          v-if="removable.length"
          type="button"
          data-testid="asset-remove-confirm"
          @click="remove(removable)"
        >
          Remove {{ removable.length }}
        </button>
      </div>
    </div>
    <div v-else-if="asset" :key="asset.id" class="detail" data-testid="asset-detail">
      <div v-if="!isText(files[asset.id])" v-labelled class="row">
        <label>Name</label
        ><input
          type="text"
          :value="name.stem"
          :data-committed="name.stem"
          data-field="name"
          @change="rename(asset, $event.target as HTMLInputElement)"
        /><span v-if="name.ext" class="ext muted">{{ name.ext }}</span>
      </div>
      <div class="muted small">
        {{ asset.mime }} · {{ size(asset) }}{{ asset.url ? ' · ships with den-kit' : '' }}
      </div>
      <div class="row">
        <span class="path">{{ asset.id }}</span>
        <button type="button" data-testid="asset-copy" @click="copyPath(asset.id)">
          Copy path
        </button>
      </div>
      <div class="muted small">
        {{ protectedBy(asset) || 'No known uses' }}
      </div>
      <template v-if="!isText(files[asset.id])">
        <div v-if="checkCode" class="caution">
          Code may refer to this path. Check it before renaming or removing the file.
        </div>
        <div class="row actions">
          <template v-if="isImageAsset(asset) && session.screenFocus.value">
            <button type="button" @click="insert(asset)">Add to UI</button>
            <button type="button" @click="background(asset)">Background</button>
          </template>
          <button
            type="button"
            :disabled="!!protectedBy(asset)"
            :title="protectedBy(asset)"
            @click="askRemove([asset])"
          >
            Remove
          </button>
        </div>
        <details class="credits">
          <summary>Source and licence</summary>
          <div v-labelled class="row">
            <label>Title</label
            ><input
              type="text"
              :value="asset.source?.title ?? ''"
              :data-committed="asset.source?.title ?? ''"
              @change="source('title', ($event.target as HTMLInputElement).value)"
            />
          </div>
          <div v-labelled class="row">
            <label>Author</label
            ><input
              type="text"
              :value="asset.source?.author ?? ''"
              :data-committed="asset.source?.author ?? ''"
              @change="source('author', ($event.target as HTMLInputElement).value)"
            />
          </div>
          <div v-labelled class="row">
            <label>Link</label
            ><input
              type="text"
              placeholder="https://"
              :value="asset.source?.url ?? ''"
              :data-committed="asset.source?.url ?? ''"
              @change="source('url', ($event.target as HTMLInputElement).value)"
            />
          </div>
          <div v-labelled class="row">
            <label>Licence</label
            ><input
              type="text"
              placeholder="e.g. CC0, own work"
              :value="asset.source?.license ?? ''"
              :data-committed="asset.source?.license ?? ''"
              @change="source('license', ($event.target as HTMLInputElement).value)"
            />
          </div>
        </details>
      </template>
    </div>
  </div>
</template>
<style scoped>
.assets {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  font: 13px var(--font-ui);
  outline: 2px dashed transparent;
  outline-offset: -2px;
}
.assets.over {
  outline-color: var(--accent);
}
.tools,
.browse {
  flex: none;
  padding: 6px 10px;
  border-bottom: 1px solid var(--line-subtle);
}
.selection {
  display: flex;
  gap: 5px;
  align-items: center;
  min-height: 26px;
  font-size: 12px;
}
.selection button {
  margin-left: auto;
}
.list {
  min-height: 44px;
  flex: 1;
  overflow-y: auto;
  padding: 5px 6px;
}
.warnings {
  padding: 5px;
  overflow-wrap: anywhere;
  color: var(--state-warn);
}
.warnings summary,
.credits summary {
  cursor: pointer;
}
.hint {
  color: var(--text-muted);
  line-height: 1.5;
  padding: 12px 6px;
}
.detail {
  padding: 8px 10px;
  max-height: 48%;
  min-height: 0;
  border-top: 1px solid var(--line-subtle);
  overflow-y: auto;
  overflow-wrap: anywhere;
  line-height: 1.4;
}
.confirmation {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.pending-files {
  min-height: 2.8em;
  overflow-y: auto;
}
.confirmation p {
  margin: 0;
}
.detail .path {
  flex: 1;
  font: 12px var(--font-mono);
  user-select: text;
}
.row label {
  width: 56px;
}
.row input {
  flex: 1;
  min-width: 0;
}
.ext,
.small {
  font-size: 12px;
}
.small {
  margin: 2px 0 4px;
}
.caution {
  color: var(--state-warn);
}
.credits {
  margin-top: 8px;
  border-top: 1px solid var(--line-subtle);
}
.credits summary {
  padding: 6px 0;
  font-weight: var(--weight-title);
}
.actions {
  flex-wrap: wrap;
}
</style>
