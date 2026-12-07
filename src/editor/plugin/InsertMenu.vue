<script setup lang="ts">
// "Add to the plugin": type to filter, arrows and Enter to pick, Esc to close.
// Pictures list the patch's assets. Only a moving mouse chooses a row, so rows
// that slide under a resting mouse while typing never take the choice.
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { INSERTABLES } from '../../screen/inserts.ts';
import { isImageAsset, assetsOf } from '../../work/ui.ts';
import { useSession } from '../context.ts';
import { composing } from '../keys.ts';
import { fitPopupStyle } from '../popup-fit.ts';

/** `at`: where its top left corner goes on the stage, which it moves to fit the stage. */
const props = defineProps<{ at: { x: number; y: number } }>();
const emit = defineEmits<{ (e: 'pick', key: string, asset?: string): void; (e: 'close'): void }>();
const session = useSession();
const query = ref('');
const current = ref(0);
const input = ref<HTMLInputElement | null>(null);
const box = ref<HTMLElement | null>(null);
const place = ref<Record<string, string>>({});
async function fit() {
  place.value = {};
  await nextTick();
  if (box.value) place.value = fitPopupStyle(box.value, props.at);
}
watch(() => `${props.at.x},${props.at.y}`, fit);
// The arrow keys move through the rows from the field; the list scrolls to keep the one picked in view.
watch(current, () =>
  nextTick(() => box.value?.querySelector('.item.current')?.scrollIntoView({ block: 'nearest' })),
);
const rows = computed(() => {
  const q = query.value.trim().toLowerCase();
  const pictures = Object.values(assetsOf(session.doc.value.files))
    .filter(isImageAsset)
    .map(a => ({ key: 'picture', asset: a.id, title: a.name, doc: 'Picture', group: 'Picture' }));
  const all = [
    ...INSERTABLES.filter(i => i.key !== 'picture').map(i => ({
      ...i,
      asset: undefined as string | undefined,
    })),
    ...pictures,
  ];
  if (!q) return all;
  // Names that start with what was typed come first, then names that hold it, then the rest.
  const rank = (title: string) => {
    const t = title.toLowerCase();
    return t.startsWith(q) ? 0 : t.includes(q) ? 1 : 2;
  };
  return all
    .filter(r =>
      `${r.title} ${r.doc} ${r.key} ${'also' in r ? (r.also ?? '') : ''}`.toLowerCase().includes(q),
    )
    .sort((a, b) => rank(a.title) - rank(b.title));
});
function key(e: KeyboardEvent) {
  if (composing(e)) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    emit('close');
  } else if (e.key === 'ArrowDown') {
    e.preventDefault();
    current.value = Math.min(rows.value.length - 1, current.value + 1);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    current.value = Math.max(0, current.value - 1);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const r = rows.value[current.value];
    if (r) emit('pick', r.key, r.asset);
  }
}
onMounted(() => {
  void fit();
  void nextTick(() => input.value?.focus());
});
</script>

<template>
  <div
    ref="box"
    class="insert-menu"
    data-testid="insert-menu"
    :style="place"
    @keydown="key"
    @pointerdown.stop
  >
    <input
      ref="input"
      v-model="query"
      type="text"
      placeholder="Add to the plugin…"
      spellcheck="false"
      data-testid="insert-search"
      @input="current = 0"
    />
    <div class="list">
      <button
        v-for="(r, i) in rows"
        :key="`${r.key}-${r.asset ?? ''}`"
        type="button"
        class="item as-written"
        :class="{ current: i === current }"
        :data-insert="r.key"
        @mousemove="current = i"
        @click="emit('pick', r.key, r.asset)"
      >
        <span class="title">{{ r.title }}</span
        ><span class="doc">{{ r.doc }}</span
        ><span class="group">{{ r.group }}</span>
      </button>
      <div v-if="!rows.length" class="muted empty">Nothing matches.</div>
    </div>
  </div>
</template>

<style scoped>
.insert-menu {
  position: absolute;
  z-index: 30;
  width: min(360px, var(--room-width, 360px));
  max-height: min(420px, var(--room-height, 420px));
  display: flex;
  flex-direction: column;
  background: var(--app-chrome);
  border: 1px solid var(--accent);
  border-radius: var(--radius-panel);
  box-shadow: var(--shadow-menu);
  overflow: hidden;
}
input {
  margin: 8px;
  font-size: 15px;
  padding: 6px 8px;
}
.list {
  overflow: auto;
  padding: 0 6px 6px;
}
.item {
  display: grid;
  grid-template-columns: auto 1fr auto;
  gap: 8px;
  align-items: baseline;
  width: 100%;
  text-align: left;
  background: transparent;
  border: 0;
  clip-path: none;
  box-shadow: none;
  padding: 6px 8px;
  border-radius: var(--radius-control);
}
.item.current {
  background: var(--app-field);
}
/* Only the chosen row is lit: a row under a resting mouse is not chosen until the mouse moves. */
.item:hover:not(.current) {
  background: transparent;
}
.title {
  color: var(--text-primary);
  font-size: 14px;
}
.doc {
  color: var(--text-muted);
  font-size: 12.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.group {
  color: var(--text-muted);
  font-size: 11px;
  text-transform: var(--case-control);
  letter-spacing: 0.06em;
}
.empty {
  padding: 8px;
}
</style>
