<script setup lang="ts">
// The code of a canvas, with a live preview: the draft runs as you type
// (after a pause), so mistakes show at once; Apply (⌘Enter) puts it on the plugin.
// What is typed stays a draft until Apply (code-draft.ts).
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { CanvasElement } from '../../work/ui.ts';
import { pluginSpec } from '../../screen/build.ts';
import { CANVAS_TEMPLATE } from '../../screen/inserts.ts';
import PluginWindow from '../../screen/PluginWindow.vue';
import { indent } from '../indent.ts';
import type { PluginSpec } from '../../screen/spec.ts';
import { useCodeDraft } from '../code-draft.ts';
import { useCodeTarget } from '../code-target.ts';
import CodeNotice from '../CodeNotice.vue';
import { useKeys, useSession } from '../context.ts';
import { controlWriter } from '../play.ts';
import { composing } from '../keys.ts';
import CodeArea from '../CodeArea.vue';

const props = defineProps<{ id: string }>();
const emit = defineEmits<{ (e: 'close'): void }>();
const session = useSession();
const keyName = useKeys();
const element = useCodeTarget(props.id, doc => {
  const element = doc.ui.elements[props.id];
  return element?.kind === 'canvas' ? element : undefined;
});
type Draft = { code: string; props: string };
const saved = (): Draft => ({
  code: element.value?.code ?? CANVAS_TEMPLATE,
  props: JSON.stringify(element.value?.props ?? {}, null, 1),
});
const code = ref(saved().code);
const propsText = ref(saved().props);
const preview = ref(code.value);
const status = ref<string | null>(null);
let timer: ReturnType<typeof setTimeout> | null = null;
watch(code, c => {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    preview.value = c;
  }, 600);
});
const parsedProps = computed(() => {
  try {
    const p = JSON.parse(propsText.value || '{}');
    return p && typeof p === 'object' && !Array.isArray(p) ? p : null;
  } catch {
    return null;
  }
});
/** Settings that parse compare as what they apply, however they are spaced. */
const settingsKey = (text: string) => {
  try {
    return JSON.stringify(JSON.parse(text || '{}'));
  } catch {
    return text;
  }
};
const draft = useCodeDraft<Draft>({
  saved: () => element.value && saved(),
  draft: () => ({ code: code.value, props: propsText.value }),
  load: d => {
    code.value = d.code;
    propsText.value = d.props;
  },
  key: d => JSON.stringify([d.code, settingsKey(d.props)]),
  close: () => emit('close'),
});
const dirty = computed(
  () =>
    code.value !== element.value?.code ||
    JSON.stringify(parsedProps.value) !== JSON.stringify(element.value?.props),
);
/** The plugin as it is, with the draft in place of this canvas (and nothing else on top of it). */
const spec = computed<PluginSpec | null>(() => {
  const el = element.value;
  if (!el) return null;
  const base = pluginSpec(session.doc.value, session.catalog, session.generated.value);
  const draft: CanvasElement = {
    ...el,
    code: preview.value,
    props: parsedProps.value ?? el.props,
    rect: { x: 0, y: 0, w: el.rect.w, h: el.rect.h },
  };
  return {
    ...base,
    width: el.rect.w,
    height: el.rect.h,
    background: [],
    css: '',
    items: [{ kind: 'element', id: el.id, element: draft }],
  };
});
/** Apply; over a change to the work only when asked (`over`). */
function apply(over = false) {
  if (!element.value || (draft.changed.value && !over)) return false;
  if (!parsedProps.value) {
    session.toast('warn', 'Settings must be a JSON object, e.g. {"speed": 2}.');
    return false;
  }
  const r = session.commit(
    [
      {
        op: 'updateElement',
        id: props.id,
        set: { code: code.value, props: parsedProps.value },
      },
    ],
    { label: `Edit ${props.id} code` },
  );
  if (!r.ok) {
    session.toast('warn', r.error.message);
    return false;
  }
  draft.applied();
  draft.ask.value = null;
  // Apply turns itself off: the code keeps the keys.
  source.value?.focus();
  return true;
}
function template() {
  if (code.value !== saved().code) draft.ask.value = 'template';
  else code.value = CANVAS_TEMPLATE;
}
// An answered question gives the keys back to the code.
watch(draft.ask, a => {
  if (!a) source.value?.focus();
});
const notice = computed(() => {
  if (!element.value) return draft.missingNotice('canvas');
  const keep = {
    id: 'keep',
    label: 'Keep editing',
    run: () => (draft.ask.value = null),
  };
  if (draft.ask.value === 'template')
    return {
      text: 'Replace your code with the template?',
      focus: true,
      actions: [
        {
          id: 'replace',
          label: 'Replace',
          run: () => {
            code.value = CANVAS_TEMPLATE;
            draft.ask.value = null;
          },
        },
        keep,
      ],
    };
  if (draft.ask.value === 'close')
    return {
      text: 'Your changes are not applied.',
      focus: true,
      actions: [
        ...(draft.changed.value
          ? []
          : [
              {
                id: 'apply',
                label: 'Apply and close',
                primary: true,
                run: () => apply() && emit('close'),
              },
            ]),
        { id: 'discard', label: 'Discard', run: () => emit('close') },
        keep,
      ],
    };
  if (draft.changed.value)
    return {
      text: 'The code changed while you were editing (by the AI or another edit).',
      focus: false,
      actions: [
        { id: 'load', label: 'Use the changed code', run: draft.reload },
        {
          id: 'overwrite',
          label: 'Apply mine instead',
          run: () => apply(true),
        },
      ],
    };
  return null;
});
function key(e: KeyboardEvent) {
  if (composing(e)) return;
  if (e.key === 'Tab') {
    e.preventDefault();
    indent(e.target as HTMLTextAreaElement);
  }
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault();
    apply();
  }
}
// The preview plays: a canvas that handles the mouse moves the real controls (one ⌘Z each press).
const onChange = controlWriter(session);
// The draft's error, full size under the preview (in the preview it shrinks with the canvas).
function onStatus(_element: string, error: string | null, line?: number) {
  status.value = error ? `${error}${line ? ` (line ${line})` : ''}` : null;
}
const analyser = (probe: number) =>
  probe >= 0 ? (session.engine.probeAnalysers[probe] ?? null) : session.engine.outAnalyser;
// Opened from the keyboard (Enter on the canvas): the code takes the keys at once, and gives them back to the UI view on close.
const source = ref<InstanceType<typeof CodeArea> | null>(null);
onMounted(() => void nextTick(() => source.value?.focus()));
onBeforeUnmount(() => document.querySelector<HTMLElement>('[data-testid=ui-view]')?.focus());
</script>

<template>
  <div class="overlay" @pointerdown.self="draft.requestClose">
    <div class="modal" data-testid="canvas-editor">
      <header>
        <b>Canvas {{ id }}</b
        ><span class="muted"
          >JavaScript, drawn on a canvas each frame ·
          <template v-if="element">{{ keyName('mod+Enter') }} applies · </template>Esc closes</span
        ><span style="flex: 1" /><button :disabled="!element" @click="template">Template</button
        ><button
          class="primary"
          :disabled="!element || !dirty || draft.changed.value"
          :title="
            element && draft.changed.value ? 'The code changed while you were editing' : undefined
          "
          data-testid="canvas-apply"
          @click="apply()"
        >
          Apply</button
        ><button @click="draft.requestClose">Close</button>
      </header>
      <CodeNotice v-if="notice" :key="notice.text" v-bind="notice" />
      <div class="body">
        <CodeArea
          ref="source"
          v-model="code"
          language="javascript"
          data-testid="canvas-source"
          @keydown="key"
        />
        <aside>
          <h4>Preview</h4>
          <div class="preview">
            <PluginWindow
              v-if="spec"
              :spec="spec"
              :analyser="analyser"
              :asset-urls="session.assetUrls.value"
              @change="onChange"
              @canvas-status="onStatus"
            />
          </div>
          <div v-if="element && status" class="issue error" data-testid="canvas-status">
            {{ status }}
          </div>
          <h4>Settings (f.props)</h4>
          <CodeArea
            v-model="propsText"
            language="json"
            class="props"
            :class="{ bad: !parsedProps }"
            rows="4"
          />
          <h4>What f has</h4>
          <div class="help">
            f.w, f.h · f.t, f.dt · f.level, f.peak · f.wave, f.spectrum · f.value(id), f.norm(id),
            f.xy(id), f.on(id), f.range(id) · f.color('accent') · f.props · f.state<br />With
            pointer(e, f): e.type (down, move, up, wheel, double, leave), e.x, e.y, e.dx, e.dy ·
            f.pointer · f.set(id, value), f.setNorm(id, 0..1) · f.cursor('grab')
          </div>
        </aside>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* A column, so the notice can come and go between the header and the body. */
.modal {
  display: flex;
  flex-direction: column;
}
.body {
  flex: 1;
  display: grid;
  grid-template-columns: 1fr 300px;
  min-height: 0;
}
aside {
  border-left: 1px solid var(--line-subtle);
  padding: 8px;
  overflow: auto;
  font-size: 12.5px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
h4 {
  margin: 8px 0 2px;
  color: var(--text-muted);
  font-size: 11px;
  text-transform: var(--case-control);
}
.preview {
  position: relative;
  height: 180px;
  border: 1px solid var(--line-subtle);
  border-radius: var(--radius-control);
  overflow: hidden;
}
.props {
  border: 1px solid var(--line-subtle);
  border-radius: var(--radius-control);
  --code-pad: 6px 8px;
}
.props.bad {
  border-color: var(--state-danger);
}
.help {
  color: var(--text-muted);
  line-height: 1.5;
}
</style>
