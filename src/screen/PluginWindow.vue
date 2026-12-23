<script setup lang="ts">
// The plugin window scales and centres the panel at its design aspect ratio.
// It draws the background, widgets and decorations in stack order. The look's CSS
// is scoped to the panel and its contents. The window contains what they paint,
// wherever they position it. Widget changes and notes go out as events.
// In Edit, UIView draws the backdrop behind the panel and the edit layers
// over each item (`cell`) and the panel (`overlay`), and says what to do with an empty
// one (`empty`). The margin leaves room for handles.
// The panel sits in a box of its scaled size (`plugin-screen`) that holds the plugin screen
// and nothing else: what is drawn over the panel is beside that box, in the panel's own
// coordinates, so a video of the box alone shows the plugin screen as it is played.
import { computed, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from 'vue';
import { skinParams } from '../work/skins.ts';
import { lookCss } from '../work/ui.ts';
import { boxCss, fillCss, widgetVars, type AssetUrl } from './css.ts';
import { LEVEL, TAP, analyserTap, type Meters } from './meters.ts';
import { WORK_FONTS } from './code-frames.ts';
import { workFontUrls } from './inline-assets.ts';
import { usePanelVideo } from './panel-video.ts';
import { providePixelRatio } from './pixel-ratio.ts';
import type { PluginSpec, WidgetSpec } from './spec.ts';
import PluginElement from './PluginElement.vue';

const props = defineProps<{
  spec: PluginSpec;
  /** Notes held (the keyboard widget lights them). */
  held?: readonly number[];
  /** The analyser a scope or meter draws (probe channel, -1: the plugin's output). */
  analyser?: (probe: number) => AnalyserNode | null;
  /** Asset id → URL (pictures and fonts not loaded yet are left out). */
  assetUrls?: Readonly<Record<string, string>>;
  /** Keep out-of-bounds items visible while editing. */
  editing?: boolean;
  /** Temporary colour overrides on the panel while inspecting the palette. */
  previewColors?: Record<string, string>;
  /** A small look at the plugin (start screen): nothing reacts to the mouse. */
  preview?: boolean;
}>();
const emit = defineEmits<{
  /**
   * A control moved; `done` when the gesture ends (release, or a click that sets it at once). A canvas or code
   * part names its gesture (one press can move several controls) and itself (`by`, its element).
   */
  (
    e: 'change',
    widget: string,
    values: Record<string, number | boolean>,
    done: boolean,
    gesture?: string,
    by?: string,
  ): void;
  (e: 'note', note: number, on: boolean, velocity: number): void;
  /** A canvas on the plugin (`element`) has an error, or none once it draws (null). */
  (e: 'canvasStatus', element: string, error: string | null, line?: number): void;
}>();

const url: AssetUrl = id => props.assetUrls?.[id] ?? null;
provide(
  WORK_FONTS,
  computed(() => workFontUrls(props.spec.assets, url)),
);
const stage = ref<HTMLElement | null>(null);
const panel = ref<HTMLElement | null>(null);
const videoRatio = usePanelVideo(panel);
const box = ref({ w: 0, h: 0 });
const scale = computed(() => {
  const { w, h } = box.value;
  if (!w || !h) return 1;
  const margin = props.editing ? Math.min(24, w / 30, h / 30) : 0;
  return Math.min((w - 2 * margin) / props.spec.width, (h - 2 * margin) / props.spec.height);
});
/** Where the scaled panel is in the window. */
const placement = computed(() => ({
  left: `${(box.value.w - props.spec.width * scale.value) / 2}px`,
  top: `${(box.value.h - props.spec.height * scale.value) / 2}px`,
}));
/** The box the scaled panel fills. */
const screen = computed(() => ({
  ...placement.value,
  width: `${props.spec.width * scale.value}px`,
  height: `${props.spec.height * scale.value}px`,
}));
/** The panel at its design size, scaled. */
const scaled = computed(() => ({
  width: `${props.spec.width}px`,
  height: `${props.spec.height}px`,
  transform: `scale(${scale.value})`,
}));
defineExpose({ scale });
const scopeId = `p${Math.random().toString(36).slice(2, 9)}`;
const background = computed(() => props.spec.background.map(f => fillCss(f, url)).filter(Boolean));
const css = computed(() =>
  props.spec.css
    ? lookCss(props.spec.css, { root: `[data-plugin-root="${scopeId}"]`, prefix: scopeId }, url)
    : '',
);

const text = (w: WidgetSpec, key: string) => {
  const v = w.values[key] ?? w.config[key];
  return v === undefined ? '' : String(v);
};
/** The skin's parameters with defaults, pictures as URLs. */
function params(w: WidgetSpec): string {
  const { def, params } = skinParams(w.control, w.skin);
  const out: Record<string, unknown> = { ...params };
  for (const p of def.params)
    if (p.kind === 'asset')
      out[p.id] =
        typeof params[p.id] === 'string' && params[p.id] ? (url(params[p.id] as string) ?? '') : '';
  return JSON.stringify(out);
}
const cellStyle = (rect: { x: number; y: number; w: number; h: number }) => ({
  left: `${rect.x}px`,
  top: `${rect.y}px`,
  width: `${rect.w}px`,
  height: `${rect.h}px`,
});
function onWidget(w: WidgetSpec, e: Event, done: boolean) {
  const detail = (e as CustomEvent).detail;
  emit('change', w.id, w.type === 'ui.xy' ? { x: detail.x, y: detail.y } : { value: detail }, done);
}
function onNote(e: Event) {
  const d = (e as CustomEvent<{ note: number; on: boolean; velocity?: number }>).detail;
  emit('note', d.note, d.on, d.velocity ?? 100);
}

providePixelRatio(scale);
// The sound, for lamps and canvases.
const meters = shallowRef<Meters>({ level: 0, peak: 0 });
const tap = analyserTap(() => props.analyser?.(-1) ?? null);
provide(LEVEL, meters);
provide(TAP, tap);
const wave = new Float32Array(256),
  spectrum = new Float32Array(64);

let observer: ResizeObserver | null = null;
let raf = 0;
onMounted(() => {
  observer = new ResizeObserver(entries => {
    const r = entries[0]!.contentRect;
    box.value = { w: r.width, h: r.height };
  });
  if (stage.value) observer.observe(stage.value);
  // Scopes and meters draw themselves from the analyser they are given; lamps read the level.
  const tick = () => {
    for (const el of stage.value?.querySelectorAll<
      HTMLElement & { analyser?: AnalyserNode | null }
    >('dk-scope[data-probe]') ?? [])
      el.analyser = props.analyser?.(Number(el.dataset.probe)) ?? null;
    const m = tap.read(wave, spectrum);
    if (
      Math.abs(m.level - meters.value.level) > 0.002 ||
      Math.abs(m.peak - meters.value.peak) > 0.002
    )
      meters.value = m;
    raf = requestAnimationFrame(tick);
  };
  tick();
});
onBeforeUnmount(() => {
  observer?.disconnect();
  cancelAnimationFrame(raf);
});
// Another theme, look font or control text style resizes no control and may load no font, so the controls fit their
// text to it here.
watch(
  () => JSON.stringify([props.spec.vars, props.spec.widgets.map(w => w.style?.textStyle ?? null)]),
  () => {
    for (const el of stage.value?.querySelectorAll<HTMLElement & { fitText?: () => void }>(
      '[data-widget] > *',
    ) ?? [])
      el.fitText?.();
  },
  { flush: 'post' },
);
</script>

<template>
  <div
    ref="stage"
    class="plugin-window"
    :class="{ preview }"
    :style="{ ...spec.vars, background: editing ? undefined : 'var(--dk-bg)' }"
    data-testid="plugin-window"
  >
    <slot v-if="editing" name="backdrop" :inset="placement.top + ' ' + placement.left" />
    <div class="screen" :style="screen" data-testid="plugin-screen">
      <div
        ref="panel"
        class="panel"
        :class="{ clip: !editing }"
        :style="[scaled, previewColors, videoRatio ? { transform: 'none' } : null]"
        :data-plugin-root="scopeId"
        data-testid="panel"
        :data-scale="scale.toFixed(3)"
      >
        <div v-for="(f, i) in background" :key="`bg${i}`" class="fill" :style="f!" />
        <template v-for="item in spec.items" :key="item.id">
          <div
            v-if="item.kind === 'widget'"
            class="cell"
            :data-item="item.id"
            :data-widget="item.id"
            :style="{
              ...cellStyle(item.widget.rect!),
              ...boxCss(item.widget.style?.style),
              ...widgetVars(item.widget.style),
            }"
          >
            <div
              v-for="(f, i) in (item.widget.style?.style?.fill ?? [])
                .map(x => fillCss(x, url))
                .filter(Boolean)"
              :key="`f${i}`"
              class="fill"
              :style="f!"
            />
            <dk-knob
              v-if="item.widget.type === 'ui.knob'"
              :value="text(item.widget, 'value')"
              :min="text(item.widget, 'min')"
              :max="text(item.widget, 'max')"
              :scale="text(item.widget, 'scale')"
              :unit="text(item.widget, 'unit')"
              :label="item.widget.label"
              :default="text(item.widget, 'default')"
              :skin="item.widget.skin.name"
              :params="params(item.widget)"
              @input="onWidget(item.widget, $event, false)"
              @change="onWidget(item.widget, $event, true)"
            />
            <dk-slider
              v-else-if="item.widget.type === 'ui.slider'"
              :value="text(item.widget, 'value')"
              :min="text(item.widget, 'min')"
              :max="text(item.widget, 'max')"
              :scale="text(item.widget, 'scale')"
              :unit="text(item.widget, 'unit')"
              :label="item.widget.label"
              :default="text(item.widget, 'default')"
              :skin="item.widget.skin.name"
              :params="params(item.widget)"
              @input="onWidget(item.widget, $event, false)"
              @change="onWidget(item.widget, $event, true)"
            />
            <dk-toggle
              v-else-if="item.widget.type === 'ui.toggle' || item.widget.type === 'ui.button'"
              :value="text(item.widget, 'value')"
              :label="item.widget.label"
              :momentary="item.widget.type === 'ui.button' ? '' : undefined"
              :skin="item.widget.skin.name"
              :params="params(item.widget)"
              @input="onWidget(item.widget, $event, false)"
              @change="onWidget(item.widget, $event, true)"
            />
            <dk-xy
              v-else-if="item.widget.type === 'ui.xy'"
              :videoRatio.prop="videoRatio"
              :x="text(item.widget, 'x')"
              :y="text(item.widget, 'y')"
              :label="item.widget.label"
              :skin="item.widget.skin.name"
              :params="params(item.widget)"
              @input="onWidget(item.widget, $event, false)"
              @change="onWidget(item.widget, $event, true)"
            />
            <dk-keyboard
              v-else-if="item.widget.type === 'ui.keyboard'"
              :held="(held ?? []).join(',')"
              :skin="item.widget.skin.name"
              :params="params(item.widget)"
              @note="onNote"
            />
            <dk-scope
              v-else-if="item.widget.type === 'ui.scope' || item.widget.type === 'ui.meter'"
              :videoRatio.prop="videoRatio"
              :data-probe="item.widget.probe"
              :mode="item.widget.type === 'ui.meter' ? 'meter' : 'scope'"
              :label="item.widget.label"
              :skin="item.widget.skin.name"
              :params="params(item.widget)"
            />
            <slot name="cell" :item="item" :scale="scale" />
          </div>
          <div
            v-else
            class="cell"
            :data-item="item.id"
            :data-element="item.id"
            :style="cellStyle(item.element.rect)"
          >
            <PluginElement
              :element="item.element"
              :script-vars="previewColors ? spec.vars : undefined"
              :url="url"
              :controls="spec.controls"
              :editing="editing"
              :play="!editing && !preview"
              :preview="preview"
              @set="(id, values, gesture) => emit('change', id, values, false, gesture, item.id)"
              @canvas-status="(error, line) => emit('canvasStatus', item.id, error, line)"
            />
            <slot name="cell" :item="item" :scale="scale" />
          </div>
        </template>
        <component :is="'style'" v-if="css">{{ css }}</component>
      </div>
    </div>
    <div class="over" :class="{ clip: !editing }" :style="[placement, scaled, previewColors]">
      <slot v-if="!spec.items.length" name="empty" />
      <slot name="overlay" :scale="scale" />
    </div>
  </div>
</template>

<style scoped>
.plugin-window {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  contain: layout paint style;
}
.plugin-window.preview {
  pointer-events: none;
}
/* A stacking context of its own and no transform: a video can be of this box alone. */
.screen {
  position: absolute;
  isolation: isolate;
}
.panel,
.over {
  position: absolute;
  transform-origin: 0 0;
  color: var(--dk-fg);
  font-family: var(--dk-font);
}
/* Give each worker surface its own transform so HTML-in-Canvas also paints offset layers. */
.panel[drawable] :deep(canvas) {
  transform: translateZ(0);
}
.panel {
  background: var(--dk-bg);
}
/* Over the panel and through to it: what is drawn here takes the mouse only where it says so. */
.over {
  pointer-events: none;
}
.fill {
  position: absolute;
  inset: 0;
  pointer-events: none;
  border-radius: inherit;
}
.cell {
  position: absolute;
  box-sizing: border-box;
}
/* Decorations never catch the mouse: the controls under them still play (a canvas that handles the mouse takes it while playing). */
.cell[data-element] {
  pointer-events: none;
}
.panel.clip,
.over.clip {
  overflow: hidden;
}
</style>
