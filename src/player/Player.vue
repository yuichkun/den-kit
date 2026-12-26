<script setup lang="ts">
// Plays a playable build (src/work/playable.ts) from the files next to its page:
// the work's screen, drawn by `screen`, and its compiled sound, loaded by `sound`.
// Nothing compiles here and nothing is saved: a value moved on the screen is the
// player's own state (the sound follows it), never the work's record. The sound
// starts when the person clicks, and comes back on any click or key after the
// browser or device suspends it; the computer keys and MIDI play notes. On an origin
// the browser does not let play (neither https nor localhost), it says so instead of
// offering to play. The code parts come from their own origin, named by ?parts=:
// never from the player's origin, where they could reach the player. Opened with
// ?played=, the player tells that address on its own origin when the sound first
// starts (played.ts).
import ActivityIndicator from '../screen/ActivityIndicator.vue';
import { withDeadline } from '../work/deadline.ts';
import { computed, onBeforeUnmount, onMounted, provide, ref, shallowRef } from 'vue';
import { catalog } from '../sound/blocks/index.ts';
import { AudioEngine } from '../sound/audio-engine.ts';
import { listenToMidi } from '../sound/midi-input.ts';
import {
  currentAssets,
  currentValues,
  generate,
  steppedParams,
  type Generated,
} from '../sound/codegen.ts';
import type { Artifact } from '../sound/compile/protocol.ts';
import type { AssetLoad } from '../sound/assets.ts';
import PluginWindow from '../screen/PluginWindow.vue';
import { pluginSpec } from '../screen/build.ts';
import { POD, type CodePartReport, type CodePartSource } from '../screen/code-frames.ts';
import { computerKeys } from '../screen/computer-keys.ts';
import { applyIntents, type Intent } from '../work/ops.ts';
import { partAssets } from '../screen/part-assets.ts';
import { soundDuration } from '../sound/duration.ts';
import { assetText } from '../work/files.ts';
import { parseDocument } from '../work/persistence.ts';
import type { PatchDocument } from '../work/schema.ts';
import { assetFontFamilies, assetsOf, isFontAsset } from '../work/ui.ts';
import {
  PARTS_FOLDER,
  PLAYABLE_MANIFEST,
  PROCESSOR_MODULE,
  PROCESSOR_WASM,
  readPlayableManifest,
} from '../work/playable.ts';
import { firstSoundReport } from './played.ts';

const state = ref<'loading' | 'ready' | 'starting' | 'playing' | 'failed'>('loading');
const loading = ref('Loading work…');
const stopped = ref(false);
const message = ref('');
/** The work's assets the server did not send: the rest of the work plays and shows without them. */
const missing = ref<string[]>([]);
const unavailable = ref(new Set<string>());
const shown = computed(() => {
  if (state.value === 'failed') return message.value;
  const unreadable = [...unavailable.value].filter(path => !missing.value.includes(path));
  const detail = unreadable.length
    ? `Could not load ${unreadable.join(', ')}. Check the files and reload this page.`
    : '';
  return [message.value, detail, unsent.value].filter(Boolean).join(' ');
});
const unsent = computed(() => {
  if (!missing.value.length) return '';
  const names =
    missing.value.length === 1
      ? missing.value[0]
      : `${missing.value.slice(0, -1).join(', ')} and ${missing.value.at(-1)}`;
  const it = missing.value.length === 1 ? 'it' : 'them';
  return `The server did not send ${names}, so the work plays without ${it}. Put the whole build folder on the server, then reload this page.`;
});
const doc = shallowRef<PatchDocument | null>(null);
const generated = shallowRef<Generated | null>(null);
const held = ref<number[]>([]);
let artifact: Artifact | null = null;
// Moving a control retries a muted sound. During a drag the engine can silence it again without
// another notification. Clear the notice once a retry has gone a short time without another fault.
type MuteNotice = { is: 'muted' } | { is: 'retrying'; timer: number };
const muteNotice = shallowRef<MuteNotice | null>(null);
function cancelHide() {
  if (muteNotice.value?.is === 'retrying') clearTimeout(muteNotice.value.timer);
}
function showMute(muted: boolean) {
  cancelHide();
  if (muted) muteNotice.value = { is: 'muted' };
  else if (muteNotice.value) {
    const faults = engine.stats.healthEvents;
    muteNotice.value = {
      is: 'retrying',
      timer: window.setTimeout(() => {
        if (engine.stats.healthEvents === faults) muteNotice.value = null;
        else showMute(false);
      }, 350),
    };
  }
}
const soundNotice = computed(() => {
  if (state.value !== 'playing') return '';
  if (stopped.value && muteNotice.value?.is !== 'muted')
    return 'Sound is stopped. Play a note, and it plays again.';
  return muteNotice.value
    ? 'Sound is muted for safety. Move the last control back. If you still hear nothing, reload the page.'
    : '';
});
const engine = new AudioEngine({
  health: (_, muted) => showMute(muted),
  stopped: value => {
    stopped.value = value;
  },
  state: (s, text) => {
    message.value = s === 'error' || s === 'suspended' ? text : '';
    // The audio device closed under the sound: the start button starts it on a new one.
    if (s === 'error' && state.value === 'playing') state.value = 'ready';
  },
});
const partsAt = ref<string | null>(null);
const partsMessage = ref('');
const partsWanted = ref(false);
/** Why the code parts did not load from the address the page was given. */
const partsWrong = ref('');
/** What the page says about the code parts' address, for the whole page: a part's own box may be too small to read it. */
const partsNotice = computed(
  () =>
    partsWrong.value ||
    (partsWanted.value && !partsAt.value
      ? `To show the code parts, serve the build's ${PARTS_FOLDER} folder from another origin and open this page with ?parts= and its address.`
      : ''),
);
/** How long a part's page may take to say hello before its address counts as wrong. */
const PART_LOAD_MS = 10000;
const partTimers = new Map<string, ReturnType<typeof setTimeout>>();
let partsHeard = false;
/** A part's page started loading (it says hello when it has), or got further. */
function partReport(element: string, patch: Partial<CodePartReport>) {
  clearTimeout(partTimers.get(element));
  partTimers.delete(element);
  // Anything from the page but the start of its load: the page is there.
  if (patch.state !== 'loading' || patch.at) {
    partsHeard = true;
    return;
  }
  const from = partsAt.value;
  partTimers.set(
    element,
    setTimeout(() => {
      // Some part's page loaded from this address: it is right, whatever holds this one back.
      if (partsHeard || partsAt.value !== from || !from) return;
      partsWrong.value = `The code parts did not load from ${from}. Check that the build's ${PARTS_FOLDER} folder is served there, then reload this page.`;
      partsMessage.value = `did not load from ${from}. Check that the build's ${PARTS_FOLDER} folder is served there.`;
      partsAt.value = null;
    }, PART_LOAD_MS),
  );
}
// The code parts' pages, from their own origin; this player never edits them.
const parts: CodePartSource = {
  available: true,
  baseUrl: partsAt,
  status: computed(() => ({ unavailable: false, message: partsMessage.value })),
  reloads: ref(0),
  ensure: async () => undefined,
  report: partReport,
  assets: partAssets(
    () => doc.value?.files ?? {},
    () => {
      const urls = { ...assetUrls.value };
      for (const path of missing.value) delete urls[path];
      return urls;
    },
    soundDuration,
  ),
  fileText: path => assetText(doc.value?.files ?? {}, path),
};
provide(POD, parts);

const spec = computed(() =>
  doc.value && generated.value ? pluginSpec(doc.value, catalog, generated.value) : null,
);
// Paths on this page's origin, which the controls take (wherever the build is served from).
const assetUrls = computed(() =>
  Object.fromEntries(
    Object.keys(assetsOf(doc.value?.files ?? {})).map(path => [
      path,
      new URL(path, location.href).pathname,
    ]),
  ),
);
const analyser = (probe: number) =>
  probe >= 0 ? (engine.probeAnalysers[probe] ?? null) : engine.outAnalyser;
/** Tells the address of ?played= that the sound started, the first time it does. */
const reportFirstSound = firstSoundReport(location.href);

/** One of the build's own files, or why the build cannot be played without it. */
async function buildFile<T>(path: string, read: (response: Response) => Promise<T>): Promise<T> {
  return withDeadline(60_000, async signal => {
    const r = await fetch(path, { signal });
    if (!r.ok)
      throw new Error(
        `the server did not send ${path}. Put the whole build folder on the server, then reload this page.`,
      );
    return read(r);
  });
}

/** How many of the work's assets are asked for at once, and how long one may keep its request open. */
const CHECKS_AT_ONCE = 2;
const CHECK_MS = 10_000;

/**
 * Ask the server for each of the work's assets, as its sound and screen will; each one it does not send is named at
 * once. A few at a time, and none for long: the checks leave the server's connections to what plays.
 */
function checkAssets(work: PatchDocument) {
  const paths = Object.keys(assetsOf(work.files));
  const queue = [...paths];
  const failed = new Set<string>();
  const check = async (path: string) => {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), CHECK_MS);
    // Not sent: an answer that is not OK, or a failed request; a server that has not answered yet is neither.
    const unsent = await fetch(path, { signal: stop.signal }).then(
      r => {
        void r.body?.cancel();
        return !r.ok;
      },
      () => !stop.signal.aborted,
    );
    clearTimeout(timer);
    if (!unsent) return;
    failed.add(path);
    missing.value = paths.filter(p => failed.has(p));
  };
  const next = async (): Promise<void> => {
    for (let path = queue.shift(); path !== undefined; path = queue.shift()) await check(path);
  };
  for (let i = 0; i < CHECKS_AT_ONCE; i++) void next();
}

onMounted(async () => {
  try {
    const manifest = readPlayableManifest(await buildFile(PLAYABLE_MANIFEST, r => r.json()));
    if ('error' in manifest) throw new Error(manifest.error);
    engine.setOutput(manifest.output);
    const read = parseDocument(manifest.document, catalog);
    if (!read.ok) throw new Error(read.error);
    loading.value = 'Loading sound…';
    const [moduleSource, wasm] = await Promise.all([
      buildFile(PROCESSOR_MODULE, r => r.text()),
      buildFile(PROCESSOR_WASM, r => r.arrayBuffer()),
    ]);
    // Once the sound's files are here, alongside, never in the way: a server slow to answer for an asset holds the
    // rest back neither by its time nor by the connections it keeps.
    checkAssets(read.doc);
    artifact = {
      hash: manifest.processor.hash,
      meta: manifest.processor.meta as Artifact['meta'],
      moduleSource,
      wasm,
      processorName: manifest.processor.processorName,
      sampleRate: manifest.processor.sampleRate,
      compileMs: 0,
    };
    loading.value = 'Loading fonts…';
    await registerFonts(read.doc);
    doc.value = read.doc;
    // The slots hold what the build's sound was compiled for.
    const frames = manifest.processor.assetFrames ?? {};
    generated.value = generate(read.doc, catalog, {
      assetFrames: (_, path) => {
        const n = frames[path];
        return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
      },
    });
    partsWanted.value = manifest.parts;
    partsAt.value = partsAddress(new URLSearchParams(location.search).get('parts'));
    if (!partsAt.value)
      partsMessage.value = manifest.parts
        ? `serve the build's ${PARTS_FOLDER} folder from another origin and open this page with ?parts= and its address.`
        : 'this build has no code parts.';
    // The browser gives the sound its AudioWorklet only on a secure origin: https or localhost.
    if (!window.isSecureContext) {
      state.value = 'failed';
      message.value =
        'This page plays sound only over https or from localhost. Put the build folder on an https server, or open it from localhost, then reload this page.';
      return;
    }
    state.value = 'ready';
  } catch (error) {
    state.value = 'failed';
    message.value =
      error instanceof Error && error.name === 'TimeoutError'
        ? 'Loading the work timed out. Check your connection and reload this page.'
        : `This build cannot be played: ${error instanceof Error ? error.message : String(error)}`;
  }
});

/** The work's own fonts, from the build's files, under the families its screen names them by. */
async function registerFonts(work: PatchDocument) {
  if (typeof FontFace === 'undefined') return;
  await Promise.all(
    Object.values(assetsOf(work.files))
      .filter(isFontAsset)
      .map(async asset => {
        try {
          const faces = await withDeadline(30_000, () =>
            Promise.all(
              assetFontFamilies(asset.id).map(f => new FontFace(f, `url("${asset.id}")`).load()),
            ),
          );
          for (const face of faces) document.fonts.add(face);
        } catch {
          unavailable.value.add(asset.id);
        }
      }),
  );
}

/** The code parts' address from ?parts=, when it is another origin (http or https). */
function partsAddress(named: string | null): string | null {
  if (!named) return null;
  try {
    const url = new URL(named, location.href);
    return /^https?:$/.test(url.protocol) && url.origin !== location.origin ? url.href : null;
  } catch {
    return null;
  }
}

/** The audio assets the sound reads, from the build's files. */
function loads(): AssetLoad[] {
  return currentAssets(doc.value!, catalog, generated.value!).map(({ slot, path }) => ({
    event: slot.event,
    kind: slot.kind,
    key: path,
    read: async () => new Uint8Array(await buildFile(path, r => r.arrayBuffer())),
    report: usable => {
      if (usable) unavailable.value.delete(path);
      else unavailable.value.add(path);
    },
    capacity: slot.capacity,
  }));
}

async function start() {
  if (!artifact || !generated.value) return;
  state.value = 'starting';
  connectMidi();
  if (!(await engine.start())) {
    state.value = 'ready';
    return;
  }
  const g = generated.value;
  try {
    await engine.load(artifact, {
      values: { ...g.values },
      stepped: steppedParams(g),
      voices: !!g.voices,
      audioIn: g.audioIn,
      probes: g.probes.length,
      assets: loads(),
    });
    state.value = 'playing';
    reportFirstSound();
  } catch (error) {
    state.value = 'failed';
    message.value = error instanceof Error ? error.message : String(error);
  }
}

/**
 * Before the sound starts, a key press starts it, as a click anywhere on the page does (the start button covers the
 * page). Sound the browser or device suspended comes back on a click anywhere or a key press, as its message says.
 */
function resume(e: PointerEvent | KeyboardEvent) {
  if ('key' in e && (e.metaKey || e.ctrlKey)) return;
  if (state.value === 'ready' && 'key' in e) void start();
  if (state.value !== 'playing' || engine.state !== 'suspended') return;
  void start();
}
window.addEventListener('pointerdown', resume, true);
window.addEventListener('keydown', resume, true);

/** A control moved: the player's own state changes, and the sound follows. */
function change(widget: string, values: Record<string, number | boolean>) {
  if (!doc.value || !generated.value) return;
  const intents: Intent[] = Object.entries(values).map(([port, value]) => ({
    op: 'setValue',
    node: widget,
    port,
    value: Number(value),
  }));
  doc.value = applyIntents(doc.value, intents, catalog).doc;
  const g = generated.value;
  const next = currentValues(doc.value, catalog, g);
  const stepped = steppedParams(g);
  for (const [name, value] of Object.entries(next))
    if (g.values[name] !== value) engine.setParam(name, value, stepped.includes(name));
  generated.value = { ...g, values: next };
}

function note(n: number, on: boolean, velocity = 100, source?: string) {
  if (on) engine.noteOn(n, velocity, source);
  else engine.noteOff(n, source);
  held.value = engine.heldNotes;
}

// The keys play as in den-kit, and ⌘. stops what it stops there.
const keys = computerKeys({
  onNote: (n, velocity) => note(n, velocity > 0, velocity),
  onStopAll: () => {
    engine.panic();
    held.value = engine.heldNotes;
  },
});
let midi: Promise<() => void> | null = null;
/** MIDI controllers play notes too; asked for when the person starts the sound, like den-kit's start overlay. */
function connectMidi() {
  midi ??=
    navigator.requestMIDIAccess?.().then(
      access =>
        listenToMidi(access, {
          noteOn: (n, velocity, source) => note(n, true, velocity, source),
          noteOff: (n, source) => note(n, false, 0, source),
          release: source => {
            engine.releaseSource(source);
            held.value = engine.heldNotes;
          },
          allNotesOff: () => {
            engine.allNotesOff();
            held.value = engine.heldNotes;
          },
          allSoundOff: () => {
            engine.panic();
            held.value = engine.heldNotes;
          },
        }),
      () => () => undefined,
    ) ?? null;
}
// Tests read the sound and the player's own values (as they read den-kit's session).
(window as unknown as { __player: unknown }).__player = {
  engine,
  values: () => generated.value?.values ?? {},
};
onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', resume, true);
  window.removeEventListener('keydown', resume, true);
  keys.stop();
  cancelHide();
  for (const timer of partTimers.values()) clearTimeout(timer);
  void midi?.then(stop => stop());
  void engine.dispose();
});
</script>

<template>
  <div class="player" data-testid="player" :data-state="state">
    <p v-if="state === 'loading'" class="message" role="status">
      <ActivityIndicator />{{ loading }}
    </p>
    <p v-if="partsNotice" class="notice" data-testid="player-parts-message">{{ partsNotice }}</p>
    <p v-if="soundNotice" class="notice sound" role="status">{{ soundNotice }}</p>
    <PluginWindow
      v-if="spec"
      class="window"
      :spec="spec"
      :held="held"
      :analyser="analyser"
      :asset-urls="assetUrls"
      @change="change"
      @note="note"
    />
    <button
      v-if="state === 'ready' || state === 'starting'"
      type="button"
      class="start"
      data-testid="player-start"
      :disabled="state === 'starting'"
      @click="start"
    >
      <span v-if="doc?.name" class="name">{{ doc.name }}</span>
      <span class="call"
        ><ActivityIndicator v-if="state === 'starting'" />{{
          state === 'starting' ? 'Starting…' : 'Click anywhere to play'
        }}</span
      >
      <span class="hint">Then play with the keys A–K; Z and X change the octave.</span>
    </button>
    <p v-if="shown" role="alert" class="message" data-testid="player-message">{{ shown }}</p>
  </div>
</template>

<style>
html,
body,
#app {
  margin: 0;
  height: 100%;
  background: #000;
}
</style>
<style scoped>
.player {
  position: relative;
  height: 100%;
}
.notice {
  position: relative;
  z-index: 1;
  top: 16px;
  margin: 0 16px;
  padding: 8px 12px;
  border-radius: 8px;
  background: rgb(0 0 0 / 0.75);
  color: #fff;
  font:
    14px system-ui,
    sans-serif;
  text-align: center;
}
.sound {
  pointer-events: none;
}
.window {
  position: absolute;
  inset: 0;
}
/* Covers the whole page, so the first click starts the sound and reaches no control. */
.start {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 24px;
  border: 0;
  background: rgb(0 0 0 / 0.6);
  color: #fff;
  font:
    15px system-ui,
    sans-serif;
  text-align: center;
  cursor: pointer;
}
.start .name {
  font-size: 20px;
  font-weight: 600;
}
.start .call {
  font-size: 24px;
}
.start .hint {
  opacity: 0.8;
}
.message {
  position: absolute;
  left: 16px;
  right: 16px;
  bottom: 72px;
  margin: 0;
  color: #fff;
  font:
    14px system-ui,
    sans-serif;
  text-align: center;
}
</style>
