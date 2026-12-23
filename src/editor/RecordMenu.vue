<script setup lang="ts">
// The toolbar's Rec button: choosing what to record, starting, and stopping (src/editor/record). While the
// person chooses, a frame on the screen shows what a video will hold, with den-kit's mark where it will be.
import { computed, onBeforeUnmount, onMounted, ref, watch, watchEffect } from 'vue';
import { useSession } from './context.ts';
import { videoSize } from './record/format.ts';
import { MARK_MARGIN, drawMark, markReady, markScale, markSize } from './record/mark.ts';
import type { Target } from './record/recorder.ts';

const props = defineProps<{
  /** Whether the UI view is the one shown. */
  uiShown: boolean;
}>();
const emit = defineEmits<{
  /** A video of the plugin screen needs the UI view. */
  (e: 'showUi'): void;
}>();

const session = useSession();
const recorder = session.recorder;
const state = recorder.state;

const TILES: { target: Target; label: string; file: string }[] = [
  { target: 'audio', label: 'Audio', file: 'WAV' },
  { target: 'window', label: 'Window', file: 'MP4' },
  { target: 'ui', label: 'UI', file: 'MP4' },
];
/** Why each thing cannot be recorded here; null for what can. */
const cannot = computed<Record<Target, string | null>>(() => {
  const window = session.feature('recordWindow');
  const ui = session.feature('recordUI');
  return {
    audio: null,
    window: window.is === 'unavailable' ? window.says.reason : null,
    ui: ui.is === 'unavailable' ? ui.says.reason : null,
  };
});
const reasons = computed(() => [
  ...new Set([cannot.value.window, cannot.value.ui].filter(why => why !== null)),
]);
/** What says that the mark stays on, where the person's account may not leave it off. */
const markStays = computed(() => {
  const unmarked = session.feature('recordUnmarked');
  return unmarked.is === 'unavailable' ? unmarked.says.reason : null;
});

const displayKey = 'den-kit:record-ui-display';
function savedFullScreen() {
  try {
    return localStorage.getItem(displayKey) !== 'window';
  } catch {
    return true;
  }
}
const fullScreen = ref(savedFullScreen());
const canExpand = document.fullscreenEnabled;
watch(fullScreen, checked => {
  try {
    localStorage.setItem(displayKey, checked ? 'fullscreen' : 'window');
  } catch {
    /* Keep the choice for this session. */
  }
});

const open = ref(false);
const picked = ref<Target>('ui');
const target = computed<Target>(() => (cannot.value[picked.value] ? 'audio' : picked.value));
const wantsMark = ref(true);
const mark = computed(() => wantsMark.value || markStays.value !== null);

const root = ref<HTMLElement | null>(null);
const pluginScreen = () =>
  document.querySelector('[data-testid=ui-view] [data-testid=plugin-screen]');

function pick(to: Target) {
  picked.value = to;
  if (to === 'ui') emit('showUi');
}
async function start() {
  open.value = false;
  if (target.value === 'audio') return recorder.start({ target: 'audio' });
  if (target.value === 'window') return recorder.start({ target: 'window', mark: mark.value });
  emit('showUi');
  // The UI view may have to be drawn first.
  await new Promise(requestAnimationFrame);
  const screen = pluginScreen();
  if (!screen) return;
  const alreadyFull = !!document.fullscreenElement;
  await recorder.start({
    target: 'ui',
    mark: mark.value,
    screen,
    enterFullScreen: canExpand && fullScreen.value ? () => expand(alreadyFull) : undefined,
  });
}

// The tab picker can leave full screen. Restore it after sharing, and undo only our own request.
let expanded = false;
async function expand(alreadyFull: boolean) {
  if (document.fullscreenElement || !root.value) return;
  try {
    await document.documentElement.requestFullscreen();
  } catch {
    session.toast('warn', 'Full screen is unavailable. Recording in this window.');
    return;
  }
  // Let the entry event run and the plugin fit the larger editor before restricting the track.
  await new Promise(requestAnimationFrame);
  expanded = !alreadyFull && document.fullscreenElement === document.documentElement;
  if (!root.value) restoreWindow();
}
function restoreWindow() {
  if (expanded && document.fullscreenElement === document.documentElement)
    void document.exitFullscreen().catch(() => {});
  expanded = false;
}
function fullscreenChanged() {
  // An exit and a manual re-entry can both arrive in the same frame.
  expanded = false;
}

function outside(event: PointerEvent) {
  if (!root.value?.contains(event.target as Node)) open.value = false;
}
function key(event: KeyboardEvent) {
  if (event.key === 'Escape') open.value = false;
}
onMounted(() => {
  window.addEventListener('pointerdown', outside, true);
  window.addEventListener('keydown', key);
  window.addEventListener('resize', resized);
  document.addEventListener('fullscreenchange', fullscreenChanged);
});

// ---- the time a recording has run ----
const seconds = ref(0);
let ticking: ReturnType<typeof setInterval> | undefined;
watch(
  state,
  now => {
    if (now.is === 'idle') restoreWindow();
    clearInterval(ticking);
    seconds.value = 0;
    if (now.is !== 'recording') return;
    ticking = setInterval(() => {
      seconds.value = Math.floor((performance.now() - now.since) / 1000);
    }, 250);
  },
  { immediate: true },
);
const clock = computed(
  () => `${Math.floor(seconds.value / 60)}:${String(seconds.value % 60).padStart(2, '0')}`,
);

// ---- the frame around what a video holds ----
/** What the frame is around, and whether it is being chosen or recorded. */
const framed = computed<{ around: 'window' | 'ui'; is: 'choosing' | 'recording' } | null>(() => {
  const now = state.value;
  if (now.is === 'recording')
    return now.target === 'ui' && props.uiShown ? { around: 'ui', is: 'recording' } : null;
  if (!open.value || now.is !== 'idle' || target.value === 'audio') return null;
  if (target.value === 'window') return { around: 'window', is: 'choosing' };
  return props.uiShown ? { around: 'ui', is: 'choosing' } : null;
});
/** Where the plugin screen is in the window while a frame is around it. */
const screenRect = ref<{ left: number; top: number; width: number; height: number } | null>(null);
let watching = 0;
watchEffect(onCleanup => {
  if (framed.value?.around !== 'ui') return void (screenRect.value = null);
  const follow = () => {
    const rect = pluginScreen()?.getBoundingClientRect();
    const was = screenRect.value;
    if (
      rect &&
      (!was ||
        was.left !== rect.left ||
        was.top !== rect.top ||
        was.width !== rect.width ||
        was.height !== rect.height)
    )
      screenRect.value = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    watching = requestAnimationFrame(follow);
  };
  follow();
  onCleanup(() => cancelAnimationFrame(watching));
});
const frameStyle = computed(() => {
  if (framed.value?.around !== 'ui') return undefined;
  const rect = screenRect.value;
  return rect
    ? {
        left: `${rect.left}px`,
        top: `${rect.top}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
      }
    : { display: 'none' };
});

// ---- the mark as the video will carry it ----
const markCanvas = ref<HTMLCanvasElement | null>(null);
const markShown = computed(() => framed.value?.is === 'choosing' && mark.value);
const windowSize = ref({ width: innerWidth, height: innerHeight });
const resized = () => (windowSize.value = { width: innerWidth, height: innerHeight });
/** The mark's scale in CSS pixels of the screen, for the video of what the frame is around. */
const markOnScreen = computed(() => {
  const around = framed.value?.around === 'window' ? windowSize.value : screenRect.value;
  if (!around?.width) return 1;
  const video = videoSize(around.width * devicePixelRatio, around.height * devicePixelRatio);
  return markScale(video.width) / (video.width / around.width);
});
watchEffect(async () => {
  const canvas = markCanvas.value;
  const scale = markOnScreen.value * devicePixelRatio;
  if (!canvas || !markShown.value) return;
  await markReady();
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const size = markSize(ctx, scale);
  canvas.width = size.width;
  canvas.height = size.height;
  canvas.style.width = `${size.width / devicePixelRatio}px`;
  canvas.style.height = `${size.height / devicePixelRatio}px`;
  drawMark(ctx, 0, 0, scale);
});

onBeforeUnmount(() => {
  restoreWindow();
  document.removeEventListener('fullscreenchange', fullscreenChanged);
  window.removeEventListener('pointerdown', outside, true);
  window.removeEventListener('keydown', key);
  window.removeEventListener('resize', resized);
  clearInterval(ticking);
});
</script>

<template>
  <div ref="root" class="rec-menu" :class="{ choosing: open }">
    <button
      v-if="state.is === 'recording'"
      class="stop"
      data-testid="rec-stop"
      title="Stop recording"
      @click="recorder.stop()"
    >
      <span class="square" /><span class="time">{{ clock }}</span>
    </button>
    <button
      v-else
      data-testid="rec-open"
      title="Record"
      :class="{ open }"
      :disabled="state.is !== 'idle'"
      :aria-expanded="open"
      @click="open = !open"
    >
      <span class="dot" />{{ state.is === 'saving' ? 'Saving…' : 'Rec' }}
    </button>
    <div v-if="open && state.is === 'idle'" class="pop" data-testid="rec-menu">
      <div class="tiles" role="group" aria-label="What to record">
        <button
          v-for="tile in TILES"
          :key="tile.target"
          class="tile"
          :data-testid="`rec-${tile.target}`"
          :aria-pressed="target === tile.target"
          :disabled="cannot[tile.target] !== null"
          @click="pick(tile.target)"
        >
          <svg
            width="26"
            height="18"
            viewBox="0 0 26 18"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
            aria-hidden="true"
          >
            <path v-if="tile.target === 'audio'" d="M2 9h2M7 5v8M11 2v14M15 6v6M19 3v12M23 8v2" />
            <template v-else-if="tile.target === 'window'">
              <rect x="1.5" y="1.5" width="23" height="15" rx="2" />
              <path d="M1.5 5.5h23" />
            </template>
            <template v-else>
              <rect
                x="1.5"
                y="1.5"
                width="23"
                height="15"
                rx="2"
                stroke-dasharray="2 2.4"
                opacity=".55"
              />
              <rect x="8" y="5" width="13" height="9" rx="1" fill="currentColor" stroke="none" />
            </template>
          </svg>
          {{ tile.label }}<small>{{ tile.file }}</small>
        </button>
      </div>
      <p v-for="why in reasons" :key="why" class="why" data-testid="rec-why">{{ why }}</p>
      <label v-if="target === 'ui' && canExpand" class="opt">
        <input v-model="fullScreen" type="checkbox" data-testid="rec-fullscreen" />Full screen
      </label>
      <label v-if="target !== 'audio'" class="opt">
        <input
          type="checkbox"
          data-testid="rec-mark"
          :checked="mark"
          :disabled="markStays !== null"
          @change="wantsMark = ($event.target as HTMLInputElement).checked"
        />den-kit mark
        <span v-if="markStays" class="plan" data-testid="rec-mark-plan">
          <svg
            width="10"
            height="12"
            viewBox="0 0 10 12"
            fill="none"
            stroke="currentColor"
            stroke-width="1.4"
            aria-hidden="true"
          >
            <rect x="1" y="5" width="8" height="6" rx="1" />
            <path d="M3 5V3.5a2 2 0 0 1 4 0V5" /></svg
          >{{ markStays }}
        </span>
      </label>
      <button class="go" data-testid="rec-start" @click="start">Start</button>
    </div>
    <Teleport to="body">
      <div
        v-if="framed"
        class="rec-frame"
        :class="[framed.around, framed.is]"
        :style="frameStyle"
        data-testid="rec-frame"
        aria-hidden="true"
      >
        <canvas
          v-if="markShown"
          ref="markCanvas"
          class="mark"
          :style="{
            right: `${MARK_MARGIN * markOnScreen}px`,
            bottom: `${MARK_MARGIN * markOnScreen}px`,
          }"
        />
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.rec-menu {
  position: relative;
}
/* Over the frame that shows what a video will hold. */
.rec-menu.choosing {
  z-index: 56;
}
.rec-menu > button {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}
.rec-menu > button.open {
  background: color-mix(in srgb, var(--text-primary) 10%, var(--button-fill));
}
.dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--state-danger);
}
.rec-menu > button.stop {
  background: var(--state-danger);
  border-color: var(--state-danger);
  color: var(--app-chrome);
}
.square {
  width: 9px;
  height: 9px;
  background: var(--app-chrome);
}
.time {
  font-variant-numeric: tabular-nums;
}
.pop {
  position: absolute;
  top: calc(100% + 4px);
  right: 0;
  z-index: 60;
  width: 300px;
  max-height: calc(100dvh - 48px);
  overflow: auto;
  padding: 10px;
  background: var(--app-card);
  border: 1px solid var(--line-subtle);
  border-radius: var(--radius-panel);
  box-shadow: var(--shadow-menu);
}
/* Rec can wrap to the left edge of the toolbar. Keep the choices within the window. */
@media (max-width: 639px) {
  .pop {
    position: fixed;
    top: 50%;
    left: 50%;
    right: auto;
    transform: translate(-50%, -50%);
    width: min(300px, 94vw);
    max-height: calc(100dvh - 16px);
  }
}
.tiles {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 6px;
}
.tile {
  height: 74px;
  display: grid;
  place-items: center;
  align-content: center;
  gap: 5px;
  padding: 0;
  background: var(--app-card);
  border: 1px solid var(--line-subtle);
  border-radius: var(--radius-control);
  clip-path: none;
}
.tile small {
  font: 400 11px/1 var(--font-mono);
  color: var(--text-muted);
}
.tile[aria-pressed='true'] {
  background: var(--ink);
  border-color: var(--ink);
  color: var(--text-on-ink);
}
.tile[aria-pressed='true'] small {
  color: color-mix(in srgb, var(--text-on-ink) 70%, transparent);
}
.tile:disabled {
  color: var(--text-muted);
  background: var(--app-field);
  border-color: transparent;
  cursor: not-allowed;
}
.why {
  margin: 8px 2px 0;
  font-size: 12px;
  color: var(--text-muted);
}
.opt {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 24px;
  margin: 10px 2px 0;
}
.opt input {
  width: 15px;
  height: 15px;
  margin: 0;
  accent-color: var(--ink);
}
.plan {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--accent-text);
}
.go {
  width: 100%;
  height: 32px;
  margin-top: 10px;
  justify-content: center;
  background: var(--ink);
  border-color: var(--ink);
  color: var(--text-on-ink);
}
/* Outside the toolbar, over the window: the frame is not a child of what it is around. */
.rec-frame {
  position: fixed;
  z-index: 55;
  pointer-events: none;
}
.rec-frame.window {
  inset: 0;
  box-shadow: inset 0 0 0 3px var(--accent);
}
.rec-frame.ui.choosing {
  outline: 2px solid var(--accent);
  box-shadow: 0 0 0 200vmax color-mix(in srgb, var(--app-canvas) 62%, transparent);
}
.rec-frame.ui.recording {
  outline: 2px solid var(--state-danger);
  outline-offset: 1px;
}
.rec-frame .mark {
  position: absolute;
}
</style>
