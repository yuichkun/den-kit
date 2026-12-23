<script setup lang="ts">
// The first launch and Patch ▸ New: start from a work, its look, a sound, or a typed
// request. A request waits for the person to submit it while the AI is ready. Choosing
// a starter or submitting a request replaces the patch; Esc keeps it.
import ActivityIndicator from '../screen/ActivityIndicator.vue';
import { assetsOf } from '../work/ui.ts';
import { shippedPath } from '../work/files.ts';
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue';
import { STARTERS, emptyStarter, partStarter, type StarterId } from '../work/starters.ts';
import { emptyDocument, type PatchDocument } from '../work/schema.ts';
import { generate } from '../sound/codegen.ts';
import { pluginSpec } from '../screen/build.ts';
import { SHOW_CANVAS_ERRORS } from '../screen/canvas-runtime.ts';
import PluginWindow from '../screen/PluginWindow.vue';
import { WORKS, type Work } from '../screen/showcase/index.ts';
import { useSession } from './context.ts';
import type { AutosaveCopy } from './session.ts';
import { MAX_REQUEST, NO_LLM_REASON } from '../ai/requests.ts';
import { cutText } from '../work/text.ts';

const props = defineProps<{ replaces?: boolean; copying?: boolean }>();
const emit = defineEmits<{
  (e: 'close', asked: boolean): void;
  (e: 'dismiss'): void;
  (e: 'settings'): void;
  (e: 'exportCopy', copy: AutosaveCopy): void;
}>();
const session = useSession();
const recovery = computed(() => (props.replaces ? null : session.autosaveRecovery.value));
provide(SHOW_CANVAS_ERRORS, false);
// Settings open from here when the host lets the person manage the AI account in den-kit.
const hasSettings =
  session.feature('app').is === 'available' || session.feature('aiConnections').is === 'available';
const SOUNDS: Record<StarterId, string> = {
  bass: 'Bass',
  percussion: 'Percussion',
  pad: 'Pad',
  chorus: 'Chorus',
  rhythmic: 'Rhythmic delay',
};
type Section = 'describe' | 'works' | 'looks' | 'sounds' | 'recovery';
const order: Section[] = session.requests
  ? ['describe', 'works', 'looks', 'sounds']
  : ['works', 'looks', 'sounds'];
const section = ref<Section>(order[0]!);
if (recovery.value) order.push('recovery');
const starting = ref(false);
const progress = ref('');
const failure = ref('');
const requestReason = computed(() => {
  if (starting.value) return (progress.value || 'Starting…') + ' Press Esc to cancel.';
  if (session.llm?.busy.value) return 'Finish the current request first.';
  return session.llm?.ready ? null : (session.llm?.reason() ?? NO_LLM_REASON);
});
const work = ref(0);
const look = ref(-1); // -1: the work's own look
const sound = ref(0);
const text = ref('');
const input = ref<HTMLInputElement | null>(null);
const COLUMNS = 5;
/** Each work built once, with what a small preview of its plugin needs. */
const built = computed(() =>
  WORKS.map(w => {
    const doc: PatchDocument = w.build(session.catalog);
    const urls = Object.fromEntries(
      Object.values(assetsOf(doc.files)).flatMap(a => {
        const at = a.url ? shippedPath(a.url) : null;
        return at ? [[a.id, at]] : [];
      }),
    );
    return {
      work: w,
      spec: pluginSpec(doc, session.catalog, generate(doc, session.catalog)),
      urls,
      accent: doc.ui.look.tokens.accent ?? '#ff9c1a',
      bg: doc.ui.look.tokens.bg ?? '#222',
    };
  }),
);
const sounds = computed(() => [
  { id: 'part' as const, title: 'A part (start small)' },
  ...STARTERS.map(id => ({ id, title: SOUNDS[id] })),
  { id: 'empty' as const, title: 'Empty' },
]);
const chosenLook = computed(() => (look.value >= 0 ? WORKS[look.value] : undefined));

function start(
  kind: 'describe' | 'work' | 'sound',
  options: { work?: Work; look?: Work; sound?: StarterId | 'empty' | 'part' } = {},
) {
  if (session.importing.value || starting.value) return;
  const request = text.value.trim();
  const part = kind === 'sound' && options.sound === 'part';
  const asked = (kind === 'describe' || part) && !!request;
  if (asked && requestReason.value !== null) return;
  const name = request ? cutText(request, 40) : 'Untitled';
  void session.ensureAudio().then(ok => {
    if (ok) void session.connectMidi();
  }); // picking is the click that may start sound
  if (kind === 'describe' || part) {
    const open = () => {
      starting.value = false;
      if (part) {
        session.replace(partStarter(session.catalog, request ? name : 'Part'), 'Start from a part');
        session.enterPart('part1');
      } else session.replace(emptyDocument(name), 'New patch');
      session.usage?.workStarted({ how: part ? 'part' : asked ? 'describe' : 'empty' });
      emit('close', asked);
    };
    if (!asked) return open();
    if (!session.llm) return;
    failure.value = '';
    progress.value = '';
    starting.value = true;
    session.llm.startWork(request, part ? { path: ['part1'], part: 'part', name } : undefined, {
      open,
      progress(message) {
        progress.value = message;
      },
      failed(message) {
        starting.value = false;
        failure.value = message;
      },
    });
    return;
  }
  if (kind === 'work' && options.work) {
    session.loadWork(options.work, options.look);
    session.usage?.workStarted({
      how: 'example',
      name: options.work.id,
      look: options.look && options.look.id !== options.work.id ? options.look.id : undefined,
    });
  } else if (
    kind === 'sound' &&
    options.sound &&
    options.sound !== 'empty' &&
    options.sound !== 'part'
  ) {
    session.loadStarter(options.sound);
    session.usage?.workStarted({ how: 'starter', name: options.sound });
  } else {
    if (kind === 'sound' && options.sound === 'empty')
      session.replace(emptyStarter(session.catalog, name), 'New patch');
    else session.replace(emptyDocument(name), 'New patch');
    session.usage?.workStarted({ how: 'empty' });
  }
  emit('close', false);
}
function enter() {
  if (section.value === 'recovery') {
    if (recovery.value) emit('exportCopy', recovery.value.copy);
    return;
  }
  if (section.value === 'describe' && text.value.trim()) return start('describe');
  if (section.value === 'sounds') return start('sound', { sound: sounds.value[sound.value]!.id });
  return start('work', { work: WORKS[work.value], look: chosenLook.value });
}
// It has the keys: they are heard on the document and go no further, so moving off the text field (it
// loses focus) keeps them working, and the work underneath (its views, the computer keys, the app's
// shortcuts) never hears them. A dialog over it (Settings) listens on the window and hears them first.
function focusSection(next: Section) {
  section.value = next;
  if (next === 'describe') void nextTick(() => input.value?.focus());
  else input.value?.blur();
}
function key(e: KeyboardEvent) {
  e.stopPropagation();
  if (e.isComposing) return;
  const typingText = section.value === 'describe' && !!text.value;
  const move = (list: 'works' | 'looks' | 'sounds', d: number) => {
    e.preventDefault();
    if (list === 'works') work.value = (work.value + d + WORKS.length) % WORKS.length;
    else if (list === 'looks')
      look.value = ((look.value + 1 + d + WORKS.length + 1) % (WORKS.length + 1)) - 1;
    else sound.value = (sound.value + d + sounds.value.length) % sounds.value.length;
  };
  if (e.key === 'Escape') {
    e.preventDefault();
    if (starting.value) session.llm?.stop();
    else emit('dismiss');
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (e.target === input.value && text.value.trim()) void start('describe');
    else void enter();
  } else if (e.key === 'Tab') {
    e.preventDefault();
    const i = order.indexOf(section.value);
    focusSection(order[(i + (e.shiftKey ? -1 : 1) + order.length) % order.length]!);
  } else if (typingText || section.value === 'recovery') return;
  else if (e.key === 'ArrowDown') {
    if (section.value === 'describe') {
      e.preventDefault();
      focusSection('works');
    } else if (section.value === 'works') {
      if (work.value + COLUMNS < WORKS.length) move('works', COLUMNS);
      else {
        e.preventDefault();
        focusSection('looks');
      }
    } else if (section.value === 'looks') {
      e.preventDefault();
      focusSection('sounds');
    }
  } else if (e.key === 'ArrowUp') {
    if (section.value === 'works') {
      if (work.value - COLUMNS >= 0) move('works', -COLUMNS);
      else {
        e.preventDefault();
        if (session.requests) focusSection('describe');
      }
    } else if (section.value === 'looks') {
      e.preventDefault();
      focusSection('works');
    } else if (section.value === 'sounds') {
      e.preventDefault();
      focusSection('looks');
    }
  } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    const d = e.key === 'ArrowRight' ? 1 : -1;
    if (section.value === 'describe') {
      e.preventDefault();
      focusSection('works');
    } else move(section.value, d);
  }
}
onMounted(() => {
  document.addEventListener('keydown', key, true);
  void nextTick(() => {
    if (input.value) input.value.focus();
    else sheet.value?.querySelector<HTMLButtonElement>('.work.current')?.focus();
  });
});
// On a small window the sheet scrolls: keep what the keys are on in view, which is in the
// section they are in (the work chosen stays marked while the keys are on the looks).
const sheet = ref<HTMLElement | null>(null);
const KEYS_ON: Record<Section, string> = {
  describe: '.describe',
  works: '.work.current',
  looks: '.row.looks .chip.on',
  sounds: '.row.sounds .chip.on',
  recovery: '.recovery button',
};
watch([work, look, sound, section], () => {
  void nextTick(() => {
    const current = sheet.value?.querySelector<HTMLElement>(KEYS_ON[section.value]);
    if (!session.requests || section.value === 'recovery') current?.focus({ preventScroll: true });
    current?.scrollIntoView({ block: 'nearest' });
  });
});
onBeforeUnmount(() => {
  document.removeEventListener('keydown', key, true);
  if (starting.value) session.llm?.stop();
});
</script>

<template>
  <div class="start-screen" data-testid="start-screen">
    <div ref="sheet" class="sheet">
      <div class="brand">
        <span class="logo"><i v-for="k in 8" :key="k" /></span>den-kit
      </div>
      <button
        v-if="hasSettings"
        class="start-settings"
        data-testid="start-settings"
        @click="emit('settings')"
      >
        Settings
      </button>
      <h1>What do you want to make?</h1>
      <div v-if="recovery" class="recovery" data-testid="autosave-recovery">
        <div role="status">
          <strong>den-kit couldn’t open your autosave.</strong>
          <span v-if="recovery.status === 'failed'">
            Autosave is off because den-kit couldn’t keep a copy. Use Patch → Export to keep new
            work.
          </span>
          <span v-else-if="recovery.status === 'kept'">
            You can also download it later from Patch → Export autosave copy.
          </span>
          <span v-else>Keeping a copy before saving new work…</span>
        </div>
        <button
          type="button"
          :disabled="copying"
          @focus="section = 'recovery'"
          @click="emit('exportCopy', recovery.copy)"
        >
          <ActivityIndicator v-if="copying" />{{
            copying ? 'Preparing copy…' : 'Download autosave copy'
          }}
        </button>
      </div>
      <p v-if="replaces" class="hint replaces" data-testid="start-replaces">
        Starting replaces the current patch.
      </p>
      <input
        v-if="session.requests"
        ref="input"
        v-model="text"
        class="describe"
        :class="{ current: section === 'describe' }"
        type="text"
        data-testid="start-describe"
        :readonly="starting"
        :aria-describedby="requestReason || failure ? 'start-request-reason' : undefined"
        :maxlength="MAX_REQUEST"
        placeholder="Describe it — e.g. “a warm acid bass”, “make a bass” — and press Enter"
        autocomplete="off"
        spellcheck="false"
        @focus="section = 'describe'"
        @input="
          section = 'describe';
          failure = '';
        "
      />
      <p
        v-if="session.requests && (requestReason || failure)"
        id="start-request-reason"
        class="hint field-hint"
        role="status"
      >
        <ActivityIndicator v-if="starting" />{{ requestReason || failure }}
      </p>
      <div v-if="text.length >= MAX_REQUEST" class="hint field-hint" data-testid="start-limit">
        Up to {{ MAX_REQUEST }} characters
      </div>
      <div class="or">
        {{ session.requests ? 'or start from a work' : 'Start from a work' }}
        <span class="hint">← → ↑ ↓ choose · Tab: the look · Enter: start</span>
      </div>
      <div class="works" role="listbox">
        <button
          v-for="(b, i) in built"
          :key="b.work.id"
          type="button"
          class="work as-written"
          :class="{
            current: i === work && (section === 'works' || section === 'looks'),
            picked: i === work,
          }"
          role="option"
          :aria-selected="i === work"
          :disabled="session.importing.value"
          :data-work="b.work.id"
          @mouseenter="
            work = i;
            section = section === 'describe' && !text ? 'works' : section;
          "
          @click="
            work = i;
            start('work', { work: b.work, look: chosenLook });
          "
        >
          <div class="preview">
            <PluginWindow
              :spec="
                look >= 0
                  ? {
                      ...b.spec,
                      vars: built[look]!.spec.vars,
                      background: built[look]!.spec.background,
                      css: built[look]!.spec.css,
                    }
                  : b.spec
              "
              :asset-urls="look >= 0 ? { ...b.urls, ...built[look]!.urls } : b.urls"
              preview
            />
          </div>
          <span class="meta"
            ><span class="kind">{{ b.work.kind }}</span
            ><span class="title">{{ b.work.title }}</span></span
          >
          <span class="prompt" :title="b.work.prompt">{{ b.work.prompt }}</span>
        </button>
      </div>
      <div class="row looks" :class="{ current: section === 'looks' }" data-testid="start-looks">
        <span class="label">Look</span>
        <button
          type="button"
          class="chip"
          :class="{ on: look === -1 }"
          data-look="own"
          @click="
            look = -1;
            section = 'looks';
          "
        >
          Its own
        </button>
        <button
          v-for="(b, i) in built"
          :key="b.work.id"
          type="button"
          class="chip as-written"
          :class="{ on: look === i }"
          :data-look="b.work.id"
          :style="{ '--a': b.accent, '--b': b.bg }"
          @click="
            look = i;
            section = 'looks';
          "
        >
          <i />{{ b.work.title }}
        </button>
      </div>
      <div class="row sounds" :class="{ current: section === 'sounds' }">
        <span class="label">Sound only</span>
        <button
          v-for="(s, i) in sounds"
          :key="s.id"
          type="button"
          class="chip as-written"
          :class="{ on: section === 'sounds' && i === sound }"
          :disabled="session.importing.value"
          :data-card="s.id"
          @mouseenter="sound = i"
          @click="
            sound = i;
            start('sound', { sound: s.id });
          "
        >
          {{ s.title }}
        </button>
      </div>
      <div class="keys">
        <kbd>Tab</kbd> next row · <kbd>←</kbd><kbd>→</kbd><kbd>↑</kbd><kbd>↓</kbd> choose ·
        <kbd>Enter</kbd> start · <kbd>Esc</kbd> keep the current patch
      </div>
    </div>
  </div>
</template>

<style scoped>
.start-screen {
  position: fixed;
  inset: 0;
  z-index: 1100;
  display: grid;
  place-items: start center;
  background: color-mix(in srgb, var(--app-canvas) 95%, transparent);
  backdrop-filter: blur(4px);
  overflow: auto;
}
.sheet {
  width: min(1180px, 94vw);
  padding: 24px 0 32px;
}
.brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--text-primary);
  font-weight: 700;
  letter-spacing: 0.08em;
  margin-bottom: 12px;
}
.recovery {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  padding: 10px 12px;
  margin-bottom: 16px;
  background: var(--app-chrome);
  border-left: 3px solid var(--state-warn);
  border-radius: var(--radius-panel);
}
.recovery strong {
  display: block;
  margin-bottom: 3px;
}
.start-settings {
  float: right;
}
.recovery button,
.start-settings {
  color: var(--text-primary);
  border: 1px solid var(--line-subtle);
  background: var(--app-chrome);
  padding: 7px 12px;
  border-radius: var(--radius-control);
}
h1 {
  margin: 0 0 16px;
  font-size: 30px;
  font-weight: 400;
  color: var(--text-primary);
}
.describe {
  width: 100%;
  font-size: 18px;
  padding: 13px 16px;
  border-radius: var(--radius-panel);
  border: 1px solid var(--line-subtle);
  background: var(--app-field);
  color: var(--text-primary);
  outline: none;
}
.describe:focus,
.describe.current {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 15%, transparent);
}
.or {
  margin: 20px 0 10px;
  color: var(--text-muted);
  font-size: 14.5px;
  display: flex;
  gap: 14px;
  align-items: baseline;
}
.hint {
  color: var(--text-muted);
  font-size: 13px;
}
.replaces {
  margin: -8px 0 12px;
}
.field-hint {
  margin: 6px 4px 0;
}
.works {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 12px;
}
.work {
  display: flex;
  flex-direction: column;
  gap: 5px;
  text-align: left;
  padding: 7px 7px 10px;
  border-radius: var(--radius-panel);
  background: var(--app-chrome);
  border: 1px solid var(--line-subtle);
  box-shadow: none;
}
.work.picked {
  border-color: var(--line-strong);
}
.work:hover,
.work.current {
  border-color: var(--accent);
  background: var(--app-chrome);
}
.preview {
  position: relative;
  height: 128px;
  border-radius: var(--radius-panel);
  overflow: hidden;
  background: var(--app-canvas);
}
.meta {
  display: flex;
  flex-wrap: wrap;
  column-gap: 8px;
  align-items: baseline;
  padding: 0 3px;
}
.kind {
  font-size: 11.5px;
  letter-spacing: 0.08em;
  text-transform: var(--case-control);
  color: var(--text-muted);
}
.title {
  font-size: 16.5px;
  color: var(--text-primary);
}
.prompt {
  font-size: 13px;
  color: var(--text-primary);
  line-height: 1.45;
  padding: 0 3px;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  margin-top: 14px;
  padding: 8px;
  border-radius: var(--radius-panel);
  border: 1px solid transparent;
}
.row.current {
  border-color: color-mix(in srgb, var(--accent) 40%, transparent);
  background: color-mix(in srgb, var(--accent) 5%, transparent);
}
.label {
  width: 92px;
  color: var(--text-muted);
  font-size: 14px;
}
.chip {
  display: inline-flex;
  gap: 8px;
  align-items: center;
  padding: 6px 12px;
  border-radius: var(--radius-panel);
  background: var(--app-chrome);
  border: 1px solid var(--line-subtle);
  box-shadow: none;
  font-size: 14px;
}
.chip i {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--b);
  box-shadow: inset 0 0 0 3px var(--a);
}
.chip.on {
  border-color: var(--accent);
  background: var(--app-field);
  color: var(--text-primary);
}
.keys {
  margin-top: 16px;
  color: var(--text-muted);
  font-size: 13.5px;
}
kbd {
  display: inline-block;
  min-width: 18px;
  padding: 0 6px;
  margin: 0 2px;
  border: 1px solid var(--line-strong);
  border-bottom-width: 2px;
  border-radius: var(--radius-control);
  background: var(--app-chrome);
  color: var(--text-primary);
  font: 12px/1.6 var(--font-ui);
  text-align: center;
}
</style>
