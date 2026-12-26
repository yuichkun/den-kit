<script setup lang="ts">
// The inspector while editing the plugin: what is selected (place and size, its
// look, text, binding, code), or with nothing selected the plugin itself (size,
// theme, background, colours, fonts, default skins and CSS). The layer list
// is available for every selection.
import { computed, ref, watch } from 'vue';
import { CONTROL_TYPES, controlFamily } from '../../work/bindings.ts';
import { edgesOf, THEMES, type PanelRect } from '../../work/schema.ts';
import {
  CONTROL_KINDS,
  CONTROL_OF,
  DEFAULT_SKIN,
  type ControlKind,
  type Skin,
} from '../../work/skins.ts';
import { THEME_TOKENS } from '../../work/themes.ts';
import {
  COLOR_TOKENS,
  FONT_TOKENS,
  FONTS,
  IMAGE_MIMES,
  LIMITS,
  TOKEN_DOC,
  isFontAsset,
  isImageAsset,
  withGroups,
  type ColorToken,
  type TokenName,
  type ElementStyle,
  type Fill,
  type TextStyle,
  type UiElement,
  type WidgetStyle,
  assetsOf,
} from '../../work/ui.ts';
import type { Intent } from '../../work/ops.ts';
import { partNames, partPath } from '../../work/files.ts';
import { statusMessage } from '../../workspace/pod-session.ts';
import { useKeys, useSession } from '../context.ts';
import ColorField from './ColorField.vue';
import { backgroundLayers, previewInk, type ColourPreview } from './colour-preview.ts';
import FillList from './FillList.vue';
import LayerList from './LayerList.vue';
import NumberField from './NumberField.vue';
import SkinEditor from './SkinEditor.vue';
import StyleEditor from './StyleEditor.vue';
import TextStyleEditor from './TextStyleEditor.vue';
import CodeArea from '../CodeArea.vue';
import { draftText, vDraft } from '../inspector-draft.ts';
import { vLabelled } from '../labelled.ts';

const emit = defineEmits<{
  (e: 'edit-canvas', id: string): void;
  (e: 'action', name: string): void;
  (e: 'open-code', path?: string): void;
  (e: 'preview-color', preview: ColourPreview | null): void;
}>();
const session = useSession();
const keyName = useKeys();
const doc = computed(() => session.doc.value);
const look = computed(() => doc.value.ui.look);
const assets = computed(() => assetsOf(doc.value.files));
const onPlugin = (id: string) =>
  !!doc.value.ui.elements[id] ||
  (!!doc.value.nodes[id]?.panel && !!CONTROL_OF[doc.value.nodes[id]!.type]);
const selected = computed(() => session.selection.value.filter(onPlugin));
watch(
  () => selected.value.length > 0,
  hasSelection => {
    if (hasSelection) emit('preview-color', null);
  },
);
const one = computed(() => (selected.value.length === 1 ? selected.value[0]! : null));
const element = computed<UiElement | undefined>(() =>
  one.value ? doc.value.ui.elements[one.value] : undefined,
);
const node = computed(() => (one.value && !element.value ? doc.value.nodes[one.value] : undefined));
const control = computed<ControlKind | undefined>(() =>
  node.value ? CONTROL_OF[node.value.type] : undefined,
);
const rect = computed<PanelRect | undefined>(() => element.value?.rect ?? node.value?.panel);
const controls = computed(() =>
  Object.values(doc.value.nodes).filter(
    n => !n.patchOnly && (controlFamily(n.type) || n.type === 'ui.xy'),
  ),
);
const controlTypes = computed(() => {
  const family = controlFamily(node.value?.type ?? '');
  return CONTROL_TYPES.filter(type => controlFamily(type) === family);
});
function changeControl(event: Event) {
  const field = event.target as HTMLSelectElement;
  const type = controlTypes.value.find(t => t === field.value);
  const n = node.value;
  if (n && type && !commit([{ op: 'setControlType', node: n.id, type }], 'Change control').ok)
    field.value = n.type;
}

// The first axis is a draft. Choosing the second links both in one undo step.
const axes = ['x', 'y'] as const;
const targets = computed(() =>
  control.value === 'xy' ? controls.value.filter(n => controlFamily(n.type) === 'signal') : [],
);
const wiredPad = computed(
  () => node.value?.type === 'ui.xy' && edgesOf(doc.value, node.value.id).length > 0,
);
const pair = ref({ x: '', y: '' });
function resetPair() {
  pair.value = { x: node.value?.xyBindings?.x ?? '', y: node.value?.xyBindings?.y ?? '' };
}
watch([() => node.value?.id, () => node.value?.xyBindings, wiredPad], resetPair, {
  immediate: true,
});
watch(targets, options => {
  if (axes.some(axis => pair.value[axis] && !options.some(n => n.id === pair.value[axis])))
    resetPair();
});
function linkAxes(bindings: { x: string; y: string } | null) {
  if (!node.value || wiredPad.value) return;
  if (
    !commit(
      [{ op: 'setXYBindings', node: node.value.id, bindings }],
      bindings ? 'Link XY pad' : 'Unlink XY pad',
    ).ok
  )
    resetPair();
}
function chooseAxis(axis: 'x' | 'y', id: string) {
  pair.value[axis] = id;
  const { x, y } = pair.value;
  if (x && y) linkAxes({ x, y });
}
// A part's face can be made from the controls of one use.
const faceUse = computed(() => {
  const sel = selected.value,
    d = doc.value;
  if (!sel.length) return null;
  const uses = new Set<string>();
  for (const id of sel) {
    const control = d.nodes[id];
    if (!control) continue;
    const bound = control.binding && d.nodes[control.binding.node];
    if (bound?.type === 'kit.part' && !bound.inside) uses.add(bound.id);
    for (const e of Object.values(d.edges)) {
      const to = d.nodes[e.to.node];
      if (e.from.node === id && to?.type === 'kit.part' && to.inside === undefined) uses.add(to.id);
    }
  }
  for (const [g, members] of Object.entries(d.ui.groups)) {
    const use = g.endsWith('Face') ? d.nodes[g.slice(0, -4)] : undefined;
    if (use?.type === 'kit.part' && members.some(m => sel.includes(m))) uses.add(use.id);
  }
  return uses.size === 1 ? [...uses][0]! : null;
});
const facePart = computed(() => {
  const use = faceUse.value ? doc.value.nodes[faceUse.value] : undefined;
  return use?.part ? doc.value.parts[use.part] : undefined;
});
function saveFace() {
  const r = session.saveFace(faceUse.value!, selected.value);
  session.toast(r.ok ? 'info' : 'warn', r.message);
}
/** Decorations alone (no controls of a part) can become a screen part. */
const screenable = computed(
  () =>
    !facePart.value &&
    selected.value.length > 0 &&
    selected.value.every(id => !!doc.value.ui.elements[id]),
);
function makeScreenPart() {
  const r = session.makeScreenPart(selected.value);
  session.toast(r.ok ? 'info' : 'warn', r.message);
}
const grouped = computed(
  () =>
    selected.value.length > 1 &&
    Object.values(doc.value.ui.groups).some(
      m =>
        m.length === withGroups(doc.value.ui, selected.value).length &&
        m.every(id => selected.value.includes(id)),
    ),
);

// One gesture per field while it is being dragged or typed in, so a colour drag is one undo step.
let gesture = { key: '', id: '', at: 0 };
function commit(intents: Intent[], label: string, key?: string) {
  let g: string | undefined;
  if (key) {
    const now = performance.now();
    if (gesture.key !== key || now - gesture.at > 1500)
      gesture = { key, id: `insp-${key}-${Date.now()}`, at: now };
    gesture.at = now;
    g = gesture.id;
  }
  const r = session.commit(intents, { label, gesture: g });
  if (!r.ok) session.toast('warn', r.error.message);
  return r;
}
const setRect = (patch: Partial<PanelRect>) => {
  if (one.value && rect.value)
    commit([{ op: 'setRect', id: one.value, rect: { ...rect.value, ...patch } }], 'Place');
};
const setEl = (set: Record<string, unknown>, label = 'Change', key?: string) => {
  if (element.value) commit([{ op: 'updateElement', id: element.value.id, set }], label, key);
};
function setLampBind(bind: string) {
  if (element.value?.kind !== 'led') return;
  // A different scale starts at its own default. Keep the setting between controls.
  const changesScale = (bind === '@level') !== (element.value.bind === '@level');
  setEl(changesScale ? { bind, threshold: null } : { bind }, 'Lamp');
}
function setWidget(patch: Partial<Record<keyof WidgetStyle, unknown>>, key?: string) {
  if (!node.value) return;
  const next = { ...node.value.style } as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) {
    if (
      v === null ||
      v === undefined ||
      (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v as object).length)
    )
      delete next[k];
    else next[k] = v;
  }
  commit(
    [
      {
        op: 'setStyle',
        node: node.value.id,
        style: Object.keys(next).length ? (next as WidgetStyle) : null,
      },
    ],
    'Control look',
    key,
  );
}
const widgetToken = (token: string, color: string | null, done: boolean) => {
  const tokens = { ...node.value?.style?.tokens } as Record<string, string>;
  if (color) tokens[token] = color;
  else delete tokens[token];
  setWidget({ tokens }, done ? undefined : `wt-${token}`);
};
const lookTokens = (token: string, value: string | null, done = true) =>
  commit(
    [{ op: 'setLook', look: { tokens: { [token]: value } } }],
    'Look colours',
    done ? undefined : `lt-${token}`,
  );
const {
  text: svgDraft,
  cancel: cancelSvg,
  changed: svgChanged,
} = draftText(
  () => (element.value?.kind === 'svg' ? element.value.svg : ''),
  () => element.value?.id,
);
function setProps(e: Event) {
  const text = (e.target as HTMLInputElement).value;
  try {
    setEl(
      { props: JSON.parse(text || '{}') },
      element.value?.kind === 'code' ? 'Part settings' : 'Canvas settings',
    );
  } catch {
    session.toast('warn', 'Settings must be JSON, e.g. {"speed": 2}.');
  }
}
// ---- a code part: which part of the project it shows, and the settings the part declares (it reports them when it loads) ----
type PropSpec =
  | { type: 'number'; default: number; min?: number; max?: number; step?: number; label?: string }
  | { type: 'boolean'; default: boolean; label?: string }
  | { type: 'text' | 'color'; default: string; label?: string }
  | { type: 'select'; default: string; options: string[]; label?: string };
const partList = computed(() => partNames(doc.value.files));
/** What the code tools say, for a code part that has not reported yet. */
const podSays = computed(() => (session.pod ? statusMessage(session.pod.status.value) : ''));
const codeReport = computed(() =>
  element.value?.kind === 'code' ? session.pod?.parts.value[element.value.id] : undefined,
);
const propSpecs = computed<Record<string, PropSpec>>(() => {
  const raw = codeReport.value?.props;
  if (!raw || typeof raw !== 'object') return {};
  return Object.fromEntries(
    Object.entries(raw).filter(
      ([, v]) =>
        v &&
        typeof v === 'object' &&
        ['number', 'boolean', 'text', 'color', 'select'].includes(
          (v as { type?: string }).type ?? '',
        ),
    ),
  ) as Record<string, PropSpec>;
});
const propValue = (key: string, spec: PropSpec) => {
  const v = element.value?.kind === 'code' ? element.value.props[key] : undefined;
  return v === undefined ? spec.default : v;
};
function setProp(key: string, value: string | number | boolean | null, done = true) {
  if (element.value?.kind !== 'code') return;
  const next = { ...element.value.props };
  if (value === null) delete next[key];
  else next[key] = value;
  setEl({ props: next }, 'Part setting', done ? undefined : `prop-${key}`);
}
const {
  text: cssDraft,
  cancel: cancelCss,
  changed: cssChanged,
} = draftText(() => look.value.css ?? '');
const defaultSkinControl = ref<ControlKind>('knob');
const TOKEN_LABEL: Record<TokenName, string> = {
  bg: 'Background',
  fg: 'Foreground',
  accent: 'Accent',
  track: 'Track',
  knob: 'Knob',
  pointer: 'Pointer',
  muted: 'Muted',
  glow: 'Glow',
  font: 'Text',
  labelFont: 'Labels',
  valueFont: 'Values',
};
const WIDGET_COLOURS = ['accent', 'track', 'knob', 'pointer', 'fg'] as const;
const KIND_TITLE: Record<string, string> = {
  text: 'Text',
  shape: 'Shape',
  image: 'Picture',
  svg: 'SVG',
  led: 'Lamp',
  canvas: 'Canvas',
  code: 'Code part',
};
const pictures = computed(() => Object.values(assets.value).filter(isImageAsset));
const palette = COLOR_TOKENS.filter(t => t !== 'bg');
const background = computed(() => backgroundLayers(look.value));
function previewColour(event: PointerEvent, token: ColorToken) {
  const row = event.currentTarget as HTMLElement;
  if (event.buttons || event.pointerType === 'touch' || row.matches(':focus-within')) return;
  emit('preview-color', { token, ink: previewInk(row) });
}
const fill = computed(() => background.value[0]);
const modes = ['Solid', 'Gradient', 'Picture'] as const;
const backgroundMode = computed(() => {
  if (background.value.length > 1) return null;
  if (!fill.value || fill.value.kind === 'color') return 'Solid';
  return fill.value.kind === 'image' ? 'Picture' : 'Gradient';
});
const pictureInput = ref<HTMLInputElement>();
function setBackground(fills: Fill[], done = true) {
  commit(
    [{ op: 'setLook', look: { background: fills.length ? fills : null } }],
    'Background',
    done ? undefined : 'bg',
  );
}
function chooseBackground(mode: (typeof modes)[number]) {
  if (backgroundMode.value === mode) return;
  if (mode === 'Solid') setBackground([]);
  else if (mode === 'Gradient')
    setBackground([
      {
        kind: 'linear',
        angle: 180,
        stops: [
          { color: fill.value?.kind === 'color' ? fill.value.color : 'bg', at: 0 },
          { color: 'track', at: 1 },
        ],
      },
    ]);
  else if (pictures.value[0])
    setBackground([{ kind: 'image', asset: pictures.value[0].id, fit: 'cover' }]);
  else pictureInput.value?.click();
}
function loadPicture(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  input.value = '';
  const image = fill.value?.kind === 'image' ? fill.value : { kind: 'image', fit: 'cover' };
  void session.addAssetFile(file, {
    label: 'Background picture',
    intents: asset => [{ op: 'setLook', look: { background: [{ ...image, asset: asset.id }] } }],
  });
}
function setBase(color: string | null, done: boolean) {
  if (background.value.length) return lookTokens('bg', color, done);
  commit(
    [{ op: 'setLook', look: { tokens: { bg: color }, background: null } }],
    'Background colour',
    done ? undefined : 'bg-colour',
  );
}
const fontAssets = computed(() => Object.values(assets.value).filter(isFontAsset));
</script>

<template>
  <div
    class="plugin-inspector"
    data-testid="plugin-inspector"
    @pointerdown.capture="emit('preview-color', null)"
    @pointercancel="emit('preview-color', null)"
    @focusin="emit('preview-color', null)"
  >
    <!-- one decoration -->
    <template v-if="element" :key="element.id">
      <div class="section">
        <h3>
          {{ KIND_TITLE[element.kind]
          }}<template v-if="element.kind === 'shape'"> · {{ element.shape }}</template>
        </h3>
        <div v-labelled class="row">
          <label>Name</label
          ><input
            type="text"
            v-draft="[element.id, element.name]"
            :placeholder="element.id"
            @change="setEl({ name: ($event.target as HTMLInputElement).value || null }, 'Rename')"
          />
        </div>
        <div class="row xywh geometry">
          <NumberField
            :value="rect!.x"
            unit="x"
            label="X"
            @update="v => v !== null && setRect({ x: v })"
          /><NumberField
            :value="rect!.y"
            unit="y"
            label="Y"
            @update="v => v !== null && setRect({ y: v })"
          /><NumberField
            :value="rect!.w"
            :min="1"
            unit="w"
            label="Width"
            @update="v => v !== null && setRect({ w: v })"
          /><NumberField
            :value="rect!.h"
            :min="1"
            unit="h"
            label="Height"
            @update="v => v !== null && setRect({ h: v })"
          />
        </div>
        <template v-if="element.kind === 'text'">
          <textarea
            v-draft="[element.id, element.text]"
            rows="2"
            data-field="text"
            placeholder="Text ({value} shows the bound control)"
            @change="setEl({ text: ($event.target as HTMLTextAreaElement).value }, 'Text')"
          />
          <div v-labelled class="row">
            <label>Shows</label
            ><select
              :value="element.bind ?? ''"
              @change="setEl({ bind: ($event.target as HTMLSelectElement).value || null }, 'Bind')"
            >
              <option value="">just the text</option>
              <option v-for="c in controls" :key="c.id" :value="c.id">
                value of {{ c.label ?? c.id }}
              </option>
            </select>
          </div>
        </template>
        <div v-else-if="element.kind === 'shape'" v-labelled class="row">
          <label>Shape</label
          ><select
            :value="element.shape"
            @change="setEl({ shape: ($event.target as HTMLSelectElement).value })"
          >
            <option>rect</option>
            <option>ellipse</option>
            <option>line</option>
          </select>
        </div>
        <template v-else-if="element.kind === 'image'">
          <div v-labelled class="row">
            <label>Picture</label
            ><select
              :value="element.asset"
              @change="setEl({ asset: ($event.target as HTMLSelectElement).value })"
            >
              <option v-for="a in pictures" :key="a.id" :value="a.id">{{ a.name }}</option>
            </select>
          </div>
          <div v-labelled class="row">
            <label>Fit</label
            ><select
              :value="element.fit"
              @change="setEl({ fit: ($event.target as HTMLSelectElement).value })"
            >
              <option>contain</option>
              <option>cover</option>
              <option>stretch</option>
            </select>
          </div>
        </template>
        <CodeArea
          v-else-if="element.kind === 'svg'"
          v-model="svgDraft"
          @keydown.escape="cancelSvg"
          language="xml"
          rows="6"
          class="code"
          @change="svgChanged && setEl({ svg: svgDraft }, 'SVG')"
        />
        <template v-else-if="element.kind === 'led'">
          <div v-labelled class="row">
            <label>Lights</label
            ><select
              :value="element.bind"
              @change="setLampBind(($event.target as HTMLSelectElement).value)"
            >
              <option value="@level">with the sound</option>
              <option v-for="c in controls" :key="c.id" :value="c.id">
                with {{ c.label ?? c.id }}
              </option>
            </select>
          </div>
          <div v-labelled class="row">
            <label>Colour</label
            ><ColorField
              :value="element.color"
              :clearable="false"
              @update="
                (c, done) => c && setEl({ color: c }, 'Lamp colour', done ? undefined : 'led')
              "
            />
          </div>
          <div v-labelled class="row">
            <label>From</label
            ><input
              type="range"
              min="0"
              max="1"
              step="0.01"
              :value="element.threshold"
              @change="
                setEl({ threshold: Number(($event.target as HTMLInputElement).value) }, 'Lamp')
              "
            />
          </div>
        </template>
        <template v-else-if="element.kind === 'canvas'">
          <button
            class="primary"
            type="button"
            data-testid="edit-canvas"
            @click="emit('edit-canvas', element.id)"
          >
            Edit code
          </button>
          <div v-labelled class="row">
            <label>Settings</label
            ><input
              v-draft="[element.id, JSON.stringify(element.props)]"
              type="text"
              class="code"
              spellcheck="false"
              placeholder="{}"
              @change="setProps"
            />
          </div>
        </template>
        <template v-else-if="element.kind === 'code'">
          <div v-labelled class="row">
            <label>Part</label
            ><select
              :value="element.part"
              data-testid="code-part-select"
              @change="setEl({ part: ($event.target as HTMLSelectElement).value }, 'Code part')"
            >
              <option
                v-for="p in partList.includes(element.part)
                  ? partList
                  : [element.part, ...partList]"
                :key="p"
                :value="p"
              >
                {{ p }}
              </option>
            </select>
          </div>
          <div class="muted small" data-testid="code-part-state">
            {{ partPath(element.part) }} ·
            {{ codeReport ? codeReport.state : podSays || 'not loaded' }}
          </div>
          <div
            v-if="codeReport?.error"
            class="code-error small"
            data-testid="code-part-error"
            v-text="codeReport.error"
          />
          <div v-for="(spec, key) in propSpecs" v-labelled :key="key" class="row" :data-prop="key">
            <label>{{ spec.label ?? key }}</label>
            <input
              v-if="spec.type === 'number'"
              type="number"
              :min="spec.min"
              :max="spec.max"
              :step="spec.step ?? 'any'"
              v-draft="[element.id, propValue(String(key), spec)]"
              @change="setProp(String(key), Number(($event.target as HTMLInputElement).value))"
            />
            <input
              v-else-if="spec.type === 'boolean'"
              type="checkbox"
              :checked="!!propValue(String(key), spec)"
              @change="setProp(String(key), ($event.target as HTMLInputElement).checked)"
            />
            <select
              v-else-if="spec.type === 'select'"
              :value="propValue(String(key), spec)"
              @change="setProp(String(key), ($event.target as HTMLSelectElement).value)"
            >
              <option v-for="o in spec.options" :key="o" :value="o">{{ o }}</option>
            </select>
            <ColorField
              v-else-if="spec.type === 'color'"
              :value="String(propValue(String(key), spec))"
              :clearable="true"
              @update="(c, done) => setProp(String(key), c, done)"
            />
            <input
              v-else
              type="text"
              v-draft="[element.id, propValue(String(key), spec)]"
              @change="setProp(String(key), ($event.target as HTMLInputElement).value)"
            />
          </div>
          <div v-if="!Object.keys(propSpecs).length" v-labelled class="row">
            <label>Settings</label
            ><input
              v-draft="[element.id, JSON.stringify(element.props)]"
              type="text"
              class="code"
              spellcheck="false"
              placeholder="{}"
              @change="setProps"
            />
          </div>
          <button
            type="button"
            data-testid="open-part-file"
            @click="emit('open-code', partPath(element.part))"
          >
            Open its file
          </button>
        </template>
        <div class="row flags">
          <label class="check"
            ><input
              type="checkbox"
              :checked="!!element.locked"
              @change="
                setEl({ locked: ($event.target as HTMLInputElement).checked || null }, 'Lock')
              "
            />
            locked</label
          ><label class="check"
            ><input
              type="checkbox"
              :checked="!!element.hidden"
              @change="
                setEl({ hidden: ($event.target as HTMLInputElement).checked || null }, 'Hide')
              "
            />
            hidden</label
          >
        </div>
      </div>
      <div v-if="element.kind === 'text'" class="section">
        <h3>Text</h3>
        <TextStyleEditor
          :value="element.textStyle"
          :assets="assets"
          @update="
            (t: TextStyle | null, done: boolean) =>
              setEl({ textStyle: t }, 'Text style', done ? undefined : 'text-style')
          "
        />
      </div>
      <div class="section">
        <h3>Look</h3>
        <StyleEditor
          :value="element.style"
          :assets="assets"
          :shape="element.kind === 'shape' ? element.shape : undefined"
          @update="
            (s: ElementStyle | null, done: boolean) =>
              setEl({ style: s }, 'Style', done ? undefined : 'style')
          "
        />
      </div>
    </template>

    <!-- one control -->
    <template v-else-if="node && control" :key="node.id">
      <div class="section">
        <h3>{{ controlTypes.length ? 'Parameter' : control === 'xy' ? 'XY pad' : control }}</h3>
        <div v-labelled class="row">
          <label>Label</label
          ><input
            v-draft="[node.id, node.label]"
            type="text"
            @change="
              commit(
                [
                  {
                    op: 'setLabel',
                    node: node.id,
                    label: ($event.target as HTMLInputElement).value || null,
                  },
                ],
                'Label',
              )
            "
          />
        </div>
        <div class="row xywh geometry">
          <NumberField
            :value="rect!.x"
            unit="x"
            label="X"
            @update="v => v !== null && setRect({ x: v })"
          /><NumberField
            :value="rect!.y"
            unit="y"
            label="Y"
            @update="v => v !== null && setRect({ y: v })"
          /><NumberField
            :value="rect!.w"
            :min="8"
            unit="w"
            label="Width"
            @update="v => v !== null && setRect({ w: v })"
          /><NumberField
            :value="rect!.h"
            :min="8"
            unit="h"
            label="Height"
            @update="v => v !== null && setRect({ h: v })"
          />
        </div>
        <div v-if="controlTypes.length" v-labelled class="row">
          <label>Control</label>
          <select :value="node.type" @change="changeControl">
            <option v-for="type in controlTypes" :key="type" :value="type">
              {{ session.catalog.get(type).title }}{{ type === 'ui.button' ? ' (hold)' : '' }}
            </option>
          </select>
        </div>
        <template v-else-if="control === 'xy'">
          <div v-for="axis in axes" v-labelled :key="axis" class="row">
            <label>{{ axis === 'x' ? 'X axis' : 'Y axis' }}</label>
            <select
              class="as-written"
              :value="pair[axis]"
              :disabled="wiredPad || targets.length < 2"
              @change="chooseAxis(axis, ($event.target as HTMLSelectElement).value)"
            >
              <option value="" :disabled="!!node.xyBindings">Choose a parameter</option>
              <option
                v-for="c in targets"
                :key="c.id"
                :value="c.id"
                :disabled="c.id === pair[axis === 'x' ? 'y' : 'x']"
              >
                {{ c.label ? `${c.label} · ${c.id}` : c.id }}
              </option>
            </select>
          </div>
          <div v-if="wiredPad" class="row muted small">
            Disconnect this pad in Sound to link its axes.
          </div>
          <div v-else-if="targets.length < 2" class="row muted small">
            This pad needs two knobs or sliders. Add them in UI or publish inputs in Sound.
          </div>
          <div v-else-if="node.xyBindings" class="row">
            <button type="button" @click="linkAxes({ x: pair.y, y: pair.x })">Swap axes</button>
            <button type="button" @click="linkAxes(null)">Unlink</button>
          </div>
        </template>
        <SkinEditor
          :control="control"
          :value="node.style?.skin"
          :assets="assets"
          :inherited="look.skins[control]?.name ?? DEFAULT_SKIN[control]"
          @update="
            (s: Skin | null, done: boolean) => setWidget({ skin: s }, done ? undefined : 'skin')
          "
        />
      </div>
      <div class="section">
        <h3>Colours</h3>
        <div v-for="t in WIDGET_COLOURS" v-labelled :key="t" class="row" :title="TOKEN_DOC[t]">
          <label>{{ TOKEN_LABEL[t] }}</label
          ><ColorField
            :token="t"
            clearable
            :tokens="node.style?.tokens"
            :value="node.style?.tokens?.[t]"
            :placeholder="look.tokens[t] ?? THEME_TOKENS[doc.panel.theme][t]"
            @update="(c, done) => widgetToken(t, c, done)"
          />
        </div>
      </div>
      <div class="section">
        <h3>Label text</h3>
        <TextStyleEditor
          :value="node.style?.textStyle"
          :assets="assets"
          short
          @update="
            (t: TextStyle | null, done: boolean) =>
              setWidget({ textStyle: t }, done ? undefined : 'wtext')
          "
        />
      </div>
      <div class="section">
        <h3>Box</h3>
        <StyleEditor
          :value="node.style?.style"
          :assets="assets"
          @update="
            (s: ElementStyle | null, done: boolean) =>
              setWidget({ style: s }, done ? undefined : 'wbox')
          "
        />
      </div>
    </template>

    <!-- several -->
    <div v-else-if="selected.length > 1" class="section multiple">
      <h3>{{ selected.length }} selected</h3>
      <div class="sub">Align</div>
      <div class="grid3">
        <button
          type="button"
          :title="`Left (${keyName('alt+A')})`"
          @click="emit('action', 'align-left')"
        >
          ⇤ Left</button
        ><button
          type="button"
          :title="`Centre (${keyName('alt+H')})`"
          @click="emit('action', 'align-hcenter')"
        >
          ↔ Centre</button
        ><button
          type="button"
          :title="`Right (${keyName('alt+D')})`"
          @click="emit('action', 'align-right')"
        >
          Right ⇥
        </button>
        <button
          type="button"
          :title="`Top (${keyName('alt+W')})`"
          @click="emit('action', 'align-top')"
        >
          ⤒ Top</button
        ><button
          type="button"
          :title="`Middle (${keyName('alt+V')})`"
          @click="emit('action', 'align-vcenter')"
        >
          ↕ Middle</button
        ><button
          type="button"
          :title="`Bottom (${keyName('alt+S')})`"
          @click="emit('action', 'align-bottom')"
        >
          Bottom ⤓
        </button>
      </div>
      <div class="sub">Spread evenly</div>
      <div class="row">
        <button
          type="button"
          :title="keyName('ctrl+alt+H')"
          @click="emit('action', 'distribute-h')"
        >
          Across</button
        ><button
          type="button"
          :title="keyName('ctrl+alt+V')"
          @click="emit('action', 'distribute-v')"
        >
          Down
        </button>
      </div>
      <div class="row">
        <button
          type="button"
          :title="keyName('mod+G')"
          :disabled="grouped"
          @click="emit('action', 'group')"
        >
          Group</button
        ><button type="button" :title="keyName('mod+shift+G')" @click="emit('action', 'ungroup')">
          Ungroup
        </button>
      </div>
      <div class="row">
        <button type="button" :title="keyName('mod+alt+]')" @click="emit('action', 'front')">
          To front</button
        ><button type="button" :title="keyName('mod+alt+[')" @click="emit('action', 'back')">
          To back
        </button>
      </div>
    </div>

    <!-- the plugin itself -->
    <template v-else>
      <div class="section">
        <h3>UI</h3>
        <div v-labelled class="row geometry">
          <label>Size</label
          ><NumberField
            :value="doc.panel.width"
            :min="120"
            :max="4000"
            unit="w"
            label="Width"
            @update="
              v =>
                v && commit([{ op: 'setPanelSize', width: v, height: doc.panel.height }], 'UI size')
            "
          /><NumberField
            :value="doc.panel.height"
            :min="80"
            :max="4000"
            unit="h"
            label="Height"
            @update="
              v =>
                v && commit([{ op: 'setPanelSize', width: doc.panel.width, height: v }], 'UI size')
            "
          />
        </div>
        <div v-labelled class="row">
          <label>Theme</label
          ><select
            :value="doc.panel.theme"
            data-testid="look-theme"
            @change="
              commit(
                [{ op: 'setTheme', theme: ($event.target as HTMLSelectElement).value as never }],
                'Theme',
              )
            "
          >
            <option v-for="t in THEMES" :key="t" :value="t">{{ t }}</option>
          </select>
        </div>
      </div>
      <div class="section" data-testid="plugin-background">
        <div class="background-heading">
          <h3>Background</h3>
          <button
            type="button"
            aria-label="Add background layer"
            title="Add a layer above the background"
            :disabled="background.length >= LIMITS.fills"
            @click="
              setBackground([...background, { kind: 'color', color: 'accent', opacity: 0.2 }])
            "
          >
            +
          </button>
        </div>
        <div v-if="backgroundMode" class="background-modes" role="group" aria-label="Background">
          <button
            v-for="mode in modes"
            :key="mode"
            type="button"
            :aria-pressed="backgroundMode === mode"
            @click="chooseBackground(mode)"
          >
            {{ mode }}
          </button>
        </div>
        <input
          ref="pictureInput"
          hidden
          type="file"
          :accept="IMAGE_MIMES.join(',')"
          @change="loadPicture"
        />
        <div
          v-labelled
          class="row"
          data-look-color="bg"
          :title="
            background.length
              ? 'Colour beneath the layers, also used by items that refer to bg'
              : TOKEN_DOC.bg
          "
          @pointerenter="previewColour($event, 'bg')"
          @pointerleave="emit('preview-color', null)"
        >
          <label>{{ background.length ? 'Base' : 'Colour' }}</label>
          <ColorField
            token="bg"
            clearable
            :tokens="look.tokens"
            :value="look.tokens.bg"
            :placeholder="THEME_TOKENS[doc.panel.theme].bg"
            @update="setBase"
          />
        </div>
        <FillList
          v-if="background.length"
          background
          :fills="background"
          :assets="assets"
          @update="setBackground"
          @pick="pictureInput?.click()"
        />
      </div>
      <div class="section">
        <h3>Colours</h3>
        <div
          v-for="t in palette"
          v-labelled
          :key="t"
          class="row"
          :title="TOKEN_DOC[t]"
          :data-look-color="t"
          @pointerenter="previewColour($event, t)"
          @pointerleave="emit('preview-color', null)"
        >
          <label>{{ TOKEN_LABEL[t] }}</label
          ><ColorField
            :token="t"
            clearable
            :tokens="look.tokens"
            :value="look.tokens[t]"
            :placeholder="THEME_TOKENS[doc.panel.theme][t]"
            @update="(c, done) => lookTokens(t, c, done)"
          />
        </div>
      </div>
      <div class="section">
        <h3>Fonts</h3>
        <div v-for="t in FONT_TOKENS" v-labelled :key="t" class="row" :title="TOKEN_DOC[t]">
          <label>{{ TOKEN_LABEL[t] }}</label
          ><select
            :value="look.tokens[t] ?? ''"
            :data-token="t"
            @change="lookTokens(t, ($event.target as HTMLSelectElement).value || null)"
          >
            <option value="">
              {{
                FONTS[THEME_TOKENS[doc.panel.theme][t]]?.title ?? THEME_TOKENS[doc.panel.theme][t]
              }}
              (theme)
            </option>
            <option v-for="(f, id) in FONTS" :key="id" :value="id">
              {{ f.title }} — {{ f.doc }}
            </option>
            <option v-for="a in fontAssets" :key="a.id" :value="a.id">{{ a.name }}</option>
          </select>
        </div>
      </div>
      <div class="section">
        <h3>Controls</h3>
        <div v-labelled class="row">
          <label>Kind</label
          ><select v-model="defaultSkinControl">
            <option v-for="c in CONTROL_KINDS" :key="c" :value="c">{{ c }}</option>
          </select>
        </div>
        <SkinEditor
          :control="defaultSkinControl"
          :value="look.skins[defaultSkinControl]"
          :assets="assets"
          :inherited="DEFAULT_SKIN[defaultSkinControl]"
          @update="
            (s: Skin | null, done: boolean) =>
              commit(
                [{ op: 'setLook', look: { skins: { [defaultSkinControl]: s } } }],
                'Control skins',
                done ? undefined : 'skins',
              )
          "
        />
      </div>
      <div class="section">
        <h3>CSS</h3>
        <CodeArea
          v-model="cssDraft"
          @keydown.escape="cancelCss"
          language="css"
          rows="5"
          class="code"
          placeholder="dk-knob::part(label) { letter-spacing: .2em }  ·  url(asset:ID) for pictures"
          data-testid="look-css"
          @change="
            cssChanged && commit([{ op: 'setLook', look: { css: cssDraft || null } }], 'CSS')
          "
        />
      </div>
    </template>

    <div v-if="screenable" class="section" data-testid="screen-part-section">
      <h3>Screen part</h3>
      <div class="muted small">
        Make these decorations a part of their own: saved to My parts, it puts the same screen on
        other plugins.
      </div>
      <button data-testid="make-screen-part" @click="makeScreenPart">Make a screen part</button>
    </div>
    <div v-if="facePart" class="section" data-testid="face-section">
      <h3>Part face</h3>
      <div class="muted small">
        Save the controls of {{ faceUse }} as the face of {{ facePart.name }}. Every use of this
        part with a face in the UI follows the same design.
      </div>
      <button class="primary as-written" data-testid="save-face" @click="saveFace">
        Save as {{ facePart.name }}'s face
      </button>
    </div>
    <div class="section">
      <h3>Layers</h3>
      <LayerList />
    </div>
  </div>
</template>

<style scoped>
.small,
.as-written {
  overflow-wrap: anywhere;
}
.row > label,
.plugin-inspector :deep(.skin-editor .row > label) {
  width: clamp(76px, 36%, 110px);
}
.row label.check {
  width: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.row input[type='text'],
.row input[type='number'],
.row select {
  flex: 1;
  min-width: 0;
}
.xywh {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  row-gap: 4px;
}
.geometry .number-field {
  position: relative;
}
.geometry :deep(.unit) {
  position: absolute;
  inset-inline-start: 7px;
  font-family: var(--font-control);
  text-transform: var(--case-control);
  pointer-events: none;
}
.geometry :deep(input) {
  padding-inline-start: 20px;
  text-align: right;
}
.background-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: -4px 0 4px;
}
.background-heading h3 {
  margin: 0;
}
.background-heading button {
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  font-size: 16px;
  background: transparent;
  box-shadow: none;
}
.background-modes {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 2px;
  padding: 2px;
  margin-bottom: 8px;
  border-radius: var(--radius-control);
  clip-path: var(--clip-control);
  background: var(--app-field);
}
.background-modes button {
  min-height: 26px;
  padding: 2px;
  border: 0;
  background: transparent;
  color: var(--text-muted);
  box-shadow: none;
}
.background-modes button[aria-pressed='true'] {
  background: var(--ink);
  color: var(--text-on-ink);
}
[data-look-color]:hover > label {
  color: var(--accent-text);
}
textarea {
  width: 100%;
  resize: vertical;
  margin: 4px 0;
  font-size: 13px;
}
.code {
  margin: 4px 0;
  border-radius: var(--radius-control);
  --code-bg: var(--field-fill);
  --code-font: 12px/1.45 var(--font-mono);
  --code-pad: 5px 7px;
  --code-resize: vertical;
}
.code-area {
  border: var(--field-line);
}
.sub {
  margin: 8px 0 2px;
  font-size: 12px;
  color: var(--text-muted);
  text-transform: var(--case-control);
  letter-spacing: 0.06em;
}
.grid3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
}
.multiple .row button {
  flex: 1;
}
.multiple button {
  padding: 4px 2px;
  font-size: 12px;
}
.flags {
  gap: 12px;
}
.small {
  font-size: 12px;
}
input[type='range'] {
  flex: 1;
  min-width: 0;
}
.code-error {
  color: var(--state-danger);
  white-space: pre-wrap;
  font-family: var(--font-mono);
}
</style>
