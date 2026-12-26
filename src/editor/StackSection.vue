<script setup lang="ts">
// The copies (×N) of the selected node or part: how many, what that costs, and
// how each knob differs between them, drawn as one bar per copy. The count and which knobs have a spread
// affect the program. Editing an existing spread changes live values.
import { vDraft } from './inspector-draft.ts';
import { computed, nextTick, ref, watch } from 'vue';
import type { PortDef } from '../work/catalog.ts';
import { formatCpu } from '../work/cost.ts';
import { partView } from '../work/parts.ts';
import { MAX_COUNT, type PatchNode, type Spread, type SpreadKind } from '../work/schema.ts';
import { copiesOf, spreadable, spreadReach, spreadUnit, spreadValue } from '../work/stacks.ts';
import { useSession } from './context.ts';
import SpreadPicker from './SpreadPicker.vue';

const props = defineProps<{ node: PatchNode }>();
const session = useSession();
const count = computed(() => copiesOf(session.catalog, props.node));
// Once selected, changing the count leaves the person's choice of open or closed alone.
const open = ref(count.value > 1);
const section = ref<HTMLElement>();
const presets = ref<HTMLButtonElement>();
type Panel = 'help' | 'cost' | 'presets' | `spread:${string}`;
const panel = ref<Panel | null>(null);
watch([session.loadEpoch, () => props.node.id], () => {
  open.value = count.value > 1;
  panel.value = null;
});
watch(count, n => {
  if (n === 1 && panel.value?.startsWith('spread:')) panel.value = null;
});
function togglePanel(which: Panel) {
  panel.value = panel.value === which ? null : which;
  if (panel.value)
    void nextTick(() =>
      section.value?.querySelector('[data-stack-options]')?.scrollIntoView({ block: 'nearest' }),
    );
}
function usePreset(n: number) {
  presets.value?.focus({ preventScroll: true });
  panel.value = null;
  setCount(n);
}
const cost = computed(() => session.validation.value.cost);
const mine = computed(() => cost.value.byNode[props.node.id] ?? 0);
const connected = computed(
  () =>
    new Set(
      Object.values(session.doc.value.edges)
        .filter(e => e.to.node === props.node.id)
        .map(e => e.to.port),
    ),
);
/** Knobs that can differ between copies (with a cable in, the spread moves what the cable brings). */
const knobs = computed(() => session.catalog.inputs(props.node).filter(p => spreadable(p)));
const QUICK = [1, 2, 4, 8, 16, 32];

function commit(
  intents: Parameters<typeof session.commit>[0],
  options: Parameters<typeof session.commit>[1] = {},
) {
  const r = session.commit(intents, options);
  if (!r.ok) session.toast('warn', r.error.message);
  return r;
}
function setCount(raw: number) {
  if (!Number.isFinite(raw)) return;
  const n = Math.max(1, Math.min(MAX_COUNT, Math.round(raw)));
  commit([{ op: 'setCount', node: props.node.id, count: n }], { label: `×${n} ${props.node.id}` });
}
/** What was typed in a number field, or null for empty text or not a number (`Number('')` is 0). */
function typed(e: Event): number | null {
  const raw = (e.target as HTMLInputElement).value;
  const v = Number(raw);
  return raw.trim() === '' || !Number.isFinite(v) ? null : v;
}
/**
 * A typed count: empty or not a number leaves the count as it was. The field then shows the
 * count, also when what was typed is held at a limit the count already has (nothing redraws it).
 */
function typeCount(e: Event) {
  const v = typed(e);
  if (v !== null) setCount(v);
  (e.target as HTMLInputElement).value = String(copiesOf(session.catalog, latest()));
}
const spreadOf = (p: PortDef) => props.node.spread?.[p.id];
/** The node as the patch has it right after a commit (the prop catches up on the next render). */
const latest = () => session.doc.value.nodes[props.node.id] ?? props.node;
/** The node as the Sound view shows it: inside a part, a knob that is one of its parameters has the value of the use we came through, which is what plays. */
const shown = computed(
  () => partView(session.doc.value, session.partPath.value).nodes[props.node.id] ?? props.node,
);
const base = (p: PortDef) => Number(shown.value.values[p.id] ?? p.default ?? 0);
function setSpread(p: PortDef, spread: Spread | null, gesture?: string) {
  commit([{ op: 'setSpread', node: props.node.id, port: p.id, spread }], {
    gesture,
    label: `Spread ${props.node.id}.${p.id}`,
  });
}
function setKind(p: PortDef, kind: SpreadKind | 'same') {
  panel.value = null;
  if (kind === (spreadOf(p)?.kind ?? 'same')) return;
  if (kind === 'same') {
    setSpread(p, null);
    return;
  }
  const old = spreadOf(p);
  const next: Spread = { ...old, kind };
  if ((kind === 'range' || kind === 'random') && !next.amount)
    next.amount = p.scale === 'log' ? 0.5 : spreadReach(p) / 8;
  if (kind === 'each' && !next.values?.length)
    next.values = values(p, old ?? { kind: 'range', amount: 0 });
  setSpread(p, next);
}
/** Slider span for the amount: up to 4 octaves on a frequency knob, half the knob's range elsewhere. */
const amountMax = (p: PortDef) => (p.scale === 'log' ? 4 : spreadReach(p) / 2);
const amountStep = (p: PortDef) => amountMax(p) / 200;
function setAmount(p: PortDef, value: number, gesture?: string) {
  const old = spreadOf(p);
  if (!old || !Number.isFinite(value)) return;
  setSpread(p, { ...old, amount: Number(value.toPrecision(4)) }, gesture);
}
/** A typed amount: empty or not a number leaves it as it was, and the field shows the amount. */
function typeAmount(p: PortDef, e: Event) {
  const v = typed(e);
  if (v !== null) setAmount(p, v);
  (e.target as HTMLInputElement).value = String(latest().spread?.[p.id]?.amount ?? 0);
}
function reroll(p: PortDef) {
  const old = spreadOf(p);
  if (old) setSpread(p, { ...old, seed: ((old.seed ?? 1) * 7919 + 13) % 2147483647 });
}
/** Preview the first copy of each enclosing stacked use, as the Sound view does. */
const outerCopies = computed(() =>
  session.partPath.value.flatMap(id =>
    copiesOf(session.catalog, session.doc.value.nodes[id]) > 1 ? [0] : [],
  ),
);
/** The value each copy takes. */
function values(p: PortDef, spread: Spread | undefined = spreadOf(p)): number[] {
  return Array.from({ length: count.value }, (_, k) =>
    spread ? spreadValue(base(p), spread, k, count.value, p, [...outerCopies.value, k]) : base(p),
  );
}
const lo = (p: PortDef) => p.uiMin ?? p.min ?? 0,
  hi = (p: PortDef) => p.uiMax ?? p.max ?? 1;
const logScale = (p: PortDef) => p.scale === 'log' && lo(p) > 0 && hi(p) > 0 && lo(p) !== hi(p);
/** A value as a bar height in 0..1 of the knob's range (log on a frequency knob). */
function height(p: PortDef, v: number) {
  const a = lo(p),
    b = hi(p);
  const u = logScale(p)
    ? Math.log(Math.max(v, Math.min(a, b)) / a) / Math.log(b / a)
    : (v - a) / (b - a || 1);
  return Math.min(1, Math.max(0.02, u));
}
function fromHeight(p: PortDef, u: number) {
  const a = lo(p),
    b = hi(p),
    t = Math.min(1, Math.max(0, u));
  return Number((logScale(p) ? a * (b / a) ** t : a + (b - a) * t).toPrecision(4));
}
/** Drag across the bars to give each copy its own value (turns the spread into "each own"). */
function drawBars(p: PortDef, e: PointerEvent) {
  if (e.button !== 0) return;
  const el = e.currentTarget as SVGSVGElement;
  el.setPointerCapture(e.pointerId);
  const gesture = `bars-${props.node.id}-${p.id}-${Date.now()}`;
  const current = values(p);
  // Where the bars were when the drawing began (the panel may reflow under the pointer as the spread changes kind).
  const r = el.getBoundingClientRect();
  const paint = (m: PointerEvent) => {
    if (m.pointerId !== e.pointerId) return;
    if (!(m.buttons & 1)) return up(m);
    const k = Math.min(
      count.value - 1,
      Math.max(0, Math.floor(((m.clientX - r.left) / r.width) * count.value)),
    );
    current[k] = fromHeight(p, 1 - (m.clientY - r.top) / r.height);
    setSpread(p, { ...spreadOf(p), kind: 'each', values: [...current] }, gesture);
  };
  const up = (m: PointerEvent) => {
    if (m.pointerId !== e.pointerId) return;
    el.removeEventListener('pointermove', paint);
    el.removeEventListener('pointerup', up);
    el.removeEventListener('pointercancel', up);
    el.removeEventListener('lostpointercapture', up);
  };
  el.addEventListener('pointermove', paint);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  el.addEventListener('lostpointercapture', up);
  paint(e);
}
const previews = computed(() =>
  count.value > 1 && open.value
    ? knobs.value.map(p => ({ p, spread: spreadOf(p), bars: spreadOf(p) ? values(p) : [] }))
    : [],
);
const fmt = (v: number) => {
  const a = Math.abs(v);
  return a >= 1000
    ? `${(v / 1000).toFixed(2)}k`
    : a >= 100
      ? v.toFixed(0)
      : a >= 10
        ? v.toFixed(1)
        : v.toFixed(a >= 1 ? 2 : 3);
};
</script>

<template>
  <div ref="section" class="section copies" data-testid="stack-section" :key="node.id">
    <div class="head">
      <button
        type="button"
        class="toggle"
        data-testid="stack-toggle"
        :aria-expanded="open"
        @click="
          open = !open;
          panel = null;
        "
      >
        Copies <span v-if="!open">×{{ count }}</span>
      </button>
      <template v-if="open">
        <button
          class="help"
          data-testid="stack-help"
          aria-label="About copies"
          title="About copies"
          :aria-expanded="panel === 'help'"
          @click="togglePanel('help')"
        >
          <svg
            viewBox="0 0 16 16"
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            stroke-width="1.4"
            aria-hidden="true"
          >
            <circle cx="8" cy="8" r="6.5" />
            <path d="M6 6a2 2 0 0 1 4 0c0 1.6-2 1.6-2 3" stroke-linecap="round" />
            <circle cx="8" cy="11.4" r=".85" fill="currentColor" stroke="none" />
          </svg>
        </button>
        <button
          class="cost as-written"
          data-testid="stack-cost"
          :aria-expanded="panel === 'cost'"
          :aria-label="`Estimated load: ${formatCpu(mine)}`"
          :title="`Estimated load: ${formatCpu(mine)}`"
          @click="togglePanel('cost')"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 18 18"
            fill="none"
            stroke="currentColor"
            stroke-width="1.4"
            aria-hidden="true"
          >
            <rect x="3.5" y="3.5" width="11" height="11" rx="1.4" />
            <rect x="7" y="7" width="4" height="4" />
            <path d="M6 1v2m6-2v2M6 15v2m6-2v2M1 6h2m-2 6h2M15 6h2m-2 6h2" />
          </svg>
          <span>{{ formatCpu(mine).replace(' CPU', '').replace(' ', '') }}</span>
        </button>
        <div class="stepper">
          <button
            data-testid="stack-minus"
            aria-label="One fewer copy"
            :disabled="count <= 1"
            @click="setCount(count - 1)"
          >
            −
          </button>
          <label
            ><span aria-hidden="true">×</span>
            <input
              type="number"
              min="1"
              :max="MAX_COUNT"
              step="1"
              v-draft="[node.id, count]"
              aria-label="Count"
              data-testid="stack-count"
              @change="typeCount"
            />
          </label>
          <button
            data-testid="stack-plus"
            aria-label="One more copy"
            :disabled="count >= MAX_COUNT"
            @click="setCount(count + 1)"
          >
            +
          </button>
          <button
            ref="presets"
            class="presets"
            data-testid="stack-presets"
            aria-label="Copy count presets"
            title="Copy count presets"
            :aria-expanded="panel === 'presets'"
            @click="togglePanel('presets')"
          >
            <svg
              width="12"
              height="12"
              viewBox="0 0 12 12"
              stroke="currentColor"
              fill="none"
              aria-hidden="true"
            >
              <path d="M2 4l4 4 4-4" stroke-width="1.5" />
            </svg>
          </button>
        </div>
      </template>
    </div>
    <template v-if="open">
      <div
        v-if="panel === 'presets'"
        class="quick"
        role="group"
        aria-label="Copy count presets"
        data-stack-options
        @keydown.esc.prevent.stop="
          panel = null;
          presets?.focus();
        "
      >
        <button
          v-for="n in QUICK"
          :key="n"
          :aria-pressed="count === n"
          :data-count="n"
          @click="usePreset(n)"
        >
          {{ n }}
        </button>
      </div>
      <div v-if="panel === 'help'" data-stack-options class="field-hint">
        Run copies of this module in parallel. A thick cable carries one signal per copy. A single
        audio input sums them and scales the result by 1/√N. Use Splay to spread them across the
        stereo field.
        <p>
          Choose a spread beside a parameter, or choose Draw and drag across the bars to set each
          copy.
        </p>
      </div>
      <div
        v-if="panel === 'cost'"
        class="field-hint load"
        data-stack-options
        data-testid="stack-cost-details"
      >
        <strong>Estimated CPU</strong>
        <div>
          This module <span>{{ formatCpu(mine) }}</span>
        </div>
        <div>
          Whole patch <span>{{ formatCpu(cost.cpu) }}</span>
        </div>
      </div>
      <div v-if="count > 1 && !knobs.length" class="muted no-knobs">
        No knobs here can differ between copies.
      </div>
      <div v-for="{ p, spread, bars } in previews" :key="p.id" class="spread" :data-spread="p.id">
        <SpreadPicker
          :port="p"
          :connected="connected.has(p.id)"
          :kind="spread?.kind ?? 'same'"
          :open="panel === 'spread:' + p.id"
          @toggle="togglePanel(`spread:${p.id}`)"
          @choose="setKind(p, $event)"
        />
        <template v-if="spread">
          <svg
            class="bars nodrag"
            viewBox="0 0 100 24"
            preserveAspectRatio="none"
            :data-bars="p.id"
            @pointerdown="drawBars(p, $event)"
          >
            <title
              v-text="
                `${bars.map((v, k) => `${k + 1}: ${fmt(v)}${p.unit ? ' ' + p.unit : ''}`).join('\n')} (drag to give each copy its own value)`
              "
            />
            <rect
              v-for="(v, k) in bars"
              :key="k"
              :x="((k + 0.06) * 100) / count"
              :width="88 / count"
              :y="24 * (1 - height(p, v))"
              :height="24 * height(p, v)"
            />
          </svg>
          <div class="ends muted">
            <span>{{ fmt(bars[0]!) }}</span>
            <small
              v-if="connected.has(p.id)"
              :title="`Preview at ${fmt(base(p))} ${p.unit ?? ''}. The cable supplies the live signal.`"
              >Preview</small
            >
            <span>{{ fmt(bars.at(-1)!) }} {{ p.unit }}</span>
          </div>
          <div v-if="spread.kind === 'range' || spread.kind === 'random'" class="amount">
            <button
              v-if="spread.kind === 'random'"
              title="Other random values"
              :aria-label="`Reroll ${p.label ?? p.id}`"
              :data-reroll="p.id"
              @click="reroll(p)"
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                stroke-width="1.5"
                aria-hidden="true"
              >
                <path
                  d="M1 4h2c4 0 6 8 10 8h2m-3-3 3 3-3 3M1 12h2q1.6 0 3.5-2.5M9.5 6.5Q11 4 13 4h2m-3-3 3 3-3 3"
                />
              </svg>
            </button>
            <input
              type="range"
              min="0"
              :max="amountMax(p)"
              :step="amountStep(p)"
              :aria-label="`${p.label ?? p.id} spread amount`"
              :value="Math.abs(spread.amount ?? 0)"
              :data-spread-amount="p.id"
              @input="
                setAmount(
                  p,
                  Number(($event.target as HTMLInputElement).value),
                  `amount-${node.id}-${p.id}`,
                )
              "
            />
            <label
              >±
              <input
                type="number"
                class="num"
                step="any"
                v-draft="[node.id, spread.amount ?? 0]"
                :aria-label="`${p.label ?? p.id} spread in ${spreadUnit(p) || 'units'}`"
                @change="typeAmount(p, $event)"
              />
              {{ spreadUnit(p) }}</label
            >
          </div>
        </template>
      </div>
    </template>
  </div>
</template>

<style scoped>
.inspector .copies {
  padding-block: 6px;
  container-type: inline-size;
}
.head,
.stepper,
.stepper label,
.amount,
.amount label {
  display: flex;
  align-items: center;
}
.head {
  gap: 2px;
  min-height: 26px;
}
.copies button {
  min-width: 0;
  display: inline-flex;
  justify-content: center;
  align-items: center;
  border: 0;
  padding: 0;
  min-height: 26px;
  background: transparent;
  clip-path: none;
}
.copies button:hover:not(:disabled) {
  background: var(--app-field);
}
.head .toggle {
  font-weight: 600;
  gap: 8px;
}
.toggle[aria-expanded='false'] {
  width: 100%;
  justify-content: flex-start;
}
.toggle > span {
  margin-left: auto;
  color: var(--text-muted);
  font-weight: 400;
}
.toggle::before {
  content: '';
  width: 6px;
  height: 6px;
  border-right: 1.5px solid var(--text-muted);
  border-bottom: 1.5px solid var(--text-muted);
  transform: rotate(-45deg);
}
.toggle[aria-expanded='true']::before {
  transform: translateY(-2px) rotate(45deg);
}
.help,
.cost {
  color: var(--text-muted);
  gap: 4px;
}
.head .help {
  width: 22px;
}
.head .cost {
  margin-left: auto;
  font-size: 11px;
  white-space: nowrap;
  padding-inline: 3px;
  margin-right: 4px;
}
.head .help[aria-expanded='true'],
.head .cost[aria-expanded='true'] {
  color: var(--accent-text);
  background: var(--app-field);
}
.stepper {
  flex: none;
  background: var(--field-fill);
  border-radius: var(--radius-control);
  border: var(--field-line);
}
.stepper button {
  width: 23px;
  font-size: 15px;
}
.stepper .presets {
  width: 21px;
  border-left: 1px solid var(--line-subtle);
}
.presets[aria-expanded='true'] svg {
  transform: rotate(180deg);
}
.stepper button:hover:not(:disabled) {
  color: var(--accent-text);
  background: var(--app-chrome);
}
.stepper label {
  color: var(--text-muted);
  font-size: 12px;
}
.stepper input[type='number'] {
  border: none;
  padding: 0;
  background: none;
  text-align: center;
  width: 3.6ch;
  font-size: 13px;
  font-weight: 600;
  appearance: textfield;
}
.stepper input::-webkit-inner-spin-button,
.amount .num::-webkit-inner-spin-button {
  appearance: none;
}
@container (max-width:245px) {
  .head .cost {
    margin-right: 1px;
  }
  .cost span {
    display: none;
  }
}
.quick {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 3px;
  margin-block: 7px;
}
.quick button {
  background: var(--app-field);
}
.quick button[aria-pressed='true'] {
  color: var(--text-on-accent);
  background: var(--accent);
}
.quick button:hover {
  box-shadow: inset 0 0 0 1px var(--accent-text);
}
.field-hint p {
  margin: 6px 0 0;
}
.load div,
.ends {
  display: flex;
  justify-content: space-between;
  gap: 4px;
}
.load div {
  margin-top: 3px;
}
.no-knobs {
  margin: 7px 0;
  font-size: 12px;
}
.spread {
  margin: 7px 0 4px;
}
.spread + .spread {
  padding-top: 6px;
  border-top: 1px solid var(--line-subtle);
}
.bars {
  display: block;
  width: 100%;
  height: 54px;
  margin-top: 7px;
  background: var(--app-field);
  border-radius: var(--radius-control);
  cursor: crosshair;
  touch-action: none;
}
.bars rect {
  fill: color-mix(in srgb, var(--accent) 72%, var(--app-field));
}
.ends {
  font-size: 11px;
  line-height: 17px;
}
.ends small {
  font-size: inherit;
}
.amount {
  gap: 5px;
  margin-top: 4px;
}
.amount button {
  flex: none;
  color: var(--accent-text);
  width: 24px;
}
.amount input[type='range'] {
  min-width: 0;
  flex: 1;
}
.amount label {
  font-size: 12px;
  color: var(--text-muted);
  gap: 3px;
}
.amount input.num {
  width: 60px;
  padding: 2px 4px;
  text-align: right;
  appearance: textfield;
}
</style>
