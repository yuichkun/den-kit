<script setup lang="ts">
// The Sound view shows the patch on a Vue Flow canvas. The document is the source of truth: Vue Flow only
// renders it; every user gesture becomes a session.commit() intent.
import { useTouches } from './touches.ts';
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import {
  ConnectionMode,
  SelectionMode,
  VueFlow,
  useVueFlow,
  useHandle,
  getNodesInside,
  getRectOfNodes,
  getTransformForBounds,
  type Connection,
  type FitViewParams,
  type NodeDragEvent,
  type NodeChange,
  type EdgeChange,
} from '@vue-flow/core';
import { Background } from '@vue-flow/background';
import '@vue-flow/core/dist/style.css';
import '@vue-flow/core/dist/theme-default.css';
import { cycleCheck } from '../work/scope.ts';
import type { Transaction } from '../work/history.ts';
import type { Intent } from '../work/ops.ts';
import { assetsOf } from '../work/ui.ts';
import { typeOfPath } from '../work/files.ts';
import { isPluginOnly, type PatchNode, type PatchEdge } from '../work/schema.ts';
import { scopeHere } from '../work/parts.ts';
import { copiesOf } from '../work/stacks.ts';
import { useKeys, useSession } from './context.ts';
import KitNode from './KitNode.vue';
import KitEdge from './KitEdge.vue';
import Palette from './Palette.vue';
import GridPalette from './GridPalette.vue';
import { signalKind, typeGroup } from './grid-style.ts';
import { theme } from './theme.ts';
import { copySelection, duplicate, paste, typing } from './clipboard.ts';
import { ADD_STEP, clearOffset, clearSpot } from './placement.ts';
import { assetDragging, draggedPaths, hasAssetDrag, takeAssetDrop } from './asset-drag.ts';
import { samplerNode } from './sampler.ts';
import {
  claimEnter,
  codeEditorOpen,
  composing,
  inspectorNavigation,
  startScreenOpen,
} from './keys.ts';
import InkLayer from './InkLayer.vue';
import InkToolbar from './InkToolbar.vue';
import { steadyList } from './steady.ts';

const emit = defineEmits<{
  (e: 'edit-code', id: string): void;
  /** A click on a module, not a drag of it or of a knob on it. */
  (e: 'module-click'): void;
}>();
const session = useSession();
const keyName = useKeys();
/** What the AIs of a request with members just changed (outlined in their colour). */
const touches = useTouches(session);
const flow = useVueFlow('den-kit');
const palette = ref<(Point & { rise: boolean }) | null>(null);
const wrapper = ref<HTMLElement | null>(null);
const selectedEdges = computed({
  get: () => session.edgeSelection.value,
  set: ids => session.selectEdges(ids),
});
/** The patch's snap grid (docs/design-system.md): a module dragged or added lands on it. */
const GRID = 12;
const MAX_ZOOM = 2;
type Point = { x: number; y: number };
const onGrid = (p: Point): Point => ({
  x: Math.round(p.x / GRID) * GRID,
  y: Math.round(p.y / GRID) * GRID,
});
/** The point of the grid nearest to a point on the screen. */
const gridAt = (screen: Point) => onGrid(flow.screenToFlowCoordinate(screen));
/** Positions while dragging, on the grid (committed as one move on drag stop). */
const dragging = ref<Record<string, Point>>({});

// Inside a part the view shows its nodes; problems found in the use we came through are shown on them.
const here = (node: PatchNode) => !isPluginOnly(node) && node.inside === session.scope.value;
const issuesByNode = computed(() => {
  const map = new Map<string, typeof session.issues.value>();
  const path = session.partPath.value;
  for (const issue of session.issues.value) {
    if (!issue.node || issue.severity === 'info') continue;
    const id = !path.length
      ? issue.node
      : issue.path && path.every((p, i) => issue.path![i] === p)
        ? issue.path[path.length]
        : undefined;
    if (id) (map.get(id) ?? map.set(id, []).get(id)!).push(issue);
  }
  return map;
});

// A module or cable whose content did not change keeps its object, so a change draws only what it changed.
const steadyNodes = steadyList();
const steadyEdges = steadyList();
const nodes = computed(() => {
  const doc = session.doc.value;
  const path = session.partPath.value;
  const v = session.validation.value;
  const scopeOf = (id: string) => scopeHere(doc, session.catalog, path, id, v);
  const connected = new Map<string, string[]>();
  for (const e of Object.values(doc.edges))
    (connected.get(e.to.node) ?? connected.set(e.to.node, []).get(e.to.node)!).push(e.to.port);
  const published = new Map<string, string[]>();
  for (const n of Object.values(doc.nodes)) {
    const target =
      n.binding ??
      (!n.patchOnly && session.catalog.find(n.type)?.kind === 'widget'
        ? { node: n.id, port: 'value' }
        : null);
    if (target)
      (published.get(target.node) ?? published.set(target.node, []).get(target.node)!).push(
        target.port,
      );
  }
  const list = Object.values(doc.nodes)
    .filter(here)
    .map(node => ({
      id: node.id,
      type: 'kit',
      position: { ...(dragging.value[node.id] ?? node.pos) },
      selected: session.selection.value.includes(node.id),
      data: {
        node,
        issues: issuesByNode.value.get(node.id) ?? [],
        connected: connected.get(node.id) ?? [],
        published: published.get(node.id),
        scope: scopeOf(node.id),
        touch: touches.value.get(node.id),
      },
    }));
  return steadyNodes(list);
});
/**
 * The modules Vue Flow is given: a new list only when modules come, go or change order, since a new
 * list makes Vue Flow draw every cable again; a module that changed goes to Vue Flow on its own.
 */
const flowNodes = shallowRef<typeof nodes.value>([]);
watch(
  nodes,
  list => {
    const shown = flowNodes.value;
    if (list.length !== shown.length || list.some((n, i) => n.id !== shown[i]!.id)) {
      flowNodes.value = list;
      return;
    }
    list.forEach((n, i) => {
      if (n === shown[i]) return;
      shown[i] = n;
      flow.updateNode(n.id, n);
    });
  },
  { immediate: true },
);

const edges = computed(() => {
  const doc = session.doc.value;
  // A cable takes the color the theme gives cables from its source's type, and a line
  // pattern for what it carries.
  const look = (node: string, port: string) => {
    const n = doc.nodes[node];
    const def = n ? session.catalog.find(n.type) : undefined;
    const p = n ? session.catalog.output(n, port) : undefined;
    return {
      color: `var(--cat-${typeGroup(def)}-cable)`,
      kind: p ? signalKind(def, p, 'out') : 'audio',
    };
  };
  // A cable from copies is thick (one signal per copy); into a single input it is summed there.
  const copies = (id: string) => copiesOf(session.catalog, doc.nodes[id]);
  const list = Object.values(doc.edges)
    .filter(e => doc.nodes[e.from.node] && here(doc.nodes[e.from.node]!))
    .map(e => ({
      id: e.id,
      type: 'kit',
      source: e.from.node,
      sourceHandle: e.from.port,
      target: e.to.node,
      targetHandle: e.to.port,
      selected: selectedEdges.value.includes(e.id),
      hidden: e.id === lifted.value?.id,
      data: {
        ...look(e.from.node, e.from.port),
        copies: copies(e.from.node),
        sums:
          copies(e.from.node) > 1 &&
          copies(e.to.node) === 1 &&
          doc.nodes[e.to.node]?.type !== 'kit.splay',
      },
    }));
  return steadyEdges(list);
});

function commit(intents: Intent[], label?: string) {
  const r = session.commit(intents, { label });
  if (!r.ok) session.toast('warn', r.error.message);
  return r;
}

function onConnect(c: Connection) {
  if (!c.sourceHandle || !c.targetHandle) return;
  commit([
    {
      op: 'connect',
      from: { node: c.source, port: c.sourceHandle },
      to: { node: c.target, port: c.targetHandle },
      replace: true,
    },
  ]);
}
const cycles = computed(() => cycleCheck(session.doc.value));
function isValidConnection(c: Connection) {
  // Vue Flow asks about every cable each time the cables change: one in the work is valid.
  if ('id' in c && typeof c.id === 'string' && session.doc.value.edges[c.id]) return true;
  if (c.source === c.target || !c.sourceHandle || !c.targetHandle) return false;
  return !cycles.value.createsCycle(
    { node: c.source, port: c.sourceHandle },
    { node: c.target, port: c.targetHandle },
  );
}
/** Vue Flow draws the modules and cables inside the pane. */
function onEmptyPatch(target: EventTarget | null) {
  return (
    target instanceof Element &&
    !!target.closest('.vue-flow__pane') &&
    !target.closest('.vue-flow__node, .vue-flow__edge')
  );
}
// ---- moving a cable's end at an input -----------------------------------------------
// A drag from an input that has a cable lifts that end of the cable instead of starting a
// new one. Dropped on another input, the cable moves there; dropped on the empty patch, it
// is unplugged; dropped anywhere else, it stays where it was. Each is one undo step. An
// input without a cable starts a new cable, as an output does.
/** The cable whose input end is in the hand: Vue Flow draws a line from its output to the pointer in its place. */
const lifted = shallowRef<PatchEdge | null>(null);
/** The lifted cable landed on an input during this drag. */
let landed = false;
const liftedEnd = useHandle({
  nodeId: () => lifted.value?.from.node ?? '',
  handleId: () => lifted.value?.from.port ?? null,
  type: 'source',
  edgeUpdaterType: 'source',
  // Only an input takes the end. (Vue Flow reads this option as a getter of the check.)
  isValidConnection: () => (c: Connection) => {
    const to = session.doc.value.nodes[c.target];
    if (!to || !c.targetHandle || !session.catalog.input(to, c.targetHandle)) return false;
    return isValidConnection(c);
  },
  onEdgeUpdate: (_event, c) => {
    const edge = lifted.value;
    landed = true;
    if (!edge || !c.targetHandle) return;
    if (c.target === edge.to.node && c.targetHandle === edge.to.port) return;
    commit(
      [
        { op: 'disconnect', id: edge.id },
        {
          op: 'connect',
          from: { ...edge.from },
          to: { node: c.target, port: c.targetHandle },
          replace: true,
        },
      ],
      'Move a cable',
    );
  },
  onEdgeUpdateEnd: event => {
    const edge = lifted.value;
    lifted.value = null;
    if (!edge || landed || !session.doc.value.edges[edge.id]) return;
    // Auto-pan can move a rejected port out from under a stationary pointer before release.
    if (flow.connectionStatus.value === 'invalid') return;
    const at = 'changedTouches' in event ? event.changedTouches[0] : event;
    const under = at ? document.elementFromPoint(at.clientX, at.clientY) : null;
    if (onEmptyPatch(under)) commit([{ op: 'disconnect', id: edge.id }], 'Unplug');
  },
});
function onLift(event: MouseEvent) {
  if (event.button !== 0) return;
  const el = (event.target as HTMLElement).closest<HTMLElement>('.vue-flow__handle.target');
  const node = el?.dataset.nodeid;
  const port = el?.dataset.handleid;
  if (!node || !port) return;
  const edge = Object.values(session.doc.value.edges).find(
    e => e.to.node === node && e.to.port === port,
  );
  if (!edge) return;
  // Vue Flow's own handler on the input would start a new cable from it.
  event.stopPropagation();
  landed = false;
  lifted.value = edge;
  liftedEnd.handlePointerDown(event);
}
function onDragStop(event: NodeDragEvent) {
  const intents: Intent[] = event.nodes
    .filter(n => session.doc.value.nodes[n.id])
    .map(n => ({ op: 'move', node: n.id, pos: onGrid(n.position) }));
  if (intents.length) commit(intents, 'Move');
  dragging.value = {};
  onModuleRelease();
}
/** Where on the screen the pointer went down; null once it has travelled farther than a click may. */
let pressed: Point | null = null;
function onPress(event: PointerEvent) {
  pressed = { x: event.clientX, y: event.clientY };
  startBox(event);
}
function onTravel(event: PointerEvent) {
  if (pressed && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) >= 4)
    pressed = null;
}
/** Vue Flow reports a click that shakes as a drag, and the turn of a knob as a click: the travel tells them apart. */
function onModuleRelease() {
  if (pressed) emit('module-click');
}
const multiSelectionKeys = ['Shift', 'Meta', 'Control'];
let boxBase: { nodes: Set<string>; edges: Set<string>; pointerId: number } | null = null;
/** Capture the selection before Vue Flow clears it on a press on the pane. */
function startBox(event: PointerEvent) {
  if (
    event.button !== 0 ||
    !(event.target instanceof Element) ||
    !event.target.matches('.vue-flow__pane')
  )
    return;
  const additive = multiSelectionKeys.some(key => event.getModifierState(key));
  boxBase = {
    nodes: new Set(additive ? session.selection.value : []),
    edges: new Set(additive ? selectedEdges.value : []),
    pointerId: event.pointerId,
  };
}
function endBox(event: PointerEvent) {
  if (event.pointerId !== boxBase?.pointerId || event.button !== 0) return;
  const rect = flow.userSelectionRect.value;
  if (rect && flow.userSelectionActive.value) {
    // Vue Flow can skip its change events when successive boxes contain the same items.
    const inside = getNodesInside(flow.getNodes.value, rect, flow.viewport.value, true, true);
    const cables = flow.getConnectedEdges(inside).filter(edge => edge.selectable !== false);
    session.select([...new Set([...session.selection.value, ...inside.map(node => node.id)])]);
    selectedEdges.value = [...new Set([...selectedEdges.value, ...cables.map(edge => edge.id)])];
  }
  boxBase = null;
}
function releaseBox(event: PointerEvent) {
  if (event.pointerId === boxBase?.pointerId) boxBase = null;
}
function onNodesChange(changes: NodeChange[]) {
  // A dragged module snaps to the grid here: Vue Flow's own snapping would also move each module it
  // draws for the first time onto the grid, away from where the document puts it.
  const next = { ...dragging.value };
  let moved = false;
  for (const c of changes)
    if (c.type === 'position' && c.position) {
      const at = onGrid(c.position);
      if (next[c.id]?.x === at.x && next[c.id]?.y === at.y) continue;
      next[c.id] = at;
      moved = true;
    }
  if (moved) dragging.value = next;
  const selects = changes.filter(c => c.type === 'select');
  if (!selects.length) return;
  const set = new Set(session.selection.value);
  for (const c of selects)
    if (c.type === 'select') {
      if (c.selected) set.add(c.id);
      // Vue Flow also writes the deselection into its own node before reporting it.
      else if (boxBase?.nodes.has(c.id)) {
        const node = flow.findNode(c.id);
        if (node) node.selected = true;
      } else set.delete(c.id);
    }
  session.select(
    [...set].filter(id => session.doc.value.nodes[id] && here(session.doc.value.nodes[id]!)),
  );
}
function onEdgesChange(changes: EdgeChange[]) {
  const set = new Set(selectedEdges.value);
  for (const c of changes)
    if (c.type === 'select') {
      if (c.selected) set.add(c.id);
      else if (!boxBase?.edges.has(c.id)) set.delete(c.id);
    }
  selectedEdges.value = [...set].filter(id => session.doc.value.edges[id]);
}
/** Deletes the selected cables and modules the view shows: one selected before it went out of view, such as a cable now inside a part, stays. */
function deleteSelection() {
  const shown = (id: string) => !!session.doc.value.nodes[id] && here(session.doc.value.nodes[id]!);
  const intents: Intent[] = [
    ...selectedEdges.value
      .filter(id => session.doc.value.edges[id] && shown(session.doc.value.edges[id]!.from.node))
      .map(id => ({ op: 'disconnect' as const, id })),
    ...session.selection.value.filter(shown).map(id => ({ op: 'removeNode' as const, id })),
  ];
  // Disconnects of edges that removeNode also removes would fail; drop them.
  const removing = new Set(session.selection.value);
  const filtered = intents.filter(
    i =>
      i.op !== 'disconnect' ||
      (!removing.has(session.doc.value.edges[i.id]!.from.node) &&
        !removing.has(session.doc.value.edges[i.id]!.to.node)),
  );
  if (filtered.length) commit(filtered, 'Delete');
  selectedEdges.value = [];
  session.select([]);
}
/** What was just added becomes the whole selection: a cable selected before is let go, so Delete takes only it. */
function selectAdded(ids: string[]) {
  selectedEdges.value = [];
  session.select(ids);
}
// Shortcuts work after leaving the prompt without a click. Fields, inspector navigation
// and open code editors keep their keys. Letters go by physical key (e.code).
const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};
let nudgeGesture = '';
let nudgeAt = 0;
let nudgeIds = '';
function nudge(dx: number, dy: number) {
  const doc = session.doc.value;
  const ids = session.selection.value.filter(id => doc.nodes[id] && here(doc.nodes[id]!));
  if (!ids.length) return;
  // Repeated arrow presses on the same selection are one undo step.
  const picked = [...ids].sort().join(' ');
  if (!nudgeGesture || picked !== nudgeIds || performance.now() - nudgeAt > 1500)
    nudgeGesture = `nudge-${Date.now()}`;
  nudgeIds = picked;
  nudgeAt = performance.now();
  const r = session.commit(
    ids.map(id => ({
      op: 'move' as const,
      node: id,
      pos: { x: doc.nodes[id]!.pos.x + dx, y: doc.nodes[id]!.pos.y + dy },
    })),
    { label: 'Nudge', gesture: nudgeGesture },
  );
  if (!r.ok) session.toast('warn', r.error.message);
}
function onKey(e: KeyboardEvent) {
  if (
    e.defaultPrevented ||
    typing(e) ||
    inspectorNavigation(e) ||
    palette.value ||
    codeEditorOpen()
  )
    return;
  const mod = e.metaKey || e.ctrlKey;
  if ((e.key === 'Delete' || e.key === 'Backspace') && !mod) {
    deleteSelection();
    e.preventDefault();
  } else if (mod && !e.shiftKey && e.code === 'KeyA') {
    e.preventDefault();
    session.select(
      Object.values(session.doc.value.nodes)
        .filter(here)
        .map(n => n.id),
    );
    selectedEdges.value = [];
  } else if (mod && !e.shiftKey && e.code === 'KeyG') {
    e.preventDefault();
    makePart();
  } else if (mod && e.shiftKey && e.code === 'KeyG') {
    e.preventDefault();
    unpack();
  } else if (mod && e.code === 'KeyC') copySelection(session);
  else if (mod && e.code === 'KeyV') {
    e.preventDefault();
    void paste(session);
  } else if (mod && e.code === 'KeyD') {
    e.preventDefault();
    void duplicate(session);
  } else if (ARROWS[e.key] && !mod && !e.altKey) {
    e.preventDefault();
    const [x, y] = ARROWS[e.key]!;
    const step = e.shiftKey ? GRID * 4 : GRID;
    nudge(x * step, y * step);
  } else if (e.shiftKey && !mod && e.code === 'Digit1') {
    e.preventDefault();
    fit();
  } else if (e.shiftKey && !mod && e.code === 'Digit0') {
    e.preventDefault();
    void flow.zoomTo(1, { duration: 150 });
  } else if (
    mod &&
    (e.key === '=' || e.key === '+' || e.code === 'Equal' || e.code === 'NumpadAdd')
  ) {
    e.preventDefault();
    void flow.zoomIn({ duration: 150 });
  } else if (mod && (e.key === '-' || e.code === 'Minus' || e.code === 'NumpadSubtract')) {
    e.preventDefault();
    void flow.zoomOut({ duration: 150 });
  } else if (e.key === 'Escape') {
    // Esc clears the selection; with nothing selected it goes out of the part.
    if (
      !session.selection.value.length &&
      !selectedEdges.value.length &&
      session.partPath.value.length
    )
      session.leavePart();
    else {
      session.select([]);
      selectedEdges.value = [];
    }
  } else if (e.key === 'Tab' || (e.key === ' ' && e.shiftKey)) {
    openPalette();
    e.preventDefault();
  }
}
function fit() {
  fitWhenDrawn({ padding: 0.08, maxZoom: 1, duration: 200 });
}

// ---- parts ------------------------------------------------------------------------
/** ⌘G: the selected modules become a part (one use takes their place). */
function makePart() {
  const ids = session.selection.value.filter(
    id => session.doc.value.nodes[id] && here(session.doc.value.nodes[id]!),
  );
  if (!ids.length) {
    session.toast(
      'info',
      `Select modules first (drag over them), then ${keyName('mod+G')} makes them a part.`,
    );
    return;
  }
  const r = commit([{ op: 'makePart', ids }], 'Make a part');
  if (r.ok) {
    session.select(r.created);
    session.toast(
      'info',
      `Made a part: Enter (or double-click) goes inside, ${keyName('mod+shift+G')} puts the modules back.`,
    );
  }
}
/** ⇧⌘G: the selected parts become ordinary modules again. */
function unpack() {
  const uses = session.selection.value.filter(
    id => session.doc.value.nodes[id]?.type === 'kit.part',
  );
  if (!uses.length) return;
  // One undo step for all of them.
  const r = commit(
    uses.map(id => ({ op: 'unpackPart' as const, node: id })),
    uses.length > 1 ? 'Unpack parts' : 'Unpack a part',
  );
  if (r.ok) session.select(r.created);
}
const editingComment = ref<string | null>(null);
watch([session.loadEpoch, session.scope], () => (editingComment.value = null));
function openNode(id: string) {
  const node = session.doc.value.nodes[id];
  if (!node || !here(node) || inking.value) return false;
  if (node.type === 'kit.comment') editingComment.value = id;
  else if (node.type !== 'kit.part') return false;
  else if (!session.enterPart(id))
    session.toast('warn', 'That part cannot be opened (its definition is missing).');
  return true;
}
/** Enter opens a selected part or comment before the AI panel takes Enter for its prompt. */
function onEnter(e: KeyboardEvent): boolean {
  if (
    e.key !== 'Enter' ||
    e.metaKey ||
    e.ctrlKey ||
    e.altKey ||
    e.shiftKey ||
    composing(e) ||
    e.defaultPrevented ||
    typing(e) ||
    (e.target instanceof Element &&
      e.target.closest('button, summary, [role=button], [role=switch]')) ||
    palette.value ||
    startScreenOpen() ||
    codeEditorOpen() ||
    session.selection.value.length !== 1
  )
    return false;
  if (!openNode(session.selection.value[0]!)) return false;
  e.preventDefault();
  return true;
}
const releaseEnter = claimEnter(onEnter);
function partName(id: string) {
  const part = session.doc.value.nodes[id]?.part;
  return (part && session.doc.value.parts[part]?.name) || id;
}
/** Breadcrumbs: Sound › Tone › Inner. */
const crumbs = computed(() =>
  session.partPath.value.map((id, i) => ({ id, depth: i + 1, name: partName(id) })),
);
const soloName = computed(() => session.solo.value?.map(partName).join(' › '));
const soloHere = computed(
  () =>
    !!session.solo.value &&
    JSON.stringify(session.solo.value) === JSON.stringify(session.partPath.value),
);
function toggleSolo() {
  session.setSolo(soloHere.value ? null : [...session.partPath.value]);
}
watch(
  () => session.partPath.value.join('/'),
  () => fitWhenDrawn({ padding: 0.12, maxZoom: 1 }),
);
function openPalette(event?: MouseEvent) {
  const box = wrapper.value?.getBoundingClientRect();
  const x = event && box ? event.clientX - box.left : (box?.width ?? 600) / 2 - 160,
    y = event && box ? event.clientY - box.top : 80;
  palette.value = { x, y, rise: !event };
}
/** Add a module (or a use of a part: `part:<id>`) where the view is: in the main patch or inside the part shown; beside any module already on that spot. */
function addAt(type: string, x: number, y: number) {
  const inside = session.scope.value;
  const pos = clearSpot(session.doc.value, inside, onGrid({ x, y }));
  if (type.startsWith('mine:')) {
    // From My parts: its definition comes into this patch (or another use of it, when it is already here).
    const r = session.placeMyPart(type.slice(5), { pos, inside });
    if (r.ok) selectAdded(r.created);
    else session.toast('warn', r.message);
    return;
  }
  const node = type.startsWith('part:')
    ? { type: 'kit.part', part: type.slice(5), pos, inside }
    : type === 'kit.int'
      ? { type: 'kit.value', pos, inside, config: { integer: true } }
      : { type, pos, inside, ...(type.startsWith('ui.') && { patchOnly: true as const }) };
  const r = commit([{ op: 'addNode', node }], `Add ${type}`);
  if (r.ok) selectAdded(r.created);
}
function addAtCenter(type: string) {
  const box = wrapper.value?.getBoundingClientRect();
  const p = gridAt({
    x: (box?.left ?? 0) + (box?.width ?? 800) / 2 - 60,
    y: (box?.top ?? 0) + (box?.height ?? 600) / 2,
  });
  addAt(type, p.x, p.y);
}
const soundTarget = ref<string>();
watch(assetDragging, () => (soundTarget.value = undefined));

function samplerAt(target: EventTarget | null) {
  if (!(target instanceof Element)) return;
  const id = target.closest<HTMLElement>('.vue-flow__node')?.dataset.id;
  const node = id && session.doc.value.nodes[id];
  if (node && here(node) && node.type === 'den.samplePlayer') return node;
}

function dragOver(e: DragEvent) {
  if (!hasAssetDrag(e)) return;
  e.dataTransfer!.dropEffect = 'copy';
  const paths = draggedPaths(session);
  soundTarget.value =
    paths.length === 1 && typeOfPath(paths[0]!).as === 'audio'
      ? samplerAt(e.target)?.id
      : undefined;
}

function dropAssets(e: DragEvent, at: Point) {
  const paths = takeAssetDrop(e, session);
  if (!paths.length) return;
  const doc = session.doc.value;
  const assets = assetsOf(doc.files);
  const sounds = paths.filter(path => assets[path] && typeOfPath(path).as === 'audio');
  const target = samplerAt(e.target);
  if (target) {
    if (paths.length !== 1 || !sounds.length) {
      session.toast('warn', 'Drop one sound on a Sampler to replace its sound.');
      return;
    }
    if (target.config.sound !== sounds[0]) {
      commit(
        [{ op: 'setConfig', node: target.id, key: 'sound', value: sounds[0]! }],
        'Replace sound',
      );
    }
    return;
  }
  if (!sounds.length || !onEmptyPatch(e.target)) {
    session.toast('warn', 'Drop sounds on an empty spot in the patch to add Samplers.');
    return;
  }
  const inside = session.scope.value;
  const added = sounds.map((path, i) => samplerNode(assets[path]!, at, i, inside));
  const offset = clearOffset(
    doc,
    inside,
    added.map(n => n.pos),
    ADD_STEP,
  );
  const r = commit(
    added.map(node => ({
      op: 'addNode',
      node: { ...node, pos: { x: node.pos.x + offset.x, y: node.pos.y + offset.y } },
    })),
    added.length === 1 ? 'Add Sampler' : 'Add Samplers',
  );
  if (r.ok) selectAdded(r.created);
}

function onDrop(e: DragEvent) {
  const p = gridAt({ x: e.clientX, y: e.clientY });
  const at = onGrid({ x: p.x - 40, y: p.y - 20 });
  if (hasAssetDrag(e)) {
    dropAssets(e, at);
    return;
  }
  // The dropped files, taken while the drop lasts (the list empties after it).
  const files = Array.from(e.dataTransfer?.files ?? []);
  if (files.length) {
    e.preventDefault();
    void addSounds(files, at);
    return;
  }
  const type = e.dataTransfer?.getData('application/x-den-kit');
  if (!type) return;
  e.preventDefault();
  addAt(type, p.x - 40, p.y - 20);
}
/** Sound files dropped on the patch: each becomes an asset and a Sampler that plays it. */
async function addSounds(files: File[], at: Point) {
  const created = await session.addSamplers(files, at, session.scope.value);
  if (created.length) selectAdded(created);
}
function pick(type: string) {
  const at = palette.value;
  const box = wrapper.value?.getBoundingClientRect();
  if (!at || !box) return;
  const p = gridAt({ x: box.left + at.x, y: box.top + at.y });
  palette.value = null;
  addAt(type, p.x, p.y);
}
// ---- fitting the patch in view ------------------------------------------------------
/** Vue Flow can move the view, and knows the size of every module shown and where its ports are. */
const measured = computed(
  () =>
    flow.viewportHelper.value.viewportInitialized &&
    nodes.value.every(n => {
      const node = flow.findNode(n.id);
      return !!node?.dimensions.width && !!node.dimensions.height && !!node.handleBounds;
    }),
);
/** The pan and zoom the person comes back to from another view; null: the patch is fitted in view. */
const kept = session.patchView();
/**
 * How far the view zooms out: to 20%, or as far as it takes to see every module shown, with the
 * widest padding a fit uses, so that a fit always shows them all. Until the modules are drawn, as
 * far as the person had zoomed out.
 */
const minZoom = computed(() => {
  const { width, height } = flow.dimensions.value;
  const drawn = flow.getNodes.value.filter(n => n.dimensions.width && n.dimensions.height);
  if (!width || !height || !drawn.length) return Math.min(0.2, kept?.zoom ?? 1);
  const all = getTransformForBounds(getRectOfNodes(drawn), width, height, 0, 1, 0.12);
  return Math.min(0.2, all.zoom);
});
/** The fit waiting for the modules to be drawn; a later one replaces it. */
const waitingFit = shallowRef<FitViewParams | null>(null);
/** When the last fit has moved the view all the way. */
let fitted = 0;
let unmounted = false;
/**
 * Fits the modules in view once they are drawn with their final sizes: measured, with den-kit's
 * fonts loaded and the sizes the fonts change measured again. Where the patch sits then never
 * depends on how fast the machine or the network is.
 */
function fitWhenDrawn(params: FitViewParams) {
  waitingFit.value = params;
}
watch(
  [waitingFit, measured],
  async ([params, ready]) => {
    if (!params || !ready) return;
    await document.fonts.ready;
    // A size the fonts change reaches Vue Flow from its ResizeObserver, after the next layout.
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    if (unmounted || waitingFit.value !== params) return;
    waitingFit.value = null;
    fitted = performance.now() + (params.duration ?? 0);
    void flow.fitView(params);
  },
  { flush: 'post' },
);
watch(
  () => session.loadEpoch.value,
  () => fitWhenDrawn({ padding: 0.08, maxZoom: 1 }),
  { immediate: !kept },
);
// An LLM request lands step by step: refit at most every 1.5 s.
let lastFit = 0;
const offLlmFit = session.onTransaction(tx => {
  if (
    tx.author.kind !== 'ai-llm' ||
    !tx.ops.some(op => op.op === 'addNode') ||
    performance.now() - lastFit < 1500
  )
    return;
  lastFit = performance.now();
  fitWhenDrawn({ padding: 0.08, maxZoom: 1, duration: 250 });
});
/** What the person sees of the patch: the zoom and the modules in sight. */
const viewDetails = () => {
  const vp = flow.getViewport();
  const { width, height } = flow.dimensions.value;
  const x0 = -vp.x / vp.zoom,
    y0 = -vp.y / vp.zoom,
    x1 = x0 + width / vp.zoom,
    y1 = y0 + height / vp.zoom;
  const inView = Object.values(session.doc.value.nodes)
    .filter(
      n => here(n) && n.pos.x < x1 && n.pos.x + 160 > x0 && n.pos.y < y1 && n.pos.y + 100 > y0,
    )
    .map(n => n.id);
  return { zoom: Math.round(vp.zoom * 100) / 100, inView };
};
/** Where the modules are drawn (their boxes in the patch's positions), for reading the person's sketch. */
const patchBoxes = () =>
  Object.fromEntries(
    flow.getNodes.value.map(n => [
      n.id,
      {
        x: n.computedPosition.x,
        y: n.computedPosition.y,
        w: n.dimensions.width || 160,
        h: n.dimensions.height || 100,
      },
    ]),
  );
/** Out of sight: the modules where they are now, at the sizes the patch last drew them (added since, or once the work is replaced: the usual size). */
function keptBoxes() {
  const sizes = patchBoxes();
  const epoch = session.loadEpoch.value;
  return () =>
    Object.fromEntries(
      Object.values(session.doc.value.nodes)
        .filter(n => !isPluginOnly(n))
        .map(n => {
          const size = session.loadEpoch.value === epoch ? sizes[n.id] : undefined;
          return [n.id, { x: n.pos.x, y: n.pos.y, w: size?.w ?? 160, h: size?.h ?? 100 }];
        }),
    );
}
/**
 * Out of sight: the pan and zoom the person left the patch at. Null, to fit the patch in view, when
 * a fit was not done yet, and once it is another work or part or an AI added modules to it.
 */
function keptView(): typeof session.patchView {
  if (waitingFit.value || performance.now() < fitted) return () => null;
  const viewport = { ...flow.viewport.value };
  const { revision } = session.doc.value;
  const shown = () => [session.loadEpoch.value, ...session.partPath.value].join('/');
  const left = shown();
  const addedByAI = (tx: Transaction) =>
    tx.author.kind === 'ai-llm' &&
    tx.ops.some((op, i) => {
      const node = op.op === 'addNode' && session.doc.value.nodes[op.node.id];
      return node && here(node) && tx.stamps![i]! > revision;
    });
  return () => (shown() === left && !session.history.entries().some(addedByAI) ? viewport : null);
}
/** Drawing on the patch: the pen is in hand while the person looks at the patch. */
const inking = computed(() => !!session.inking.value && session.seeing.value.view === 'sound');
onMounted(() => {
  // Returning from UI Edit selects the module that owns the parameter.
  const selected = session.selection.value;
  const modules = session.doc.value.nodes;
  if (selected.some(id => modules[id] && isPluginOnly(modules[id]!))) {
    const owners = selected.map(id => modules[id]?.binding?.node ?? id);
    session.select([...new Set(owners.filter(id => modules[id] && here(modules[id]!)))]);
  }
  window.addEventListener('keydown', onKey);
  window.addEventListener('keydown', onEnter, true);
  session.viewDetails = viewDetails;
  session.patchBoxes = patchBoxes;
});
onBeforeUnmount(() => {
  unmounted = true;
  offLlmFit();
  releaseEnter();
  window.removeEventListener('keydown', onKey);
  window.removeEventListener('keydown', onEnter, true);
  if (session.viewDetails === viewDetails) session.viewDetails = null;
  if (session.patchBoxes === patchBoxes) session.patchBoxes = keptBoxes();
  session.patchView = keptView();
});
defineExpose({ openPalette, fit });
</script>

<template>
  <div class="patch-shell">
    <GridPalette @add="addAtCenter" />
    <div
      ref="wrapper"
      class="sound-view"
      tabindex="0"
      data-testid="sound-view"
      @pointerdown.capture="onPress"
      @pointermove.capture="onTravel"
      @pointerup.capture="endBox"
      @lostpointercapture="releaseBox"
      @selectstart="(event: Event) => onEmptyPatch(event.target) && event.preventDefault()"
      @mousedown.capture="onLift"
      @dragover.prevent="dragOver"
      @dragleave="soundTarget = undefined"
      @drop="onDrop"
    >
      <!-- Like a drawing app: dragging on empty canvas selects; two fingers (or the wheel) pan, a pinch (or ⌘ + wheel) zooms,
         the middle button drags the view. A cable lands only between an output and an input. -->
      <VueFlow
        id="den-kit"
        :nodes="flowNodes"
        :edges="edges"
        :apply-default="false"
        :delete-key-code="null"
        :pan-activation-key-code="null"
        :default-viewport="kept ?? undefined"
        :min-zoom="minZoom"
        :max-zoom="MAX_ZOOM"
        :selection-key-code="true"
        :pan-on-drag="[1, 2]"
        :pan-on-scroll="true"
        :zoom-on-pinch="true"
        :selection-mode="SelectionMode.Partial"
        :multi-selection-key-code="multiSelectionKeys"
        :connection-mode="ConnectionMode.Strict"
        :is-valid-connection="isValidConnection"
        :zoom-on-double-click="false"
        :connect-on-click="false"
        :disable-keyboard-a11y="true"
        @connect="onConnect"
        @node-drag-stop="onDragStop"
        @node-click="onModuleRelease"
        @nodes-change="onNodesChange"
        @edges-change="onEdgesChange"
        @pane-click="palette = null"
        @pane-context-menu="(e: MouseEvent) => e.preventDefault()"
        @node-double-click="({ node }) => openNode(node.id)"
        @dblclick="(e: MouseEvent) => onEmptyPatch(e.target) && openPalette(e)"
      >
        <template #node-kit="nodeProps">
          <KitNode
            v-bind="nodeProps"
            :class="{ 'replace-sound': soundTarget === nodeProps.id }"
            :editing-comment="editingComment === nodeProps.id"
            @close-comment="editingComment = null"
            @edit-code="id => emit('edit-code', id)"
          />
        </template>
        <template #edge-kit="edgeProps"><KitEdge v-bind="edgeProps" /></template>
        <Background
          v-if="theme.canvas !== 'plain'"
          :variant="theme.canvas === 'dots' ? 'dots' : 'lines'"
          :gap="theme.canvas === 'dots' ? GRID : 96"
          :size="1.2"
          :line-width="1"
        />
      </VueFlow>
      <InkLayer v-if="session.requests" view="patch" :viewport="flow.viewport.value" />
      <InkToolbar v-if="session.requests && inking" view="patch" />
      <div
        v-if="!palette"
        class="patch-zoom"
        role="group"
        aria-label="Patch zoom"
        @keydown.tab.stop
      >
        <span>Zoom</span>
        <button
          aria-label="Zoom out"
          :title="`Zoom out (${keyName('mod+-')})`"
          :disabled="flow.viewport.value.zoom <= minZoom"
          @click="flow.zoomOut()"
        >
          −
        </button>
        <button
          aria-label="Zoom in"
          :title="`Zoom in (${keyName('mod+=')})`"
          :disabled="flow.viewport.value.zoom >= MAX_ZOOM"
          @click="flow.zoomIn()"
        >
          +
        </button>
      </div>
      <Palette
        v-if="palette"
        :at="{ x: palette.x, y: palette.y }"
        :rise="palette.rise"
        @pick="pick"
        @close="palette = null"
      />
      <div v-if="crumbs.length || soloName" class="crumbs" data-testid="part-crumbs">
        <div v-if="crumbs.length" class="crumb-row">
          <button
            class="crumb"
            data-crumb="0"
            title="The main patch"
            @click="session.leavePart(Infinity)"
          >
            Sound
          </button>
          <template v-for="c in crumbs" :key="c.id"
            ><span class="sep">›</span
            ><button
              class="crumb as-written"
              :class="{ here: c.depth === crumbs.length }"
              :data-crumb="c.depth"
              @click="session.leavePart(crumbs.length - c.depth)"
            >
              {{ c.name }}
            </button></template
          >
          <span class="hint">Esc: out · edits here change every use</span>
          <button
            class="solo"
            :class="{ on: soloHere }"
            data-testid="part-solo"
            :title="soloHere ? 'Hear everything again' : 'Hear only this part'"
            @click="toggleSolo"
          >
            {{ soloHere ? '● Alone' : 'Hear alone' }}
          </button>
        </div>
        <div v-if="soloName && !soloHere" class="crumb-row">
          <span class="solo-name" :title="soloName"
            >Alone · <span class="as-written">{{ soloName }}</span></span
          >
          <button class="solo on" @click="session.setSolo(null)">Hear everything</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style>
.patch-shell {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
}
.sound-view {
  position: relative;
  isolation: isolate;
  flex: 1;
  outline: none;
  background: var(--app-canvas);
}
.sound-view .vue-flow__node-kit {
  padding: 0;
  border: 0;
  background: transparent;
  width: auto;
  border-radius: var(--radius-module);
}
.sound-view .replace-sound {
  outline: 3px solid var(--accent);
  outline-offset: 3px;
}
.sound-view .replace-sound::after {
  content: 'Replace sound';
  position: absolute;
  top: -8px;
  left: 50%;
  transform: translate(-50%, -100%);
  padding: 3px 8px;
  color: var(--text-on-accent);
  background: var(--accent);
  border-radius: var(--radius-control);
  font-size: 13px;
  white-space: nowrap;
  pointer-events: none;
}
/* The canvas's rule in the theme's grid color (the Background draws it). */
.sound-view .vue-flow__background path {
  stroke: var(--app-grid);
}
.sound-view .vue-flow__background circle {
  fill: var(--app-grid);
}
.sound-view .vue-flow__node-kit.selected,
.sound-view .vue-flow__node-kit:focus {
  box-shadow: none;
  outline: none;
}
.sound-view .vue-flow__connection-path {
  stroke: var(--cable);
  stroke-width: var(--cable-width);
}
.sound-view .vue-flow__edge.selected .vue-flow__edge-path {
  stroke: none;
}
.sound-view .vue-flow__selection {
  border: 1px solid var(--selection);
  background: color-mix(in srgb, var(--selection) 12%, transparent);
}
/* The frame Vue Flow draws around modules selected with a box only shows them: the modules'
   knobs, ports and titles under it keep the mouse (dragging one of them moves the selection). */
.sound-view .vue-flow__nodesselection-rect {
  border: 1px dashed color-mix(in srgb, var(--selection) 60%, transparent);
  background: transparent;
  pointer-events: none;
}
.patch-zoom {
  position: absolute;
  left: 8px;
  bottom: 8px;
  z-index: 31;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 4px 4px 8px;
  background: var(--app-chrome);
  border: 1px solid var(--line-subtle);
  border-radius: var(--radius-panel);
  font-family: var(--font-control);
  font-size: 13px;
  text-transform: var(--case-control);
  letter-spacing: var(--tracking-control);
}
.patch-zoom button {
  width: 28px;
  height: 28px;
  padding: 0;
  font-size: 16px;
}
.sound-view .crumbs {
  position: absolute;
  top: 8px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 10;
  display: grid;
  width: max-content;
  max-width: calc(100% - 16px);
  gap: 4px;
  padding: 4px 6px 4px 10px;
  background: color-mix(in srgb, var(--app-chrome) 93%, transparent);
  border: 1px solid var(--line-subtle);
  border-radius: var(--radius-panel);
  font-size: 13px;
  box-shadow: var(--shadow-menu);
}
.sound-view .crumb-row {
  display: flex;
  min-width: 0;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.sound-view .solo-name {
  overflow-wrap: anywhere;
}
.sound-view .crumb {
  flex: none;
  background: transparent;
  border: 0;
  box-shadow: none;
  color: var(--accent-text);
  padding: 2px 4px;
  cursor: pointer;
  white-space: nowrap;
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sound-view .crumb.here {
  color: var(--text-primary);
  font-weight: 600;
  cursor: default;
}
.sound-view .crumbs .sep {
  color: var(--text-muted);
}
.sound-view .crumbs .hint {
  color: var(--text-muted);
  font-size: 11.5px;
  margin: 0 6px;
  white-space: nowrap;
}
.sound-view .crumbs .solo {
  flex: none;
  white-space: nowrap;
  font-size: 11.5px;
  padding: 2px 8px;
  border-radius: var(--radius-panel);
  background: var(--app-chrome);
  color: var(--text-primary);
  border: 1px solid var(--line-subtle);
}
.sound-view .crumbs .solo.on {
  background: var(--accent);
  color: var(--text-on-accent);
  border-color: var(--accent);
}
</style>
