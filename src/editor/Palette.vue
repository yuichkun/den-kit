<script setup lang="ts">
// The search popup (Tab on the patch) for adding a block, a control or a part by name.
// Only a moving mouse chooses a row, so rows that slide under a resting mouse
// while typing never take the choice.
import { computed, nextTick, onMounted, onUnmounted, ref, useId, watch } from 'vue';
import type { NodeDef } from '../work/catalog.ts';
import { partUses } from '../work/parts.ts';
import { useSession } from './context.ts';
import { composing } from './keys.ts';
import { fitPopupStyle } from './popup-fit.ts';

/**
 * `at`: where its top left corner goes in the patch, which it moves to fit the patch. `rise`: it
 * was opened at no point of its own (Tab), so it moves up in a short patch to keep its height.
 */
const props = defineProps<{ at: { x: number; y: number }; rise?: boolean }>();
const emit = defineEmits<{ (e: 'pick', type: string): void; (e: 'close'): void }>();
const session = useSession();
const query = ref('');
const input = ref<HTMLInputElement | null>(null);
const active = ref(0);
const box = ref<HTMLElement | null>(null);
const place = ref<Record<string, string>>({});
async function fit() {
  place.value = {};
  await nextTick();
  if (box.value) place.value = fitPopupStyle(box.value, props.at, props.rise);
}
onMounted(fit);
watch(() => `${props.at.x},${props.at.y}`, fit);
const order = [
  'part',
  'mine',
  'voice',
  'source',
  'filter',
  'envelope',
  'modulation',
  'fx',
  'dynamics',
  'math',
  'ui',
  'code',
  'io',
];
type Entry = Pick<NodeDef, 'type' | 'title' | 'summary' | 'category' | 'keywords'>;
/** The parts of this patch can be used again anywhere they fit (never inside themselves). */
const parts = computed<Entry[]>(() => {
  const doc = session.doc.value,
    scope = session.scope.value;
  return Object.values(doc.parts)
    .filter(p => !scope || !partUses(doc, p.id, scope))
    .map(p => ({
      type: `part:${p.id}`,
      title: p.name,
      category: 'part',
      summary: p.doc ?? 'A part of this patch (use it again).',
      keywords: ['part', p.id],
    }));
});
/** My parts: saved parts every patch can place. */
const mine = computed<Entry[]>(() =>
  Object.values(session.myParts.value.parts).map(p => ({
    type: `mine:${p.id}`,
    title: p.name,
    category: 'mine',
    summary: p.doc ?? 'Saved in My parts.',
    keywords: ['my part', 'mine', p.id],
  })),
);
const matches = computed<Entry[]>(() => {
  const q = query.value.trim().toLowerCase();
  const inside = !!session.scope.value;
  // Inside a part: no controls or singletons (they stay in the main patch), and its inputs and outputs can be added.
  const blocks = session.catalog
    .list()
    .filter(
      d =>
        d.palette !== 'never' &&
        (d.palette !== 'inside' || inside) &&
        !(inside && (d.kind === 'widget' || d.singleton)) &&
        !(d.singleton && Object.values(session.doc.value.nodes).some(n => n.type === d.type)),
    );
  const all: Entry[] = [...parts.value, ...mine.value, ...blocks];
  const scored = all
    .map(d => {
      const hay = [d.title, d.type, d.summary, ...(d.keywords ?? [])].join(' ').toLowerCase();
      const score = !q
        ? 1
        : d.title.toLowerCase().startsWith(q)
          ? 3
          : (d.keywords ?? []).some(k => k.startsWith(q))
            ? 2
            : hay.includes(q)
              ? 1
              : 0;
      return { d, score };
    })
    .filter(x => x.score > 0);
  return scored
    .sort(
      (a, b) =>
        b.score - a.score ||
        order.indexOf(a.d.category) - order.indexOf(b.d.category) ||
        a.d.title.localeCompare(b.d.title),
    )
    .map(x => x.d);
});
const list = useId();
const optionId = (i: number) => `${list}-${i}`;
const activeOption = computed(() => (matches.value.length ? optionId(active.value) : undefined));
function closeOutside(target: EventTarget | null) {
  if (!(target instanceof Node && box.value?.contains(target))) emit('close');
}
const onPointerDown = (e: PointerEvent) => closeOutside(e.target);
onMounted(() => {
  document.addEventListener('pointerdown', onPointerDown, true);
  void nextTick(() => input.value?.focus());
});
onUnmounted(() => document.removeEventListener('pointerdown', onPointerDown, true));
/** The arrow keys move through the matches; the list scrolls to keep the one picked in view. */
const show = () =>
  nextTick(() =>
    document.getElementById(optionId(active.value))?.scrollIntoView({ block: 'nearest' }),
  );
function key(e: KeyboardEvent) {
  if (composing(e)) return;
  if (e.key === 'ArrowDown') {
    active.value = Math.min(matches.value.length - 1, active.value + 1);
    void show();
    e.preventDefault();
  } else if (e.key === 'ArrowUp') {
    active.value = Math.max(0, active.value - 1);
    void show();
    e.preventDefault();
  } else if (e.key === 'Enter' && matches.value[active.value]) {
    e.preventDefault();
    emit('pick', matches.value[active.value]!.type);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    emit('close');
  }
}
</script>

<template>
  <div
    ref="box"
    class="palette"
    :style="place"
    @pointerdown.stop
    @focusout="closeOutside($event.relatedTarget)"
    @keydown="key"
  >
    <input
      ref="input"
      v-model="query"
      type="text"
      placeholder="Add a block… (osc, filter, delay, knob)"
      role="combobox"
      aria-label="Add a block"
      aria-autocomplete="list"
      aria-expanded="true"
      :aria-controls="list"
      :aria-activedescendant="activeOption"
      data-testid="palette-search"
      @input="active = 0"
    />
    <ul
      :id="list"
      role="listbox"
      aria-label="Matches"
      :aria-activedescendant="activeOption"
      tabindex="0"
    >
      <!-- prettier-ignore -->
      <li v-for="(d, i) in matches" :id="optionId(i)" :key="d.type" role="option" :aria-selected="i === active" :class="{ active: i === active }" :data-type="d.type" @mousemove="active = i" @click="emit('pick', d.type)">
        <b>{{ d.title }}</b> <span class="cat">{{ d.category === 'mine' ? 'my part' : d.category }}</span>
        <div class="muted">{{ d.summary }}</div>
      </li>
      <li v-if="!matches.length" class="muted" role="option" aria-disabled="true">
        No block matches “{{ query }}”.
      </li>
    </ul>
  </div>
</template>

<style scoped>
.palette {
  position: absolute;
  z-index: 20;
  width: min(320px, var(--room-width, 320px));
  max-height: min(420px, var(--room-height, 420px));
  display: flex;
  flex-direction: column;
  background: var(--app-chrome);
  border: 1px solid var(--line-subtle);
  border-radius: var(--radius-panel);
  box-shadow: var(--shadow-menu);
}
input {
  margin: 8px;
}
ul {
  list-style: none;
  margin: 0;
  padding: 0 0 6px;
  overflow: auto;
}
li {
  padding: 5px 10px;
  cursor: pointer;
  font-size: 12px;
}
li.active {
  background: color-mix(in srgb, var(--selection) 13%, transparent);
}
li.active .cat,
li.active .muted {
  color: var(--text-primary);
}
.cat {
  font-size: 10px;
  color: var(--text-muted);
  text-transform: var(--case-control);
  margin-left: 4px;
}
</style>
