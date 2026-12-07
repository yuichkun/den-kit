<script setup lang="ts">
// Plays a playable build (src/work/playable.ts) from the files next to its page:
// the work's screen, drawn by `screen`, and its compiled sound, loaded by `sound`.
// Nothing compiles here and nothing is saved: a value moved on the screen is the
// player's own state (the sound follows it), never the work's record. The sound
// starts when the person clicks, and comes back on any click or key after the
// browser or device suspends it; the computer keys and MIDI play notes. The code
// parts come from their own origin, named by ?parts=: never from the player's
// origin, where they could reach the player.
import { computed, onBeforeUnmount, onMounted, provide, ref, shallowRef } from 'vue';
import { catalog } from '../sound/blocks/index.ts';
import { AudioEngine } from '../sound/audio-engine.ts';
import { listenToMidi } from '../sound/midi-input.ts';
import { currentAssets, currentValues, generate, type Generated } from '../sound/codegen.ts';
import type { Artifact } from '../sound/compile/protocol.ts';
import type { AssetLoad } from '../sound/assets.ts';
import PluginWindow from '../screen/PluginWindow.vue';
import { pluginSpec } from '../screen/build.ts';
import { POD, type CodePartReport, type CodePartSource } from '../screen/code-frames.ts';
import { computerKeys } from '../screen/computer-keys.ts';
import { applyIntents, type Intent } from '../work/ops.ts';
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

const state = ref<'loading' | 'ready' | 'starting' | 'playing' | 'failed'>('loading');
const message = ref('');
const doc = shallowRef<PatchDocument | null>(null);
const generated = shallowRef<Generated | null>(null);
const held = ref<number[]>([]);
let artifact: Artifact | null = null;
const engine = new AudioEngine({
  state: (s, text) => {
    message.value = s === 'error' || s === 'suspended' ? text : '';
    // The audio device closed under the sound: Click to play starts it on a new one.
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
  portal: partsAt,
  state: ref('ready'),
  message: partsMessage,
  reloads: ref(0),
  ensure: async () => undefined,
  report: partReport,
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

/** One of the build's own files, or why the build cannot be played without it. */
async function buildFile(path: string): Promise<Response> {
  const r = await fetch(path);
  if (!r.ok)
    throw new Error(
      `the server did not send ${path}. Put the whole build folder on the server, then reload this page.`,
    );
  return r;
}

onMounted(async () => {
  try {
    const manifest = readPlayableManifest(await (await buildFile(PLAYABLE_MANIFEST)).json());
    if ('error' in manifest) throw new Error(manifest.error);
    const read = parseDocument(manifest.document, catalog);
    if (!read.ok) throw new Error(read.error);
    const [moduleSource, wasm] = await Promise.all([
      buildFile(PROCESSOR_MODULE).then(r => r.text()),
      buildFile(PROCESSOR_WASM).then(r => r.arrayBuffer()),
    ]);
    artifact = {
      hash: manifest.processor.hash,
      meta: manifest.processor.meta as Artifact['meta'],
      moduleSource,
      wasm,
      processorName: manifest.processor.processorName,
      sampleRate: manifest.processor.sampleRate,
      compileMs: 0,
    };
    await registerFonts(read.doc);
    doc.value = read.doc;
    generated.value = generate(read.doc, catalog);
    partsWanted.value = manifest.parts;
    partsAt.value = partsAddress(new URLSearchParams(location.search).get('parts'));
    if (!partsAt.value)
      partsMessage.value = manifest.parts
        ? `serve the build's ${PARTS_FOLDER} folder from another origin and open this page with ?parts= and its address.`
        : 'this build has no code parts.';
    state.value = 'ready';
  } catch (error) {
    state.value = 'failed';
    message.value = `This build cannot be played: ${error instanceof Error ? error.message : String(error)}`;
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
          const faces = await Promise.all(
            assetFontFamilies(asset.id).map(f => new FontFace(f, `url("${asset.id}")`).load()),
          );
          for (const face of faces) document.fonts.add(face);
        } catch {
          // A font that cannot be read shows as the fallback font, as in the editor.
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
    read: () =>
      path
        ? fetch(path).then(async r => (r.ok ? new Uint8Array(await r.arrayBuffer()) : null))
        : Promise.resolve(null),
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
      voices: !!g.voices,
      audioIn: g.audioIn,
      probes: g.probes.length,
      assets: loads(),
    });
    state.value = 'playing';
  } catch (error) {
    state.value = 'failed';
    message.value = error instanceof Error ? error.message : String(error);
  }
}

/** Sound the browser or device suspended comes back on a click anywhere or a key press, as its message says. */
function resume(e: PointerEvent | KeyboardEvent) {
  if (state.value !== 'playing' || engine.state !== 'suspended') return;
  if ('key' in e && (e.metaKey || e.ctrlKey)) return;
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
  for (const [name, value] of Object.entries(next))
    if (g.values[name] !== value) engine.setParam(name, value);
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
  for (const timer of partTimers.values()) clearTimeout(timer);
  void midi?.then(stop => stop());
  void engine.dispose();
});
</script>

<template>
  <div class="player" data-testid="player" :data-state="state">
    <p v-if="partsNotice" class="notice" data-testid="player-parts-message">{{ partsNotice }}</p>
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
      {{ state === 'starting' ? 'Starting…' : 'Click to play' }}
    </button>
    <p v-if="message" class="message" data-testid="player-message">{{ message }}</p>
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
  position: absolute;
  z-index: 1;
  top: 16px;
  left: 16px;
  right: 16px;
  margin: 0;
  padding: 8px 12px;
  border-radius: 8px;
  background: rgb(0 0 0 / 0.75);
  color: #fff;
  font:
    14px system-ui,
    sans-serif;
  text-align: center;
}
.window {
  position: absolute;
  inset: 0;
}
.start {
  position: absolute;
  left: 50%;
  bottom: 24px;
  transform: translateX(-50%);
  padding: 10px 18px;
  font:
    600 15px system-ui,
    sans-serif;
  border-radius: 8px;
  border: 0;
  cursor: pointer;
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
