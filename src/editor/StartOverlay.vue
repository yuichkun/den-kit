<script setup lang="ts">
// Browsers only allow sound after a click or key press, so den-kit opens behind
// a full-screen overlay: the first click or key starts audio (and MIDI) and the
// overlay goes away. It comes back only when sound cannot run. Where a host runs
// the audio, the sound starts on its own, and the overlay goes away once it runs.
import ActivityIndicator from '../screen/ActivityIndicator.vue';
import { computed, onBeforeUnmount, onMounted } from 'vue';
import { VIEW_LABELS } from '../ai/seeing.ts';
import { useKeys, useSession } from './context.ts';

const session = useSession();
const keyName = useKeys();
const state = computed(() => session.engineState.value);
const visible = computed(() => state.value !== 'running');
async function start() {
  if (state.value === 'starting') return;
  if (await session.ensureAudio()) void session.connectMidi();
}
// A key press also starts (and still does its job: a note key plays once audio is up).
function key(e: KeyboardEvent) {
  if (
    visible.value &&
    (state.value === 'off' || state.value === 'suspended') &&
    !e.metaKey &&
    !e.ctrlKey
  )
    void start();
}
onMounted(() => window.addEventListener('keydown', key, true));
onBeforeUnmount(() => window.removeEventListener('keydown', key, true));
</script>

<template>
  <div
    v-if="visible"
    class="start-overlay"
    data-testid="start-overlay"
    :data-state="state"
    @pointerdown.prevent="start"
  >
    <div class="card">
      <div class="brand">
        <span class="logo"><i v-for="k in 8" :key="k" /></span>den-kit
      </div>
      <template v-if="state === 'off' || state === 'starting'">
        <h1 aria-live="polite">
          <ActivityIndicator v-if="state === 'starting'" />{{
            state === 'starting' ? 'Starting…' : 'Click anywhere to start'
          }}
        </h1>
        <ul class="hints">
          <li v-if="session.requests"><kbd>Enter</kbd> type a request</li>
          <li><kbd>A</kbd>–<kbd>K</kbd> play</li>
          <li>
            <kbd>{{ keyName('mod+Z') }}</kbd> undo
          </li>
          <li>
            <kbd>{{ keyName('mod+alt+E') }}</kbd> {{ VIEW_LABELS.sound }} ⇄ {{ VIEW_LABELS.ui }}
          </li>
          <li>
            <kbd>{{ keyName('mod+alt+N') }}</kbd> new
          </li>
        </ul>
      </template>
      <template v-else-if="state === 'suspended'">
        <h1>Sound paused</h1>
        <p>Sound was paused. Click anywhere to resume.</p>
      </template>
      <template v-else>
        <h1>No sound</h1>
        <p class="error" data-testid="start-error">{{ session.engineMessage.value }}</p>
        <p>Click anywhere to try again.</p>
      </template>
    </div>
  </div>
</template>

<style scoped>
.start-overlay {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: grid;
  place-items: center;
  background: color-mix(in srgb, var(--app-canvas) 85%, transparent);
  backdrop-filter: blur(3px);
  cursor: pointer;
}
.card {
  text-align: center;
  max-width: 560px;
  padding: 24px;
}
.brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--text-primary);
  font-weight: 700;
  letter-spacing: 0.08em;
  margin-bottom: 18px;
}
h1 {
  margin: 0 0 18px;
  font-size: 30px;
  font-weight: 400;
  color: var(--text-primary);
}
p {
  color: var(--text-primary);
  font-size: 15px;
  line-height: 1.5;
  margin: 6px 0;
}
.error {
  color: var(--state-warn);
}
.hints {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 10px 22px;
  color: var(--text-muted);
  font-size: 14px;
}
kbd {
  display: inline-block;
  min-width: 18px;
  padding: 1px 6px;
  margin-right: 4px;
  border: 1px solid var(--line-strong);
  border-bottom-width: 2px;
  border-radius: var(--radius-control);
  background: var(--app-chrome);
  color: var(--text-primary);
  font: 12px/1.5 var(--font-ui);
}
</style>
