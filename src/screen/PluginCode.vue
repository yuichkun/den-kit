<script setup lang="ts">
// A code part: a part of the work's screen project (src/parts/<name>.ts), shown
// in its own frame from the address the host gives it (the work's own origin).
// den-kit and the part's page talk by postMessage only (the other side is
// pod-template/src/kit/runtime.ts): den-kit sends the part its settings, the look,
// its size, pixel ratio and whether the plugin plays, and every frame the sound and the
// controls' values; the part sends back the controls it moves (one drag, or one
// burst of moves, is one ⌘Z step, as with a canvas), its errors and console lines
// (the AI reads them), and a picture of itself when den-kit looks at the plugin. A
// broken part shows its error in its box; the rest of the plugin keeps playing. The frame runs scripts
// on its own origin and nothing more (no popups, forms or leaving the frame), and
// may use only the devices the person allowed for this work. Messages count only
// from that frame's window and origin. Keys also require both the page and that
// frame to have keyboard focus.
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { typeOfPath } from '../work/files.ts';
import { cutText } from '../work/text.ts';
import { COLOR_TOKENS, FONT_TOKENS, isAssetPath, tokenVar, type CodeElement } from '../work/ui.ts';
import type { PartAsset } from './part-assets.ts';
import { toUnit } from './format.ts';
import { missingPartError, SCREEN_ERROR_LIMIT } from './diagnostics.ts';
import { PIXEL_RATIO } from './pixel-ratio.ts';
import { TAP } from './meters.ts';
import { CODE_FRAMES, POD, WORK_FONTS, codePictureLimit, readCodePicture } from './code-frames.ts';
import { fontCss, Inliner } from './inline-assets.ts';
import type { AssetUrl } from './css.ts';
import type { WidgetSpec } from './spec.ts';

const props = defineProps<{
  element: CodeElement;
  controls: Record<string, WidgetSpec>;
  url: AssetUrl;
  /** The plugin plays: the part may take the mouse. */ play?: boolean;
  /** A look at the plugin (start screen, the AI's look): shown only if the pod is up already. */ preview?: boolean;
  /** The devices the person allowed this work's code parts (permission policy names: microphone, midi, …). */
  devices?: readonly string[];
}>();
/** The frame's permission policy: the allowed devices for its own origin, nothing else. */
const allow = computed(() =>
  (props.devices ?? pod?.devices?.value ?? []).map(d => `${d} 'src'`).join('; '),
);
const emit = defineEmits<{
  (e: 'set', id: string, values: Record<string, number | boolean>, gesture: string): void;
}>();
const pod = inject(POD, null);
const tap = inject(TAP, null);
const pixelRatio = inject(PIXEL_RATIO)!;
const workFonts = inject(WORK_FONTS, null);
// A family stays installed in this frame until its file changes or the frame reloads.
const sentFonts = new Map<string, string | undefined>();
let lookRevision = 0;
// A different frame or page can be active by the time an asset has been read.
let loadRevision = 0;
let needsInit = false;
let acceptsFonts = false;
let acceptsAssets = false;
let wantsDurations = false;
const box = ref<HTMLElement | null>(null);
const frame = ref<HTMLIFrameElement | null>(null);
type State = 'off' | 'waiting' | 'loading' | 'ready' | 'missing' | 'error';
const state = ref<State>(pod?.available ? 'waiting' : 'off');
const error = ref<string | null>(null);
const interactive = ref(true);
/** Bumped to load the page again. */
const generation = ref(0);
let hello = 0,
  changedAt = 0,
  reloadTimer: ReturnType<typeof setTimeout> | null = null,
  missingTimer: ReturnType<typeof setTimeout> | null = null,
  missingLooks = 0;
/** A saved build may still be waiting for the new part. Limit how often we look again. */
const MISSING_LOOKS = 5;
let raf = 0,
  lookAt = 0,
  look: Record<string, string> = {},
  acked = 0,
  pictures = 0;
const waits = new Map<number, (png: unknown) => void>();

const baseUrl = computed(() => pod?.baseUrl.value ?? null);
const origin = computed(() => {
  try {
    return baseUrl.value ? new URL(baseUrl.value).origin : null;
  } catch {
    return null;
  }
});
const src = computed(() => {
  if (!baseUrl.value) return null;
  const u = new URL(baseUrl.value);
  u.searchParams.set('part', props.element.part);
  u.searchParams.set('el', props.element.id);
  u.searchParams.set('host', location.origin);
  if (generation.value) u.searchParams.set('r', String(generation.value));
  return u.href;
});
const message = computed(() => {
  if (state.value === 'off')
    return `Code part "${props.element.part}": no pod (${pod?.status.value.message ?? 'not available'}).`;
  if (state.value === 'waiting')
    return `Code part "${props.element.part}": ${pod?.status.value.message || 'waiting for the pod…'}`;
  if (state.value === 'loading') return '';
  return error.value ?? '';
});

function post(message: Record<string, unknown>, transfer: Transferable[] = []) {
  const w = frame.value?.contentWindow;
  // Until the part's page says hello, the frame may still hold a blank page of another origin: nothing to send it yet.
  if (w && origin.value && hello) w.postMessage({ denkit: 1, ...message }, origin.value, transfer);
}
/** The controls as they are now (values, positions 0..1, ranges). */
function controls() {
  const values: Record<string, number | boolean | { x: number; y: number }> = {},
    norms: Record<string, number> = {},
    ranges: Record<string, { min: number; max: number; log: boolean; unit: string }> = {};
  for (const c of Object.values(props.controls)) {
    if (c.type === 'ui.xy') {
      values[c.id] = { x: Number(c.values.x ?? 0.5), y: Number(c.values.y ?? 0.5) };
      norms[c.id] = Number(c.values.x ?? 0.5);
      ranges[c.id] = { min: 0, max: 1, log: false, unit: '' };
      continue;
    }
    const v = c.values.value;
    if (v === undefined) continue;
    values[c.id] = v;
    const min = Number(c.config.min ?? 0),
      max = Number(c.config.max ?? 1),
      log = c.config.scale === 'log';
    ranges[c.id] = { min, max, log, unit: String(c.config.unit ?? '') };
    norms[c.id] = typeof v === 'boolean' ? (v ? 1 : 0) : toUnit(v, min, max, log);
  }
  return { values, norms, ranges };
}
function readLook(): Record<string, string> {
  if (!box.value) return look;
  const cs = getComputedStyle(box.value);
  return Object.fromEntries(
    [...COLOR_TOKENS, ...FONT_TOKENS].map(t => [t, cs.getPropertyValue(tokenVar(t)).trim()]),
  );
}
async function sendLook(next = readLook()) {
  const revision = ++lookRevision;
  look = next;
  const files = workFonts?.value ?? {};
  const families = new Set(
    FONT_TOKENS.flatMap(t =>
      (next[t] ?? '').split(',').map(f =>
        f
          .trim()
          .replace(/^["']|["']$/g, '')
          .toLowerCase(),
      ),
    ),
  );
  const changed = acceptsFonts
    ? [...families].filter(f => !sentFonts.has(f) || sentFonts.get(f) !== files[f])
    : [];
  const inliner = new Inliner();
  const styles = await Promise.all(
    changed.map(
      async family => [family, await fontCss(new Set([family]), inliner, files)] as const,
    ),
  );
  if (revision !== lookRevision || !hello || (needsInit && pod?.loadingAssets?.value.size)) return;
  for (const family of changed) sentFonts.set(family, files[family]);
  const message = { look: next, fontStyles: Object.fromEntries(styles) };
  if (needsInit) {
    post({
      type: 'init',
      props: props.element.props,
      size: size(),
      pixelRatio: pixelRatio.value,
      mode: mode(),
      ...controls(),
      assets: acceptsAssets
        ? Array.from(pod?.assets?.value.values() ?? [], entry => entry.info)
        : undefined,
      ...message,
    });
    needsInit = false;
  } else post({ type: 'look', ...message });
}
const size = () => ({ width: props.element.rect.w, height: props.element.rect.h });
const mode = () => (props.play ? 'play' : 'edit');
function report(patch: Parameters<NonNullable<typeof pod>['report']>[1]) {
  if (!props.preview) pod?.report(props.element.id, { part: props.element.part, ...patch });
}

// Each client gets its snapshot before mount, followed by deltas. Only
// measure sounds if a part actually asks for audio metadata.
function measure(assets: Iterable<PartAsset>) {
  const revision = loadRevision;
  for (const entry of assets) {
    if (!entry.duration) continue;
    const { path } = entry.info;
    void entry.duration().then(duration => {
      if (duration !== null && revision === loadRevision && pod?.assets?.value.get(path) === entry)
        post({ type: 'duration', path, duration });
    });
  }
}

if (pod?.loadingAssets)
  watch(pod.loadingAssets, loading => {
    if (!loading.size && needsInit && hello) void sendLook();
  });

if (pod?.assets)
  watch(pod.assets, (assets, before) => {
    if (!hello || needsInit) return;
    if (!acceptsAssets) {
      // A saved kit without change notifications caches its URLs until reload.
      generation.value++;
      return;
    }
    const changed = [...assets.values()].filter(entry => before.get(entry.info.path) !== entry);
    const removed = [...before.keys()].filter(path => !assets.has(path));
    post({ type: 'assets', changed: changed.map(entry => entry.info), removed });
    if (wantsDurations) measure(changed);
  });

function onMessage(e: MessageEvent) {
  if (!frame.value || e.source !== frame.value.contentWindow || e.origin !== origin.value) return;
  const m = e.data as Record<string, unknown> & { denkit?: number; type?: string };
  if (!m || m.denkit !== 1) return;
  switch (m.type) {
    case 'hello': {
      loadRevision++;
      hello = Date.now();
      acked = 0;
      interactive.value = m.interactive !== false;
      state.value = 'loading';
      error.value = null;
      report({
        state: 'loading',
        props: (m.props ?? {}) as Record<string, unknown>,
        interactive: interactive.value,
        error: undefined,
        at: hello,
      });
      sentFonts.clear();
      needsInit = true;
      acceptsFonts = m.lookFonts === true;
      acceptsAssets = m.assetList === true;
      wantsDurations = false;
      void sendLook();
      return;
    }
    case 'ready':
      missingLooks = 0;
      state.value = 'ready';
      error.value = null;
      report({ state: 'ready', error: undefined });
      return;
    case 'missing': {
      state.value = 'missing';
      error.value = missingPartError(props.element.part, m.parts);
      report({ state: 'missing', error: error.value });
      // The page may have loaded just before a new build was published.
      if (missingLooks < MISSING_LOOKS && !missingTimer) {
        missingLooks++;
        missingTimer = setTimeout(() => {
          missingTimer = null;
          if (state.value === 'missing' && src.value) generation.value++;
        }, 2000);
      }
      return;
    }
    case 'error': {
      const where =
        typeof m.stack === 'string'
          ? m.stack
              .split('\n')
              .find(l => /src\/|:\d+:\d+/.test(l))
              ?.trim()
          : undefined;
      error.value = cutText(
        `${String(m.message ?? 'Error')}${where ? `\n  at ${where.replace(/^at\s+/, '')}` : ''}`,
        SCREEN_ERROR_LIMIT,
      );
      state.value = 'error';
      report({ state: 'error', error: error.value, log: `error: ${error.value}` });
      return;
    }
    case 'log':
      report({ log: `${String(m.level ?? 'log')}: ${String(m.text ?? '')}`.slice(0, 2000) });
      return;
    case 'set': {
      const write = Number(m.write) || 0;
      acked = Math.max(acked, write);
      const id = String(m.id ?? '');
      if (!props.play || !props.controls[id]) return;
      const v = m.value as number | boolean | { x: number; y: number };
      const values: Record<string, number | boolean> =
        typeof v === 'object' && v
          ? { x: Number(v.x), y: Number(v.y) }
          : { value: v as number | boolean };
      emit('set', id, values, `code-${props.element.id}-${String(m.gesture ?? 'move')}`);
      return;
    }
    case 'picture': {
      const done = waits.get(Number(m.seq));
      if (done) {
        waits.delete(Number(m.seq));
        done(m.png);
      }
      return;
    }
    case 'key': {
      // Only the focused part in the active page can pass keys on to den-kit.
      if (props.preview || document.activeElement !== frame.value || !document.hasFocus()) return;
      const init: KeyboardEventInit = {
        key: String(m.key ?? ''),
        code: String(m.code ?? ''),
        metaKey: !!m.meta,
        ctrlKey: !!m.ctrl,
        shiftKey: !!m.shift,
        altKey: !!m.alt,
        repeat: !!m.repeat,
        bubbles: true,
        cancelable: true,
      };
      (box.value ?? window).dispatchEvent(
        new KeyboardEvent(m.kind === 'keyup' ? 'keyup' : 'keydown', init),
      );
      return;
    }
    case 'durations':
      if (acceptsAssets && !wantsDurations && pod?.assets) {
        wantsDurations = true;
        measure(pod.assets.value.values());
      }
      return;
    case 'asset': {
      const req = m.req,
        id = m.id;
      if (!isAssetPath(id)) {
        post({ type: 'asset', req, bytes: null });
        return;
      }
      const entry = pod?.assets?.value.get(id);
      if (pod?.assets && !entry?.info.available) {
        post({ type: 'asset', req, bytes: null });
        return;
      }
      // Served from the part's own origin, so ordinary loaders work with it; otherwise its bytes.
      const own = pod?.fileUrl?.(id);
      if (own) {
        post({ type: 'asset', req, url: own });
        return;
      }
      const text = pod?.fileText?.(id);
      if (text != null) {
        const bytes = new TextEncoder().encode(text).buffer;
        post({ type: 'asset', req, bytes, mime: `${typeOfPath(id).type};charset=utf-8` }, [bytes]);
        return;
      }
      const url = entry?.url ?? props.url(id);
      if (!url) {
        post({ type: 'asset', req, bytes: null });
        return;
      }
      const revision = loadRevision;
      const current = () => revision === loadRevision && pod?.assets?.value.get(id) === entry;
      void fetch(url)
        .then(async r => {
          if (!r.ok) throw new Error('Missing asset');
          const bytes = await r.arrayBuffer();
          if (!current()) return;
          post(
            {
              type: 'asset',
              req,
              bytes,
              mime: entry?.info.mime ?? r.headers.get('content-type') ?? '',
            },
            [bytes],
          );
        })
        .catch(() => {
          if (current()) post({ type: 'asset', req, bytes: null });
        });
      return;
    }
  }
}

/** Ask for a picture at the part's current size. Late or oversized replies leave it out. */
function picture(): Promise<string | null> {
  if (state.value !== 'ready') return Promise.resolve(null);
  const seq = ++pictures;
  const limit = codePictureLimit(size());
  return new Promise(resolve => {
    waits.set(seq, png => resolve(readCodePicture(png, limit)));
    post({ type: 'picture', seq });
    setTimeout(() => {
      if (waits.delete(seq)) resolve(null);
    }, 4000);
  });
}

function tick(t: number) {
  raf = requestAnimationFrame(tick);
  if (state.value !== 'ready' && state.value !== 'loading') return;
  if (t - lookAt > 500) {
    lookAt = t;
    const next = readLook();
    if (JSON.stringify(next) !== JSON.stringify(look)) {
      void sendLook(next);
    }
  }
  const wave = new Float32Array(256),
    spectrum = new Float32Array(64);
  const m = tap?.read(wave, spectrum) ?? { level: 0, peak: 0 };
  const c = controls();
  post(
    {
      type: 'frame',
      t: t / 1000,
      level: m.level,
      peak: m.peak,
      wave,
      spectrum,
      values: c.values,
      norms: c.norms,
      acked,
    },
    [wave.buffer, spectrum.buffer],
  );
}

// A retired page may still have messages in flight. Give each publication
// its own window even when the build or permissions change on the same origin.
watch(
  frame,
  (f, _, onCleanup) => {
    if (!f || !src.value) {
      state.value = pod?.status.value.unavailable ? 'off' : 'waiting';
      return;
    }
    state.value = 'loading';
    error.value = null;
    report({ state: 'loading', error: undefined });
    // Only the editor's frames need the work origin's storage partition.
    if (pod?.framePolicy) f.setAttribute('csp', pod.framePolicy(origin.value!));
    else f.setAttribute('credentialless', '');
    CODE_FRAMES.set(f, picture);
    f.src = src.value;
    onCleanup(() => {
      CODE_FRAMES.delete(f);
      hello = 0;
      loadRevision++;
      lookRevision++;
      for (const done of waits.values()) done(null);
      waits.clear();
    });
  },
  { flush: 'post' },
);

onMounted(() => {
  window.addEventListener('message', onMessage);
  raf = requestAnimationFrame(tick);
  if (!src.value && pod?.available && !props.preview) pod.ensure().catch(() => undefined);
});
onBeforeUnmount(() => {
  cancelAnimationFrame(raf);
  window.removeEventListener('message', onMessage);
  if (reloadTimer) clearTimeout(reloadTimer);
  if (missingTimer) clearTimeout(missingTimer);
});
watch(pixelRatio, value => post({ type: 'pixelRatio', pixelRatio: value }));
if (workFonts)
  watch(
    () => JSON.stringify(workFonts.value),
    () => {
      if (hello) void sendLook();
    },
  );
watch(
  () => pod?.status.value.unavailable,
  unavailable => {
    if (!baseUrl.value && state.value !== 'off') state.value = unavailable ? 'off' : 'waiting';
  },
);
watch(
  () => JSON.stringify(props.element.props),
  () => post({ type: 'props', props: props.element.props }),
);
watch(
  () => [props.element.rect.w, props.element.rect.h],
  () => post({ type: 'size', size: size() }),
);
watch(
  () => props.play,
  () => post({ type: 'mode', mode: mode() }),
);
watch(
  () => JSON.stringify(controls().ranges),
  () => post({ type: 'controls', ranges: controls().ranges }),
);
// If the frame has not announced itself since the host published the build, reload it.
watch(
  () => pod?.reloads.value,
  () => {
    changedAt = Date.now();
    // A missing part may be among the changed files: look for it again.
    missingLooks = 0;
    if (reloadTimer) clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      reloadTimer = null;
      if ((hello < changedAt || state.value === 'missing') && src.value) {
        generation.value++;
      }
    }, 2500);
  },
);
watch(
  () => props.element.part,
  () => {
    missingLooks = 0;
  },
);
defineExpose({ state, error });
</script>

<template>
  <div
    ref="box"
    class="code-box"
    :class="{ live: play && interactive && state === 'ready' }"
    data-code-part
    :data-code-state="state"
    :data-code-error="state === 'error' || state === 'missing' ? (error ?? undefined) : undefined"
  >
    <iframe
      v-if="src"
      :key="src"
      ref="frame"
      class="page"
      title="code part"
      sandbox="allow-scripts allow-same-origin"
      :allow="allow"
      :class="{ shown: state === 'ready' || state === 'loading' }"
    />
    <div v-if="message" class="status" :class="state" data-testid="code-status">{{ message }}</div>
  </div>
</template>

<style scoped>
.code-box {
  position: absolute;
  inset: 0;
}
.page {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border: 0;
  background: transparent;
  color-scheme: normal;
  pointer-events: none;
  visibility: hidden;
}
.page.shown {
  visibility: visible;
}
/* Only a part that takes the mouse catches it, and only while the plugin plays; otherwise the controls under it play. */
.code-box.live,
.code-box.live .page {
  pointer-events: auto;
}
.status {
  position: absolute;
  left: 4px;
  right: 4px;
  bottom: 4px;
  padding: 3px 6px;
  border-radius: 4px;
  background: #222c;
  color: #ddd;
  font:
    11px/1.3 ui-monospace,
    Menlo,
    monospace;
  white-space: pre-wrap;
  max-height: 70%;
  overflow: hidden;
}
.status.error,
.status.missing {
  background: #300c;
  color: #ffb3b3;
}
</style>
