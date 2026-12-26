<script setup lang="ts">
// The person's rough sketch over a view: pen and marker strokes, boxes,
// arrows, sticky notes and texts, kept in the view's own coordinates (the
// plugin's design pixels, the patch's positions) so they stay put when the
// view zooms, scrolls or scales. Marks are for the AI: not part of the work,
// not in its undo history (the sketch keeps its own, for ⌘Z and ⇧⌘Z while
// drawing). A stylus draws on touch; otherwise pick a tool
// (the ✎ in the AI panel, or P). Sent marks stay, dimmed, while the AI works.
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import {
  codeEditorOpen,
  composing,
  dialogOpen,
  heldByPen,
  inspectorNavigation,
  shortcutCode,
  sidebarTools,
  startScreenOpen,
} from './keys.ts';
import { useSession } from './context.ts';
import { VIEW_TARGET } from '../ai/seeing.ts';
import type { Mark, Point, SketchView } from '../ai/sketch.ts';

const props = defineProps<{
  view: SketchView;
  /** The plugin: its design size. */ width?: number;
  height?: number;
  /** The patch: the viewport transform. */ viewport?: { x: number; y: number; zoom: number };
}>();
const session = useSession();
const svg = ref<SVGSVGElement | null>(null);
const layer = ref<SVGGElement | null>(null);
const marks = computed(() => session.marksHere(props.view));
const sent = computed(() => session.sentMarks.value);
const here = computed(() => VIEW_TARGET[session.seeing.value.view] === props.view);
const tool = computed(() => (here.value ? session.inking.value : null));
const zoom = computed(() => props.viewport?.zoom ?? 1);
type Draft = Mark & { start?: Point };
const draft = ref<Draft | null>(null);
const editing = ref<{ id: string; added: boolean } | null>(null);
const typed = ref('');
const press = ref<{
  id: string;
  pointer: number;
  screen: Point;
  start: Point;
  offset: Point | null;
} | null>(null);
const writing = computed(() => tool.value === 'note' || tool.value === 'text');

/** A pointer's place in the view's coordinates. */
function toView(e: { clientX: number; clientY: number }): Point {
  const m = layer.value?.getScreenCTM();
  if (!m) return [0, 0];
  const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
  return [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10];
}
const strokeWidth = (kind: Mark['kind']) => (kind === 'marker' ? 14 : 3) / zoom.value;

function editText(mark: Mark, added = false) {
  editing.value = { id: mark.id, added };
  typed.value = mark.text ?? '';
  void nextTick(() =>
    svg.value?.querySelector<HTMLTextAreaElement>(`[data-mark="${mark.id}"] textarea`)?.focus(),
  );
}

/** Preview the drag in view coordinates, allowing a few screen pixels of travel for a click. */
function moveNote(e: PointerEvent) {
  const held = press.value;
  if (!held || held.pointer !== e.pointerId) return;
  if (!held.offset && Math.hypot(e.clientX - held.screen[0], e.clientY - held.screen[1]) < 4)
    return;
  const [x, y] = toView(e);
  held.offset = [x - held.start[0], y - held.start[1]];
}
function releaseNote(e: PointerEvent) {
  const held = press.value;
  if (!held || held.pointer !== e.pointerId) return;
  if (e.type === 'pointerup') moveNote(e);
  press.value = null;
  if (e.type !== 'pointerup' || !writing.value || sent.value[held.id]) return;
  const mark = marks.value.find(m => m.id === held.id);
  if (!mark?.rect) return;
  if (!held.offset) editText(mark);
  else {
    const [dx, dy] = held.offset;
    if (dx || dy)
      session.updateMark(props.view, mark.id, {
        rect: { ...mark.rect, x: mark.rect.x + dx, y: mark.rect.y + dy },
      });
  }
}

function start(e: PointerEvent, kind: NonNullable<typeof session.inking.value>) {
  if (press.value) return;
  const id = (e.target as Element | null)?.closest?.('[data-mark]')?.getAttribute('data-mark');
  if (editing.value) {
    finishText();
    if (!id) return;
  }
  if (kind === 'eraser') {
    if (id && !sent.value[id]) session.rubOut(props.view, [id]);
    return;
  }
  const p = toView(e);
  const color = session.inkColor.value;
  if (kind === 'note' || kind === 'text') {
    const mark = marks.value.find(m => m.id === id);
    if (mark?.kind === 'note' || mark?.kind === 'text') {
      if (sent.value[mark.id]) return;
      svg.value!.setPointerCapture(e.pointerId);
      press.value = {
        id: mark.id,
        pointer: e.pointerId,
        screen: [e.clientX, e.clientY],
        start: p,
        offset: null,
      };
      return;
    }
    const w = (kind === 'note' ? 180 : 220) / zoom.value,
      h = (kind === 'note' ? 96 : 40) / zoom.value;
    // No change to the sketch yet: a note left empty goes away without a trace (finishText).
    const added = session.addMark(
      props.view,
      { kind, color, rect: { x: p[0], y: p[1], w, h }, text: '' },
      false,
    );
    editText(added, true);
    return;
  }
  draft.value =
    kind === 'pen' || kind === 'marker'
      ? { id: 'draft', n: 0, kind, color, points: [p], width: strokeWidth(kind) }
      : kind === 'rect'
        ? { id: 'draft', n: 0, kind, color, rect: { x: p[0], y: p[1], w: 0, h: 0 }, start: p }
        : { id: 'draft', n: 0, kind: 'arrow', color, from: p, to: p };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
}
function down(e: PointerEvent) {
  const kind = tool.value;
  if (!kind || (e.pointerType === 'mouse' && e.button !== 0)) return;
  e.preventDefault();
  e.stopPropagation();
  start(e, kind);
}
/** Where a stylus touches nothing (the plugin's background, the patch's empty canvas): there it draws. */
const NOTHING_THERE = props.view === 'plugin' ? '[data-testid=panel]' : '.vue-flow__pane';
const SOMETHING =
  '[data-item], .vue-flow__node, .vue-flow__edge, .vue-flow__handle, button, input, textarea, select, [contenteditable], [data-testid=ink-bar]';
/** A stylus draws a pen stroke where it touches nothing, without picking the pen first (on a knob or a module it works as usual). */
function stylus(e: PointerEvent) {
  if (
    e.pointerType !== 'pen' ||
    tool.value ||
    !session.stylusDraws.value ||
    !here.value ||
    draft.value
  )
    return;
  const target = e.target as Element | null;
  const container = svg.value?.closest('[data-testid=ui-view], [data-testid=sound-view]');
  if (
    !target ||
    !container?.contains(target) ||
    !target.closest(NOTHING_THERE) ||
    target.closest(SOMETHING)
  )
    return;
  e.preventDefault();
  e.stopImmediatePropagation();
  session.stylusNoticed();
  start(e, 'pen');
}
function move(e: PointerEvent) {
  const d = draft.value;
  if (!d) return;
  const p = toView(e);
  if (d.points) {
    const last = d.points.at(-1)!;
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) >= 1.5 / zoom.value)
      draft.value = { ...d, points: [...d.points, p] };
  } else if (d.rect && d.start)
    draft.value = {
      ...d,
      rect: {
        x: Math.min(d.start[0], p[0]),
        y: Math.min(d.start[1], p[1]),
        w: Math.abs(p[0] - d.start[0]),
        h: Math.abs(p[1] - d.start[1]),
      },
    };
  else if (d.from) draft.value = { ...d, to: p };
}
function end() {
  window.removeEventListener('pointermove', move);
  window.removeEventListener('pointerup', end);
  window.removeEventListener('pointercancel', end);
  const d = draft.value;
  draft.value = null;
  if (!d) return;
  const min = 6 / zoom.value;
  const { id: _id, n: _n, start: _start, ...mark } = d;
  if (d.points && d.points.length >= 2) session.addMark(props.view, mark);
  else if (d.rect && d.rect.w >= min && d.rect.h >= min) session.addMark(props.view, mark);
  else if (
    d.from &&
    d.to &&
    Math.hypot(d.to[0] - d.from[0], d.to[1] - d.from[1]) >= 10 / zoom.value
  )
    session.addMark(props.view, mark);
}
/** While drawing, the wheel and pinch still pan and zoom what is under the layer (the patch). */
function wheel(e: WheelEvent) {
  const el = svg.value;
  if (!tool.value || !el || !props.viewport) return;
  el.style.pointerEvents = 'none';
  const below = document.elementFromPoint(e.clientX, e.clientY);
  el.style.pointerEvents = '';
  if (!below || el.contains(below)) return;
  e.preventDefault();
  below.dispatchEvent(new WheelEvent('wheel', e));
}
/** The most a note or text holds, counted as its field counts (a character outside the BMP, such as an emoji, takes 2). */
const NOTE_MAX = 300;
function finishText() {
  const edit = editing.value;
  editing.value = null;
  if (!edit || sent.value[edit.id]) return;
  const mark = marks.value.find(m => m.id === edit.id);
  if (!mark) return;
  let text = typed.value.trim().slice(0, NOTE_MAX);
  // Never half a character: an emoji cut at the limit goes as a whole.
  if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1);
  if (!text && edit.added) session.removeMark(props.view, edit.id);
  else if (!text) session.rubOut(props.view, [edit.id]);
  else if (text !== mark.text)
    session.updateMark(props.view, edit.id, { text }, edit.added ? 'draw' : 'edit');
}
function textKey(e: KeyboardEvent) {
  if (e.isComposing) return;
  if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape' && !editing.value?.added) editing.value = null;
    else finishText();
  }
}
// The same sketch shortcuts work with or without an AI panel.
function penKey(e: KeyboardEvent) {
  if (
    !here.value ||
    composing(e) ||
    sidebarTools(e) ||
    startScreenOpen() ||
    dialogOpen() ||
    codeEditorOpen()
  )
    return;
  const target = e.target instanceof Element ? e.target : null;
  const prompt = target?.matches('[data-testid=ai-input]');
  if (!prompt && target?.closest('input, textarea, select, [role=listbox], [contenteditable]'))
    return;
  const mod = e.ctrlKey || e.metaKey;
  const code = shortcutCode(e);
  if (code === 'KeyP' && !mod && !e.altKey && !e.shiftKey && !e.repeat && !prompt) {
    session.inking.value = tool.value ? null : 'pen';
  } else if (tool.value && e.key === 'Escape') {
    session.inking.value = null;
  } else if (tool.value && !prompt && mod && !e.altKey && ['KeyZ', 'KeyY'].includes(code)) {
    if (code === 'KeyZ' && !e.shiftKey) session.undoMark(props.view);
    else session.redoMark(props.view);
  } else if (!tool.value || prompt || inspectorNavigation(e) || !heldByPen(e)) {
    return;
  }
  e.preventDefault();
  e.stopImmediatePropagation();
}

onMounted(() => {
  window.addEventListener('keydown', penKey, true);
  window.addEventListener('pointerdown', stylus, true);
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', penKey, true);
  window.removeEventListener('pointerdown', stylus, true);
  end();
});

const pts = (p?: Point[]) => (p ?? []).map(([x, y]) => `${x},${y}`).join(' ');
/** An arrow's head: a small triangle at its end. */
function head(m: Mark): string {
  const [x0, y0] = m.from!,
    [x1, y1] = m.to!;
  const a = Math.atan2(y1 - y0, x1 - x0),
    s = 14 / zoom.value;
  const p = (da: number) => `${x1 - s * Math.cos(a + da)},${y1 - s * Math.sin(a + da)}`;
  return `${x1},${y1} ${p(0.45)} ${p(-0.45)}`;
}
/** Where a mark's number sits. */
function badge(m: Mark): Point {
  if (m.rect) return [m.rect.x, m.rect.y];
  if (m.from) return m.from;
  return m.points?.[0] ?? [0, 0];
}
/** A note's letters: 15 px when it is made (180 wide then, a text 220), then in step with its box as the view zooms. */
function letters(kind: Mark['kind'], w: number): string {
  return `${(15 * w) / (kind === 'note' ? 180 : 220)}px`;
}
defineExpose({ finishText });
</script>

<template>
  <svg
    ref="svg"
    class="ink"
    :class="{ active: !!tool, eraser: tool === 'eraser', writing }"
    :data-ink="view"
    :viewBox="width && height ? `0 0 ${width} ${height}` : undefined"
    :width="width"
    :height="height"
    @pointerdown="down"
    @pointermove="moveNote"
    @pointerup="releaseNote"
    @pointercancel="releaseNote"
    @lostpointercapture="releaseNote"
    @wheel="wheel"
  >
    <g
      ref="layer"
      :transform="
        viewport ? `translate(${viewport.x} ${viewport.y}) scale(${viewport.zoom})` : undefined
      "
    >
      <g
        v-for="m in [...marks, ...(draft ? [draft] : [])]"
        :key="m.id"
        :data-mark="m.id === 'draft' ? undefined : m.id"
        :data-kind="m.kind"
        :transform="
          press?.id === m.id && press.offset ? `translate(${press.offset.join(' ')})` : undefined
        "
        class="mark"
        :class="{ sent: !!sent[m.id], draft: m.id === 'draft' }"
        :style="{ color: m.color, '--pen': m.color }"
      >
        <polyline
          v-if="m.points"
          :points="pts(m.points)"
          fill="none"
          stroke="currentColor"
          :stroke-width="m.width"
          :stroke-opacity="m.kind === 'marker' ? 0.45 : 1"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
        <rect
          v-else-if="m.kind === 'rect' && m.rect"
          :x="m.rect.x"
          :y="m.rect.y"
          :width="m.rect.w"
          :height="m.rect.h"
          rx="4"
          fill="none"
          stroke="currentColor"
          :stroke-width="3 / zoom"
        />
        <g v-else-if="m.kind === 'arrow' && m.from && m.to">
          <line
            :x1="m.from[0]"
            :y1="m.from[1]"
            :x2="m.to[0]"
            :y2="m.to[1]"
            stroke="currentColor"
            :stroke-width="3 / zoom"
            stroke-linecap="round"
          />
          <polygon :points="head(m)" fill="currentColor" />
        </g>
        <foreignObject
          v-else-if="m.rect"
          :x="m.rect.x"
          :y="m.rect.y"
          :width="m.rect.w"
          :height="m.rect.h"
        >
          <div
            xmlns="http://www.w3.org/1999/xhtml"
            class="note"
            :class="{ editing: editing?.id === m.id }"
            :style="{ fontSize: letters(m.kind, m.rect.w) }"
          >
            <template v-if="editing?.id === m.id && !sent[m.id]">
              <textarea
                v-model="typed"
                :maxlength="NOTE_MAX"
                spellcheck="false"
                placeholder="type…"
                data-testid="ink-note-input"
                @keydown="textKey"
                @blur="finishText"
                @pointerdown.stop
              />
              <span v-if="typed.length >= NOTE_MAX" class="limit" data-testid="ink-note-limit"
                >Up to {{ NOTE_MAX }} characters</span
              >
            </template>
            <span v-else>{{ m.text }}</span>
          </div>
        </foreignObject>
        <g
          v-if="m.id !== 'draft'"
          class="badge"
          :transform="`translate(${badge(m)[0]} ${badge(m)[1]}) scale(${1 / zoom})`"
        >
          <circle r="10" fill="currentColor" stroke="#000" stroke-width="1" />
          <text text-anchor="middle" dy="4.5" font-size="13" font-weight="700" fill="#000">
            {{ m.n }}
          </text>
        </g>
      </g>
    </g>
  </svg>
</template>

<style scoped>
.ink {
  position: absolute;
  left: 0;
  top: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
  pointer-events: none;
  z-index: 30;
}
.ink.active {
  pointer-events: all;
  cursor: crosshair;
}
.ink.eraser {
  cursor: cell;
}
.ink.eraser .mark {
  pointer-events: visiblePainted;
}
.ink.writing {
  touch-action: none;
}
.ink.writing .mark:is([data-kind='note'], [data-kind='text']) {
  pointer-events: visiblePainted;
}
.ink .mark {
  pointer-events: none;
}
.ink.active .mark .note {
  pointer-events: auto;
}
.mark.sent {
  opacity: 0.45;
}
.note {
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  padding: 6px 8px;
  font-family: Kalam, 'Comic Sans MS', system-ui, sans-serif;
  line-height: 1.25;
  overflow: hidden;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
[data-kind='note'] .note {
  background: color-mix(in srgb, var(--pen) 28%, var(--note-body));
  color: var(--note-text);
  border: 2px solid var(--pen);
  border-radius: var(--radius-control);
  box-shadow: var(--shadow-menu);
}
[data-kind='text'] .note {
  -webkit-text-stroke: 0.16em var(--note-halo);
  paint-order: stroke fill;
  font-weight: 700;
}
.note textarea {
  width: 100%;
  height: 100%;
  border: 0;
  outline: none;
  resize: none;
  background: transparent;
  color: inherit;
  font: inherit;
  padding: 0;
}
/* While typing, the limit shows under what is typed. */
.note.editing {
  display: flex;
  flex-direction: column;
}
.note.editing textarea {
  flex: 1;
  min-height: 0;
}
.note .limit {
  flex: none;
  font-family: var(--font-ui);
  font-size: 0.75em;
  font-weight: 400;
}
.badge text {
  font-family: var(--font-ui);
}
</style>
