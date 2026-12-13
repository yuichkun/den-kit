<script setup lang="ts">
// A patch module: in its type's color, filled or only marked as the theme says, with
// in-ports (with a small knob when unconnected) on the left, out-ports on the right, big
// knobs and a live drawing on the face. Unconnected note-bound inputs show a pre-cord icon
// (implicit connection). A module with a grid shows its steps as toggles, each row beside
// its output. Its look comes from the theme's tokens (docs/design-system.md).
import { computed, ref } from 'vue';
import { Handle, Position } from '@vue-flow/core';
import { isParamInput, type PortDef } from '../work/catalog.ts';
import { portLabel } from '../work/port-label.ts';
import type { PatchNode } from '../work/schema.ts';
import { membersOf, nodeInPartView, resolvePartValue, usesOf } from '../work/parts.ts';
import { formatCpu } from '../work/cost.ts';
import { copiesOf } from '../work/stacks.ts';
import type { Issue } from '../work/issues.ts';
import { useSession } from './context.ts';
import { typeGroup, visibleInputs } from './grid-style.ts';
import { controlWriter } from './play.ts';
import { hasViz as vizFor, moduleBox, STEP } from '../work/layout.ts';
import GridKnob from './GridKnob.vue';
import ValueField from './ValueField.vue';
import PatchMonitor from './PatchMonitor.vue';
import ModuleViz from './ModuleViz.vue';
import CommentText from './CommentText.vue';

const props = defineProps<{
  id: string;
  selected?: boolean;
  editingComment?: boolean;
  data: {
    node: PatchNode;
    issues: Issue[];
    connected: string[];
    published?: string[];
    scope: 'global' | 'voice';
    /** An AI just changed it (a request with members). */ touch?: {
      color: string;
      ink: string;
      name: string;
    };
  };
}>();
const emit = defineEmits<{ (e: 'edit-code', id: string): void; (e: 'close-comment'): void }>();
const session = useSession();
const expanded = ref(false);
const node = computed(() =>
  nodeInPartView(session.doc.value, session.partPath.value, props.data.node),
);
const def = computed(() => session.catalog.find(node.value.type));
const group = computed(() => typeGroup(def.value));
const connected = computed(() => new Set(props.data.connected));
const inputs = computed(() =>
  visibleInputs(session.catalog, node.value, connected.value, expanded.value),
);
const outputs = computed(() => session.catalog.outputs(node.value));
const faceSet = computed(() => new Set(session.catalog.face(node.value)));
// ---- parts ----
const part = computed(() =>
  node.value.part ? session.doc.value.parts[node.value.part] : undefined,
);
const isPart = computed(() => node.value.type === 'kit.part');
/** What is inside a part, in a few words (its modules' names, in the order the sound flows). */
const contents = computed(() => {
  if (!part.value) return '';
  const inner = membersOf(session.doc.value, part.value.id)
    .filter(n => !['kit.partIn', 'kit.partOut', 'kit.comment'].includes(n.type))
    .sort((a, b) => a.pos.x - b.pos.x || a.pos.y - b.pos.y);
  const names = inner.map(
    n =>
      n.label ??
      (n.part ? session.doc.value.parts[n.part]?.name : undefined) ??
      session.catalog.find(n.type)?.title ??
      n.type,
  );
  return names.length
    ? `${names.slice(0, 3).join(' → ')}${names.length > 3 ? ` +${names.length - 3}` : ''}`
    : 'empty';
});
const uses = computed(() => (part.value ? usesOf(session.doc.value, part.value.id).length : 0));
const alone = computed(
  () =>
    !!session.solo.value &&
    JSON.stringify(session.solo.value) === JSON.stringify([...session.partPath.value, props.id]),
);
/** The port a part's input or output node carries. */
const portName = computed(() => {
  if (node.value.type !== 'kit.partIn' && node.value.type !== 'kit.partOut') return '';
  const p = node.value.inside ? session.doc.value.parts[node.value.inside] : undefined;
  return [...(p?.inputs ?? []), ...(p?.outputs ?? [])].find(q => q.node === props.id)?.id ?? '?';
});
/** The parameter marking on a knob belongs to the part currently open. */
const paramOf = (p: PortDef) => {
  const inside = node.value.inside;
  if (!inside) return undefined;
  return session.doc.value.parts[inside]?.params.find(q => q.node === props.id && q.port === p.id);
};
const faceKnobs = computed(() =>
  session.catalog
    .inputs(node.value)
    .filter(p => faceSet.value.has(p.id) && !connected.value.has(p.id) && p.type === 'signal'),
);
const grid = computed(() => session.catalog.grid(node.value));
const stepOn = (id: string) => !!node.value.values[id];
/** Turns a step of the grid on or off. */
const toggleStep = (id: string) => commitValue({ id, type: 'gate' }, !stepOn(id));
const worst = computed(() =>
  props.data.issues.some(i => i.severity === 'error')
    ? 'error'
    : props.data.issues.some(i => i.severity === 'warning')
      ? 'warning'
      : null,
);
const enumConfig = computed(
  () =>
    def.value?.config.find(
      c =>
        c.kind === 'enum' &&
        (c.options?.length ?? 0) <= 4 &&
        !['unit', 'scale', 'quality', 'mode', 'type'].includes(c.id),
    ) ??
    (node.value.type === 'kit.voiceIn' ? def.value?.config.find(c => c.id === 'mode') : undefined),
);
const isWidget = computed(() => def.value?.kind === 'widget');
const box = computed(() => moduleBox(session.catalog, node.value, connected.value, expanded.value));
const rows = computed(() => box.value.rows);
const faceWidth = computed(() => box.value.face);
const leftWidth = computed(() => box.value.left);
const rightWidth = computed(() => box.value.right);
const width = computed(() => box.value.width);
const hasViz = computed(() => vizFor(node.value.type));
// ---- copies (×N) ----
const copies = computed(() => copiesOf(session.catalog, node.value));
/** The load of what this box expands into, shown where it is worth knowing (copies, parts). */
const load = computed(() => {
  if (copies.value <= 1 && !isPart.value) return '';
  const cpu = session.validation.value.cost.byNode[props.id] ?? 0;
  return cpu >= 0.01 ? formatCpu(cpu).replace(' CPU', '') : '';
});

function commitValue(port: PortDef, value: number | boolean, gesture?: string) {
  const { target } = resolvePartValue(session.doc.value, session.partPath.value, {
    node: props.id,
    port: port.id,
  });
  const r = session.commit(
    [{ op: 'setValue', node: target.node, port: target.port, value, clamp: true }],
    // The knob's gesture (a wheel names only a time) joins only this value's changes.
    {
      gesture: gesture && `${gesture}-${target.node}.${target.port}`,
      label: `Set ${target.node}.${target.port}`,
    },
  );
  if (!r.ok) session.toast('warn', r.error.message);
}
function setConfig(key: string, value: string) {
  const r = session.commit([{ op: 'setConfig', node: props.id, key, value }]);
  if (!r.ok) session.toast('warn', r.error.message);
}
const num = (p: PortDef) => Number(node.value.values[p.id] ?? p.default ?? 0);

const precord = (p: PortDef) =>
  p.binding === 'gate'
    ? '⎍'
    : p.binding === 'retrigger'
      ? '↑'
      : p.binding === 'reset' || p.binding === 'clear'
        ? '↺'
        : '';
const precordTitle = (p: PortDef) =>
  `Pre-cord: unconnected ${p.id} follows ${props.data.scope === 'voice' ? { gate: 'the note gate', retrigger: 'each new note', reset: 'new notes / stolen voices', clear: 'stolen voices' }[p.binding!] : { gate: 'a toggle', retrigger: 'nothing', reset: 'panic', clear: 'panic' }[p.binding!]}`;
const isSmallKnob = (p: PortDef) =>
  !connected.value.has(p.id) &&
  p.type === 'signal' &&
  p.role !== 'audio' &&
  !faceSet.value.has(p.id) &&
  !p.binding &&
  !p.constant &&
  !p.fallback;
const isToggle = (p: PortDef) =>
  !connected.value.has(p.id) && p.type === 'gate' && isParamInput(p, props.data.scope);
const WAVE_ICONS: Record<string, string> = {
  saw: 'M1 11 L10 1 L10 11 L19 1',
  sine: 'M1 6 C4 -2 7 -2 10 6 C13 14 16 14 19 6',
  pulse: 'M1 11 L1 1 L7 1 L7 11 L13 11 L13 1 L19 1',
  square: 'M1 11 L1 1 L10 1 L10 11 L19 11 L19 1',
  triangle: 'M1 11 L5.5 1 L14.5 11 L19 1',
  lowpass: 'M1 4 L11 4 C14 4 15 11 19 11',
  flat: 'M1 6 L19 6',
  soft: 'M1 11 C8 11 7 1 19 1',
  hard: 'M1 11 L6 11 L14 1 L19 1',
  asymmetric: 'M1 9 C8 9 8 1 19 1',
  fold: 'M1 6 L5 1 L10 11 L15 1 L19 6',
};
const isNumber = computed(() => node.value.type === 'kit.value');
const numberField = computed(() => {
  const n = node.value;
  if (!isNumber.value && n.type !== 'ui.knob' && n.type !== 'ui.slider') return;
  if (connected.value.has('value')) return;
  const { target, value } = resolvePartValue(session.doc.value, session.partPath.value, {
    node: n.id,
    port: 'value',
  });
  const source = session.doc.value.nodes[target.node];
  const port = source && session.catalog.input(source, target.port);
  if (port) return { node: target.node, port, value };
});
const write = controlWriter(session);
function playWidget(event: Event, end: boolean) {
  const { detail } = event as CustomEvent<boolean | { x: number; y: number }>;
  write(props.id, typeof detail === 'boolean' ? { value: detail } : detail, end);
}
const title = computed(() => {
  const n = node.value;
  if (isPart.value) return n.label ?? part.value?.name ?? 'Missing part';
  if (portName.value) return `${n.type === 'kit.partIn' ? 'in' : 'out'} · ${portName.value}`;
  if (isNumber.value) return n.label ?? (n.config.integer ? 'Int' : 'Float');
  return n.label ?? def.value?.title ?? n.type;
});
const voiceText = computed(() =>
  node.value.type === 'kit.voiceIn'
    ? `${node.value.config.mode === 'mono' ? 'MONO' : `POLY ×${node.value.config.capacity}`}${node.value.config.mode === 'mono' && node.value.config.legato ? ' · legato' : ''}`
    : '',
);
</script>

<template>
  <div
    class="mod"
    :class="{
      selected,
      voice: data.scope === 'voice',
      [worst ?? '']: !!worst,
      comment: node.type === 'kit.comment',
      part: isPart,
      'part-io': !!portName,
      stacked: copies > 1,
      touched: !!data.touch,
      [`cat-${group}`]: true,
    }"
    :style="{
      width: `${width}px`,
      ...(data.touch ? { '--touch': data.touch.color, '--touch-ink': data.touch.ink } : {}),
    }"
    :data-node="id"
    :data-part="part?.id"
    :data-count="copies > 1 ? copies : undefined"
    :data-touched-by="data.touch?.name"
  >
    <span v-if="data.touch" class="touch-tag" data-testid="touch-tag">{{ data.touch.name }}</span>
    <!-- The module's title bar, not a banner of the page: a patch has many. -->
    <header role="none">
      <svg
        v-if="data.scope === 'voice'"
        class="poly"
        width="12"
        height="10"
        viewBox="0 0 12 10"
        aria-label="per voice"
      >
        <title>Runs once per voice</title>
        <rect x="0" y="4" width="7" height="6" rx="1" />
        <rect x="3" y="2" width="7" height="6" rx="1" opacity=".7" />
        <rect x="5" y="0" width="7" height="6" rx="1" opacity=".45" />
      </svg>
      <span v-if="isPart" class="partmark" title="A part: Enter or double-click goes inside"
        >◇</span
      >
      <span class="title" :title="title">{{ title }}</span>
      <span
        v-if="isWidget && data.published?.includes('value')"
        class="published"
        data-published-port="value"
        title="Published to Plugin"
      />
      <span
        v-if="copies > 1"
        class="count"
        data-testid="stack-badge"
        :title="`Runs as ${copies} copies side by side (its outputs are thick cables). Set the count and how knobs differ in the inspector.`"
        >×{{ copies }}</span
      >
      <span
        v-else-if="def?.category === 'modulation' || def?.category === 'envelope'"
        class="modarrow"
        >●→</span
      >
    </header>
    <div v-if="!def" class="missing">Missing block<br />{{ node.type }}</div>
    <div v-else class="body" :style="{ minHeight: `${rows * 24 + 4}px` }">
      <div class="ins" :style="{ width: `${leftWidth}px` }">
        <div
          v-for="p in inputs.shown"
          :key="p.id"
          class="port in"
          :title="`${p.id}${p.unit ? ` (${p.unit})` : ''}${p.doc ? ` — ${p.doc}` : ''}`"
        >
          <Handle
            :id="p.id"
            type="target"
            :position="Position.Left"
            class="ring"
            :class="{ on: connected.has(p.id) }"
          />
          <span
            v-if="data.published?.includes(p.id) && (!faceSet.has(p.id) || isNumber)"
            class="published"
            :data-published-port="p.id"
            :title="`${p.label ?? p.id} is published to Plugin`"
          />
          <GridKnob
            v-if="isSmallKnob(p)"
            size="small"
            :value="num(p)"
            :port="p"
            :label="paramOf(p) ? `◆ ${p.id} (this use's own value)` : p.id"
            :class="{ param: !!paramOf(p) }"
            @change="(v, g) => commitValue(p, v, g)"
          />
          <button
            v-else-if="isToggle(p)"
            class="tgl nodrag"
            :class="{ on: !!node.values[p.id] }"
            @click.stop="commitValue(p, !node.values[p.id])"
          >
            {{ portLabel(p, 'patch') }}
          </button>
          <span
            v-else-if="p.binding && !connected.has(p.id)"
            class="precord"
            :title="precordTitle(p)"
            >{{ precord(p) }}</span
          >
          <span
            v-if="
              !isToggle(p) &&
              !(faceSet.has(p.id) && !connected.has(p.id)) &&
              !(
                p.role === 'audio' &&
                ['in', 'input', 'left'].includes(p.id) &&
                inputs.shown.length <= 2
              )
            "
            class="plabel"
            >{{ portLabel(p, 'patch') }}</span
          >
        </div>
        <button
          v-if="inputs.hidden"
          class="more nodrag"
          :title="`${inputs.hidden} more inputs`"
          @click.stop="expanded = true"
        >
          +{{ inputs.hidden }}
        </button>
        <button v-else-if="expanded" class="more nodrag" @click.stop="expanded = false">−</button>
      </div>
      <div class="face" :class="{ gridded: grid.length > 0 }">
        <div v-if="grid.length" class="steps nodrag" role="group" aria-label="Steps">
          <div
            v-for="(row, r) in grid"
            :key="r"
            class="steprow"
            :style="{ height: `${STEP.row}px` }"
          >
            <button
              v-for="(step, k) in row"
              :key="step"
              class="step"
              :class="{ on: stepOn(step), lead: k > 0 && k % 4 === 0 }"
              :style="{ width: `${STEP.width - 2}px` }"
              :data-step="step"
              :data-published-port="data.published?.includes(step) ? step : undefined"
              :aria-label="`Step ${step}`"
              :aria-pressed="stepOn(step)"
              :disabled="connected.has(step)"
              :title="connected.has(step) ? `${step} follows its cable` : step"
              @click.stop="toggleStep(step)"
            ></button>
          </div>
        </div>
        <div v-if="enumConfig" class="seg nodrag">
          <button
            v-for="o in enumConfig.options"
            :key="o"
            :class="{ on: String(node.config[enumConfig.id] ?? enumConfig.default) === o }"
            :title="o"
            @click.stop="setConfig(enumConfig.id, o)"
          >
            <svg v-if="WAVE_ICONS[o]" width="20" height="12" viewBox="0 0 20 12">
              <path
                :d="WAVE_ICONS[o]"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linejoin="round"
              />
            </svg>
            <template v-else>{{ o }}</template>
          </button>
        </div>
        <div v-if="voiceText" class="voicetext">{{ voiceText }}</div>
        <template v-if="isPart">
          <div
            class="contents"
            data-testid="part-contents"
            :title="part?.doc ?? 'What is inside (Enter goes in)'"
          >
            {{ part ? contents : `No part “${node.part}”` }}
          </div>
          <div class="partinfo">
            {{ uses > 1 ? `one of ${uses} uses` : 'used once'
            }}<span v-if="alone" class="alone"> · alone</span>
          </div>
        </template>
        <ModuleViz
          v-if="hasViz"
          :node="node"
          :color="
            node.type === 'kit.out' || node.type === 'kit.audioIn'
              ? 'var(--mod-soft)'
              : 'var(--knob-arc)'
          "
          :width="Math.max(76, Math.min(faceWidth, 150))"
          :height="node.type === 'den.envelope' || node.type === 'den.curvedAdsr' ? 46 : 36"
        />
        <div v-if="numberField" class="number">
          <GridKnob
            v-if="isNumber && faceKnobs[0]"
            size="small"
            :port="numberField.port"
            :value="Number(numberField.value ?? numberField.port.default ?? 0)"
            :label="title"
            :class="{ param: !!paramOf(faceKnobs[0]) }"
            :data-param="paramOf(faceKnobs[0])?.id"
            @change="(v, g) => commitValue(faceKnobs[0]!, v, g)"
          />
          <ValueField class="readout" v-bind="numberField" show-number />
        </div>
        <div v-else-if="faceKnobs.length" class="knobs">
          <GridKnob
            v-for="p in faceKnobs"
            :key="p.id"
            :value="num(p)"
            :port="p"
            :label="`${paramOf(p) ? '◆ ' : ''}${portLabel(p, 'patch')}`"
            :data-published-port="data.published?.includes(p.id) ? p.id : undefined"
            :data-param="paramOf(p)?.id"
            @change="(v, g) => commitValue(p, v, g)"
          />
        </div>
        <dk-toggle
          v-if="node.type === 'ui.toggle' || node.type === 'ui.button'"
          :key="node.type"
          class="gate nodrag"
          :label="node.type === 'ui.button' ? 'Hold' : node.values.value ? 'On' : 'Off'"
          :title="node.type === 'ui.button' ? 'Hold to turn on' : 'Click to toggle'"
          :momentary="node.type === 'ui.button' ? '' : undefined"
          :value="!!node.values.value"
          @input="playWidget($event, false)"
          @change="playWidget($event, true)"
        />
        <dk-xy
          v-if="node.type === 'ui.xy'"
          class="xy nodrag"
          :x="String(node.values.x ?? 0.5)"
          :y="String(node.values.y ?? 0.5)"
          :label="title"
          params='{"label":"none","grid":true}'
          @input="playWidget($event, false)"
          @change="playWidget($event, true)"
        />
        <PatchMonitor
          v-if="node.type === 'ui.scope' || node.type === 'ui.meter'"
          :id="id"
          :mode="node.type === 'ui.scope' ? 'scope' : 'meter'"
        />
        <button
          v-if="def.kind === 'codebox'"
          class="code nodrag"
          @click.stop="emit('edit-code', id)"
        >
          { } Edit code
        </button>
        <template v-if="node.type === 'kit.comment'">
          <CommentText v-if="editingComment" :id="id" @close="emit('close-comment')" />
          <div v-else class="note as-written" title="Double-click or press Enter to edit">
            {{ node.text || 'Comment' }}
          </div>
        </template>
      </div>
      <div class="outs" :style="{ width: `${rightWidth}px` }">
        <div v-for="p in outputs" :key="p.id" class="port out">
          <span v-if="!(outputs.length === 1 && p.id === 'out')" class="plabel">{{
            p.label ?? p.id
          }}</span>
          <Handle :id="p.id" type="source" :position="Position.Right" class="dot" />
        </div>
      </div>
    </div>
    <div
      v-if="load"
      class="load"
      data-testid="stack-load"
      title="Estimated share of one CPU core for what this box expands into"
    >
      {{ load }}
    </div>
    <div v-if="worst" class="badge" :title="data.issues.map(i => i.message).join('\n')">!</div>
  </div>
</template>

<style scoped>
/* The module's own colors, from its type (.cat-*) and the theme: what it is filled with,
   what is drawn on it, softer labels, the color of its values, and its values as text. */
.mod {
  --mod-fill: color-mix(in srgb, var(--c) var(--module-fill-type), var(--module-body));
  --mod-ink: color-mix(in srgb, var(--ink-c) var(--module-fill-type), var(--module-value));
  --mod-soft: color-mix(in srgb, var(--mod-ink) var(--module-soft), var(--mod-fill));
  --knob-arc: color-mix(in srgb, var(--ink-c) var(--module-fill-type), var(--c));
  --mod-value: color-mix(in srgb, var(--knob-arc) var(--value-type), var(--mod-ink));
  position: relative;
  background: var(--mod-fill);
  border-radius: var(--radius-module);
  color: var(--mod-ink);
  font-family: var(--font-ui);
  font-size: 11px;
  box-shadow:
    var(--module-ring),
    inset 0 0 0 1px var(--module-edge);
}
.mod.selected {
  box-shadow:
    var(--module-selected),
    inset 0 0 0 1px var(--module-edge);
}
.mod.error {
  box-shadow:
    var(--module-ring),
    inset 0 0 0 2px var(--state-danger);
}
.mod.warning {
  box-shadow:
    var(--module-ring),
    inset 0 0 0 1px var(--state-warn);
}
.mod.selected.error {
  box-shadow:
    var(--module-selected),
    inset 0 0 0 2px var(--state-danger);
}
header {
  position: relative;
  text-align: center;
  padding: 6px 22px 2px;
  height: 24px;
}
.title {
  color: color-mix(in srgb, var(--c) var(--title-type), var(--mod-ink));
  font-size: 13px;
  font-weight: var(--weight-title);
  letter-spacing: 0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  display: block;
}
.title::before {
  content: var(--heading-prefix);
  color: var(--mod-soft);
}
.poly {
  position: absolute;
  left: 8px;
  top: 8px;
  fill: var(--mod-soft);
}
.modarrow {
  position: absolute;
  right: 7px;
  top: 5px;
  font-size: 11px;
  letter-spacing: -2px;
  color: var(--mod-value);
}
.body {
  display: flex;
  align-items: stretch;
  padding: 2px 0 6px;
}
.ins,
.outs {
  display: flex;
  flex-direction: column;
  flex: none;
}
.face {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 0 2px;
  min-width: 0;
}
.port {
  position: relative;
  height: 24px;
  display: flex;
  align-items: center;
  gap: 3px;
}
.port.in {
  padding-left: 16px;
}
.port.out {
  padding-right: 16px;
  justify-content: flex-end;
}
/* Input names take the theme's row colors (the four encoders in Screen); on a module filled
   with its type's color they are drawn in the module's ink. */
.ins .port {
  --row-c: var(--param-1);
}
.ins .port:nth-child(4n + 2) {
  --row-c: var(--param-2);
}
.ins .port:nth-child(4n + 3) {
  --row-c: var(--param-3);
}
.ins .port:nth-child(4n + 4) {
  --row-c: var(--param-4);
}
.plabel {
  color: color-mix(in srgb, var(--mod-soft) var(--module-fill-type), var(--row-c, var(--mod-soft)));
  font-size: 10px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 48px;
}
.precord {
  font-size: 12px;
  width: 12px;
  text-align: center;
  color: var(--mod-soft);
}
.knobs {
  display: flex;
  gap: 8px;
  justify-content: center;
  flex-wrap: wrap;
}
.seg {
  display: flex;
  gap: 2px;
}
.seg button {
  background: transparent;
  border: 0;
  clip-path: none;
  color: var(--mod-soft);
  font-size: 11px;
  padding: 1px 4px;
  border-radius: var(--radius-control);
  cursor: pointer;
  display: grid;
  place-items: center;
}
.seg button:not(.on):hover:not(:disabled) {
  background: color-mix(in srgb, var(--mod-ink) 10%, transparent);
}
.seg button.on {
  color: var(--mod-fill);
  background: var(--mod-ink);
}
.voicetext {
  color: var(--mod-value);
  font-size: 12px;
  letter-spacing: 0.04em;
}
.number {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 40px;
}
.readout {
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  color: var(--mod-value);
}
.number .readout.value-field {
  border: 1px solid color-mix(in srgb, var(--mod-ink) 30%, transparent);
  background: transparent;
  overflow: hidden;
  display: block;
  text-overflow: ellipsis;
  user-select: none;
}
.number .readout.value-field:hover {
  border-color: var(--mod-ink);
}
.number .readout.value-input {
  color: var(--text-primary);
}
.gate,
.xy {
  width: 100%;
  --dk-bg: var(--mod-fill);
  --dk-accent: var(--mod-ink);
  --dk-fg: var(--mod-ink);
  --dk-font: var(--font-control);
  --dk-label-case: var(--case-control);
}
.gate {
  --dk-track: var(--mod-ink);
  height: 32px;
  margin: 4px 0;
}
.xy {
  height: 48px;
  --dk-track: color-mix(in srgb, var(--mod-ink) 12%, var(--mod-fill));
}
.gate::part(button),
.xy::part(pad) {
  border-radius: var(--radius-control);
}
.knobs [data-published-port] {
  position: relative;
}
.knobs [data-published-port]::after {
  content: '✓';
  position: absolute;
  right: -2px;
  top: 0;
  display: grid;
  place-items: center;
  width: 13px;
  height: 13px;
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
  border-radius: var(--radius-control);
  color: var(--mod-fill);
  background: var(--mod-ink);
  pointer-events: none;
}
.published,
.step[data-published-port]::after {
  position: absolute;
  width: 9px;
  height: 7px;
  border: 1px solid var(--mod-ink);
  border-top-width: 2px;
  background: var(--mod-fill);
  border-radius: var(--radius-control);
}
header .published {
  left: 8px;
  top: 10px;
}
.port .published {
  left: 4px;
  top: -2px;
}
.step[data-published-port] {
  position: relative;
}
.step[data-published-port]::after {
  content: '';
  top: -4px;
  left: 2px;
}
.soft {
  color: var(--mod-soft);
}
.tgl {
  background: color-mix(in srgb, var(--mod-ink) 12%, transparent);
  border: 0;
  clip-path: none;
  color: var(--mod-ink);
  font-size: 10px;
  padding: 1px 5px;
  border-radius: var(--radius-control);
  cursor: pointer;
}
.tgl.on {
  background: var(--mod-value);
  color: var(--mod-fill);
}
.face.gridded {
  justify-content: flex-start;
  gap: 0;
}
.steprow {
  display: flex;
  align-items: center;
  gap: 2px;
}
.step {
  height: 16px;
  padding: 0;
  border: 0;
  clip-path: none;
  border-radius: var(--radius-control);
  background: color-mix(in srgb, var(--mod-ink) 16%, transparent);
  cursor: pointer;
}
.step.lead {
  margin-left: 4px;
}
.step:hover:not(:disabled) {
  background: color-mix(in srgb, var(--mod-ink) 32%, transparent);
}
.step.on,
.step.on:hover:not(:disabled) {
  background: var(--knob-arc);
}
.step:disabled {
  cursor: default;
  opacity: 0.5;
}
.more {
  margin: 2px 0 0 14px;
  align-self: flex-start;
  background: transparent;
  border: 1px solid color-mix(in srgb, var(--mod-ink) 30%, transparent);
  clip-path: none;
  color: var(--mod-soft);
  font-size: 10px;
  padding: 0 5px;
  border-radius: var(--radius-panel);
  cursor: pointer;
}
.code {
  background: color-mix(in srgb, var(--mod-ink) 10%, transparent);
  border: 0;
  clip-path: none;
  color: var(--mod-value);
  font: 12px var(--font-mono);
  text-transform: none;
  padding: 6px 8px;
  border-radius: var(--radius-control);
  cursor: pointer;
}
.note {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--note-text);
  font-size: 12px;
  padding: 4px 6px;
  max-width: 100%;
}
.mod.comment {
  background: var(--note-body);
  color: var(--note-text);
}
.comment .title,
.comment .title::before {
  color: var(--note-text);
}
/* A part: a double edge, its contents on the face. Its inputs and outputs inside: a dashed edge. */
.mod.part {
  box-shadow:
    0 0 0 1px color-mix(in srgb, var(--selection) 33%, transparent),
    0 0 0 4px var(--app-canvas),
    0 0 0 5px color-mix(in srgb, var(--selection) 20%, transparent);
}
.mod.part.selected {
  box-shadow:
    0 0 0 2px var(--selection),
    0 0 0 4px var(--app-canvas),
    0 0 0 5px color-mix(in srgb, var(--selection) 40%, transparent);
}
.mod.part-io {
  outline: 1px dashed color-mix(in srgb, var(--selection) 40%, transparent);
  outline-offset: -1px;
}
.partmark {
  position: absolute;
  left: 8px;
  top: 5px;
  color: var(--mod-ink);
  font-size: 12px;
}
.mod.voice .partmark {
  left: 24px;
}
.contents {
  color: var(--mod-value);
  font-size: 11.5px;
  text-align: center;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 0 4px;
}
.partinfo {
  color: var(--mod-soft);
  font-size: 10px;
}
/* State words on a module: in its ink (the state's color is not readable on every type's
   color); "alone" is underlined in the warning color, a missing block has the error ring. */
.alone {
  text-decoration: underline 2px var(--state-warn);
  text-underline-offset: 2px;
}
:deep(.param) {
  outline: 1px solid color-mix(in srgb, var(--selection) 53%, transparent);
  border-radius: 50%;
}
.missing {
  padding: 8px;
  color: var(--mod-ink);
  text-align: center;
}
/* ×N: copies stacked behind the box, the count in the corner, the load under it. */
.mod.stacked::before,
.mod.stacked::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: var(--radius-module);
  background: var(--mod-fill);
  border: 1px solid color-mix(in srgb, var(--mod-ink) 25%, transparent);
  z-index: -1;
  pointer-events: none;
}
.mod.stacked::before {
  transform: translate(4px, 4px);
}
.mod.stacked::after {
  transform: translate(8px, 8px);
  opacity: 0.6;
}
.mod.stacked header {
  padding: 6px 34px 2px;
}
.count {
  position: absolute;
  right: 6px;
  top: 5px;
  color: var(--mod-value);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.02em;
}
.load {
  position: absolute;
  right: 6px;
  bottom: 2px;
  color: var(--mod-soft);
  font-size: 9.5px;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}
.badge {
  position: absolute;
  top: -7px;
  right: -7px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--state-danger);
  color: var(--text-on-ink);
  display: grid;
  place-items: center;
  font-weight: 700;
  font-size: 11px;
}
.warning .badge {
  background: var(--state-warn);
}
/* Ports: the theme's shape and colors; inputs filled once a cable is in. */
.port :deep(.vue-flow__handle) {
  width: 10px;
  height: 10px;
  min-width: 0;
  min-height: 0;
  border-radius: var(--port-radius);
  border: 1.5px solid var(--port-in-ring);
  background: var(--port-in-fill);
  top: 50%;
}
.port.in :deep(.vue-flow__handle) {
  left: 3px;
  transform: translateY(-50%);
}
.port.out :deep(.vue-flow__handle) {
  right: 3px;
  left: auto;
  transform: translateY(-50%);
  border-color: var(--port-out-ring);
  background: var(--port-out-fill);
}
.port.in :deep(.vue-flow__handle.on) {
  background: var(--port-in-ring);
}
.port :deep(.vue-flow__handle:hover) {
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--selection) 30%, transparent);
}
.mod.touched {
  box-shadow:
    0 0 0 2px var(--touch),
    0 0 14px color-mix(in srgb, var(--touch) 55%, transparent);
  transition: box-shadow 0.3s;
}
.touch-tag {
  position: absolute;
  top: -18px;
  left: 0;
  padding: 0 6px;
  border-radius: var(--radius-control) var(--radius-control) 0 0;
  background: var(--touch);
  color: var(--touch-ink);
  font: 600 11px/16px var(--font-ui);
  white-space: nowrap;
  pointer-events: none;
}
</style>
