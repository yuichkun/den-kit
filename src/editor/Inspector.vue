<script setup lang="ts">
// The patch's inspector: what the selected module is and does, its label, copies
// (×N), inputs, part, face and My parts actions, or what several selected modules share.
import { computed, ref, watch } from 'vue';
import { fallbackPort, isParamInput, type ConfigDef, type PortDef } from '../work/catalog.ts';
import { publishedInputs } from '../work/bindings.ts';
import { isPluginOnly, type ConfigValue, type PatchEdge } from '../work/schema.ts';
import {
  RANGE_UNITS,
  membersOf,
  partInterface,
  resolvePartValue,
  scopeHere,
  usesOf,
} from '../work/parts.ts';
import type { PartParam } from '../work/schema.ts';
import { describeDiff } from '../work/library.ts';
import { describeFace } from '../work/face.ts';
import { faceOnPlugin } from '../screen/faces.ts';
import { useKeys, useSession } from './context.ts';
import { vLabelled } from './labelled.ts';
import { ControlError, controlFor, removableControl } from '../screen/controls.ts';
import { typed, dropWhenChanged } from './inspector-draft.ts';
import { typeGroup } from './grid-style.ts';
import { inputHelp, moduleHelp, settingHelp } from './module-help.ts';
import HelpLabel from './HelpLabel.vue';
import ConfigFields from './ConfigFields.vue';
import PublishedControl from './PublishedControl.vue';
import ValueField from './ValueField.vue';
import InputSelect from './InputSelect.vue';
import StackSection from './StackSection.vue';
import { stackable } from '../work/stacks.ts';
import { typeOfPath } from '../work/files.ts';
import { assetsOf } from '../work/ui.ts';

const emit = defineEmits<{ (e: 'edit-code', id: string): void }>();
const session = useSession();
const keyName = useKeys();
const node = computed(() => {
  if (session.selection.value.length !== 1) return;
  const selected = session.doc.value.nodes[session.selection.value[0]!];
  return selected && !isPluginOnly(selected) ? selected : undefined;
});
const published = computed(() => publishedInputs(session.doc.value, node.value?.id ?? ''));
const def = computed(() => (node.value ? session.catalog.find(node.value.type) : undefined));
const scope = computed(() =>
  node.value
    ? scopeHere(
        session.doc.value,
        session.catalog,
        session.partPath.value,
        node.value.id,
        session.validation.value,
      )
    : 'global',
);
const panel = ref<HTMLElement>();
const activeHelp = ref('');
const help = computed(() => def.value && moduleHelp(def.value));
const title = computed(() =>
  node.value?.type === 'kit.value'
    ? node.value.config.integer
      ? 'Int'
      : 'Float'
    : def.value?.title,
);
function toggleHelp(field: string) {
  activeHelp.value = activeHelp.value === field ? '' : field;
}
const label = ref('');
watch(
  node,
  n => {
    label.value = n?.label ?? '';
  },
  { immediate: true },
);
const typedLabel = typed();
dropWhenChanged(typedLabel, () => [node.value?.id, node.value?.label]);
function saveLabel() {
  const d = typedLabel.take();
  const n = d && session.doc.value.nodes[d.for];
  if (n && d.text !== (n.label ?? ''))
    commit([{ op: 'setLabel', node: n.id, label: d.text || null }]);
  label.value = node.value?.label ?? '';
}
function cancelLabel() {
  typedLabel.take();
  label.value = node.value?.label ?? '';
}
const issues = computed(() => {
  if (!node.value) return [];
  const path = session.partPath.value;
  const rank = { error: 0, warning: 1, info: 2 };
  return session.issues.value
    .filter(i =>
      path.length
        ? i.path?.[path.length] === node.value!.id && path.every((p, k) => i.path![k] === p)
        : i.node === node.value!.id,
    )
    .sort((a, b) => rank[a.severity] - rank[b.severity]);
});
const issuesToFix = computed(() => issues.value.filter(i => i.severity !== 'info'));
const notes = computed(() => issues.value.filter(i => i.severity === 'info'));
/** The inputs listed here. A grid's steps are set on the module; one with a cable in is listed, so the cable can be taken out. */
const inputGroups = computed(() => {
  const n = node.value;
  if (!n) return [];
  const steps = new Set(session.catalog.grid(n).flat());
  const incoming = new Map(
    Object.values(session.doc.value.edges)
      .filter(e => e.to.node === n.id)
      .map(e => [e.to.port, e]),
  );
  const rows = session.catalog
    .inputs(n)
    .filter(
      p =>
        (!p.hidden || (def.value?.kind === 'widget' && session.catalog.canGlide(n, p))) &&
        (!steps.has(p.id) || incoming.has(p.id)),
    )
    .map(p => {
      const cable = incoming.get(p.id);
      const editable = !cable && isParamInput(p, scope.value);
      const words = (p.label ?? p.id).split(/(?<=[a-z])(?=[A-Z])/);
      const removeControl = cable && removableControl(session.doc.value, session.catalog, cable);
      return {
        p,
        words,
        cable,
        fallback: fallbackPort(p, id => incoming.has(id)),
        removeControl,
        editable,
        glide: editable && session.catalog.canGlide(n, p),
      };
    });
  const params = rows.filter(row => row.editable);
  const connections = rows.filter(row => !row.editable);
  const face = session.catalog.face(n);
  const more = n.type === 'den.dynamics' ? params.filter(row => !face.includes(row.p.id)) : [];
  const main = more.length ? params.filter(row => !more.includes(row)) : params;
  return [
    { title: 'Parameters', rows: main, fold: '', note: '' },
    { title: 'Fine tuning', rows: more, fold: 'fine-tuning', note: String(more.length) },
    {
      title: 'Connections',
      rows: connections,
      fold: 'connections',
      note: incoming.size === 1 ? '1 input wired' : `${incoming.size} inputs wired`,
    },
  ]
    .filter(group => group.rows.length)
    .map(group => ({
      ...group,
      glide: group.rows.some(row => row.glide),
      target: group.rows.some(row => row.editable && !row.p.hidden),
    }));
});

function commit(...args: Parameters<typeof session.commit>) {
  const r = session.commit(...args);
  if (!r.ok) session.toast('warn', r.error.message);
  return r;
}
function setConfig(c: ConfigDef, value: ConfigValue | null, id = node.value!.id) {
  return commit([{ op: 'setConfig', node: id, key: c.id, value }]);
}
function expose(port: string) {
  let made;
  try {
    made = controlFor(session.doc.value, session.catalog, {
      node: node.value!.id,
      port,
      publish: true,
    });
  } catch (error) {
    if (error instanceof ControlError) {
      session.toast('warn', error.message);
      return;
    }
    throw error;
  }
  const r = commit(made.intents, { label: `Publish ${port}` });
  if (r.ok)
    session.toast(
      'info',
      made.placed
        ? `Added "${session.doc.value.nodes[made.id]?.label}" to the UI.`
        : `Added "${session.doc.value.nodes[made.id]?.label}" in the corner: the UI has no free space (make it bigger, or move things).`,
    );
}
function disconnect(cable: PatchEdge, keepControl: boolean) {
  const doc = session.doc.value;
  if (doc.edges[cable.id] !== cable) return;
  if (!keepControl && removableControl(doc, session.catalog, cable))
    commit([{ op: 'removeNode', id: cable.from.node }], { label: 'Remove UI control' });
  else commit([{ op: 'disconnect', id: cable.id }]);
}
const configDefs = computed(() => (def.value?.config ?? []).filter(c => c.kind !== 'asset'));
/** Configs that point at an asset: changing them sends the asset's samples, without recompiling. */
const assetDefs = computed(() => (def.value?.config ?? []).filter(c => c.kind === 'asset'));
const audioAssets = computed(() =>
  Object.keys(assetsOf(session.doc.value.files)).filter(p => typeOfPath(p).as === 'audio'),
);

// Initialize the disclosures on selection, not when an edit redraws the same module.
const settingsOpen = ref(false);
const connectionsOpen = ref(false);
const selectionKey = computed(() => session.loadEpoch.value + ':' + (node.value?.id ?? ''));
watch(
  selectionKey,
  () => {
    activeHelp.value = '';
    const groups = inputGroups.value;
    const connections = groups.find(g => g.fold === 'connections');
    connectionsOpen.value =
      !!connections && (connections.rows.length <= 3 || connections.rows.some(row => row.cable));
    settingsOpen.value =
      !!configDefs.value.length &&
      (def.value?.kind === 'widget' ||
        node.value?.type === 'den.samplePlayer' ||
        !groups.some(g => !g.fold));
    const scroll = panel.value?.closest('.inspector-scroll, .sidebar');
    if (scroll) scroll.scrollTop = 0;
  },
  { immediate: true },
);

const settingsHint = computed(() => {
  const n = node.value;
  if (!n) return '';
  const choice =
    configDefs.value.find(c => c.id === 'operation') ??
    configDefs.value.find(c => c.kind === 'enum');
  return choice ? String(session.catalog.config(n)[choice.id] ?? '') : '';
});

// ---- parts ---------------------------------------------------------------------------
/** The part a selected use stands for. */
const usedPart = computed(() =>
  node.value?.type === 'kit.part' && node.value.part
    ? session.doc.value.parts[node.value.part]
    : undefined,
);
/** The part the view is inside (what an empty selection shows). */
const here = computed(() =>
  session.scope.value ? session.doc.value.parts[session.scope.value] : undefined,
);
/** The part whose settings are shown: the selected use's, or the one we are inside. */
const shown = computed(
  () =>
    usedPart.value ??
    (!node.value && session.selection.value.length === 0 ? here.value : undefined),
);
const partName = ref(''),
  partDoc = ref('');
watch(
  shown,
  p => {
    partName.value = p?.name ?? '';
    partDoc.value = p?.doc ?? '';
  },
  { immediate: true },
);
const usesOfShown = computed(() => (shown.value ? usesOf(session.doc.value, shown.value.id) : []));
const insideCount = computed(() =>
  shown.value
    ? membersOf(session.doc.value, shown.value.id).filter(
        n => !['kit.partIn', 'kit.partOut'].includes(n.type),
      ).length
    : 0,
);
const soloPath = computed(() =>
  usedPart.value ? [...session.partPath.value, node.value!.id] : [...session.partPath.value],
);
const alone = computed(() => JSON.stringify(session.solo.value) === JSON.stringify(soloPath.value));
const typedName = typed(),
  typedDoc = typed();
dropWhenChanged(typedName, () => [shown.value?.id, shown.value?.name]);
dropWhenChanged(typedDoc, () => [shown.value?.id, shown.value?.doc]);
function rename() {
  const d = typedName.take();
  const p = d && session.doc.value.parts[d.for];
  if (p && d.text.trim() && d.text !== p.name)
    commit([{ op: 'updatePart', part: p.id, name: d.text }], {
      label: 'Rename part',
    });
}
function cancelRename() {
  typedName.take();
  partName.value = shown.value?.name ?? '';
}
function describe() {
  const d = typedDoc.take();
  const p = d && session.doc.value.parts[d.for];
  if (p && d.text !== (p.doc ?? ''))
    commit([{ op: 'updatePart', part: p.id, doc: d.text || null }], {
      label: 'Describe part',
    });
}
function cancelDescribe() {
  typedDoc.take();
  partDoc.value = shown.value?.doc ?? '';
}
function unpack() {
  const r = commit([{ op: 'unpackPart', node: node.value!.id }], { label: 'Unpack a part' });
  if (r.ok) session.select(r.created);
}
function detach() {
  commit([{ op: 'detachPart', node: node.value!.id }], { label: 'Own copy of a part' });
}
/** Inside a part: is this knob one of the part's parameters? */
const paramOf = (p: PortDef) =>
  node.value?.inside
    ? session.doc.value.parts[node.value.inside]?.params.find(
        q => q.node === node.value!.id && q.port === p.id,
      )
    : undefined;
function valueField(p: PortDef) {
  const doc = session.doc.value;
  const ref = { node: node.value!.id, port: p.id };
  const { target, value } = resolvePartValue(doc, session.partPath.value, ref);
  const port =
    target.node === ref.node
      ? p
      : (session.catalog.input(doc.nodes[target.node]!, target.port) ?? { ...p, id: target.port });
  return { node: target.node, port, value };
}
function toggleParam(p: PortDef) {
  const part = node.value!.inside!;
  const param = paramOf(p);
  commit(
    [
      param
        ? { op: 'removeParam', part, id: param.id }
        : { op: 'addParam', part, node: node.value!.id, port: p.id },
    ],
    { label: param ? 'Hide a parameter' : 'Show a knob on the part' },
  );
}
/** Where a cable comes from, said plainly (a part's input by its name). */
function sourceName(from: { node: string; port: string }) {
  const n = session.doc.value.nodes[from.node];
  if (n?.type === 'kit.partIn' && n.inside)
    return `the part's input "${session.doc.value.parts[n.inside]?.inputs.find(p => p.node === n.id)?.id ?? '?'}"`;
  return `${from.node}.${from.port}`;
}
/** Keep the precise port in the tooltip, and show the same name as on the module. */
function sourceLabel(from: { node: string; port: string }) {
  const source = session.doc.value.nodes[from.node];
  if (!source || source.type === 'kit.partIn') return sourceName(from);
  const name =
    source.label ??
    (source.part ? session.doc.value.parts[source.part]?.name : undefined) ??
    session.catalog.find(source.type)?.title ??
    source.id;
  const outputs = session.catalog.outputs(source);
  return outputs.length === 1
    ? name
    : `${name} · ${outputs.find(p => p.id === from.port)?.label ?? from.port}`;
}
function removeParam(id: string) {
  if (shown.value)
    commit([{ op: 'removeParam', part: shown.value.id, id }], { label: 'Hide a parameter' });
}
// A parameter's knob range (its own, or the knob's inside): where its knob turns and in what unit.
const paramPorts = computed(() =>
  shown.value
    ? new Map(
        partInterface(session.doc.value, session.catalog, shown.value).inputs.map(p => [p.id, p]),
      )
    : new Map<string, PortDef>(),
);
function rangeOf(p: PartParam) {
  const port = paramPorts.value.get(p.id);
  if (!port || port.type === 'gate') return null;
  return {
    min: port.uiMin ?? port.min ?? 0,
    max: port.uiMax ?? port.max ?? 1,
    unit: port.unit ?? '',
  };
}
function setRange(p: PartParam, key: 'min' | 'max' | 'unit', e: Event) {
  const now = rangeOf(p),
    raw = (e.target as HTMLInputElement | HTMLSelectElement).value;
  if (!now || !shown.value) return;
  const next = {
    ...p.range,
    min: now.min,
    max: now.max,
    unit: now.unit,
    [key]: key === 'unit' ? raw : Number(raw),
  };
  const field = e.target as HTMLInputElement | HTMLSelectElement;
  // A refused range (not a number, upside down, outside the knob inside) says why and shows what the range still is.
  if (key !== 'unit' && (raw.trim() === '' || !Number.isFinite(next[key]))) {
    field.value = String(now[key]);
    return;
  }
  const r = commit([{ op: 'updatePart', part: shown.value.id, ranges: { [p.id]: next } }], {
    label: `Range of ${p.label ?? p.id}`,
  });
  if (!r.ok) field.value = String(now[key]);
}
function resetRange(p: PartParam) {
  if (shown.value)
    commit([{ op: 'updatePart', part: shown.value.id, ranges: { [p.id]: null } }], {
      label: `Range of ${p.label ?? p.id}`,
    });
}
// ---- My parts ----
/** Where the shown part stands with My parts (read again when the patch or My parts change). */
const mine = computed(() => {
  void session.doc.value;
  void session.myParts.value;
  return shown.value ? session.myPartStatus(shown.value.id) : null;
});
// ---- faces ----
const faceText = computed(() =>
  usedPart.value && node.value
    ? describeFace(usedPart.value, session.catalog.inputs(node.value))
    : '',
);
const faceOn = computed(() =>
  node.value ? faceOnPlugin(session.doc.value, node.value.id).length > 0 : false,
);
function putFace() {
  const r = session.putFace(node.value!.id);
  session.toast(r.ok ? 'info' : 'warn', r.message);
}
function resetFace() {
  commit([{ op: 'updatePart', part: usedPart.value!.id, face: null }], { label: 'Default face' });
}
function updateMine() {
  const r = session.updateFromMyParts(shown.value!.id);
  session.toast(r.ok ? 'info' : 'warn', r.message);
}
</script>

<template>
  <div ref="panel" class="inspector" data-testid="inspector">
    <div v-if="node && def && help" class="section overview" :class="'cat-' + typeGroup(def)">
      <div class="identity">
        <h2 class="mname">
          {{ node.label ?? usedPart?.name ?? title }}
          <span v-if="node.label && node.label !== title" class="muted"
            >({{ usedPart ? 'part' : title }})</span
          >
        </h2>
        <div class="msub">
          <span class="mono">{{ node.id }}</span
          >{{ scope === 'voice' ? ' · runs per voice' : ''
          }}<template v-if="node.inside">
            · inside {{ session.doc.value.parts[node.inside]?.name }}</template
          >
        </div>
      </div>
      <p class="summary">{{ usedPart?.doc || help.summary }}</p>
      <details
        v-if="help.tip || (def.doc && !usedPart)"
        :key="selectionKey"
        class="guide"
        data-testid="module-guide"
      >
        <summary>
          <svg
            width="15"
            height="15"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.4"
            aria-hidden="true"
          >
            <path d="M8 4Q5 2 1.5 3V13Q5 12 8 14Q11 12 14.5 13V3Q11 2 8 4V14" />
          </svg>
          How it works
        </summary>
        <p v-if="help.tip">{{ help.tip }}</p>
        <details v-if="def.doc && !usedPart" class="technical">
          <summary>Technical notes</summary>
          <p>{{ def.doc }}</p>
        </details>
      </details>
      <div
        v-if="node.type === 'kit.audioIn'"
        v-labelled
        class="row"
        title="What this effect patch hears while you try it"
      >
        <label>Input</label><InputSelect />
      </div>
    </div>
    <div
      v-if="issues.length || def?.kind === 'codebox'"
      class="section feedback"
      :class="{
        'timing-warning': issuesToFix.length === 1 && issuesToFix[0]?.code === 'delay-timing',
      }"
    >
      <div v-for="(i, k) in issuesToFix" :key="k" class="issue" :class="i.severity">
        <span class="sev">{{ i.severity === 'error' ? 'Error' : 'Warning' }}</span>
        <span
          >{{ i.message }}<template v-if="i.line"> (line {{ i.line }})</template></span
        >
      </div>
      <button
        v-if="node && def?.kind === 'codebox'"
        class="primary"
        @click="emit('edit-code', node.id)"
      >
        Edit code
      </button>
      <div v-for="(note, k) in notes" :key="note.code + k" class="issue info">
        {{ note.message }}<template v-if="note.line"> (line {{ note.line }})</template>
      </div>
    </div>
    <div v-if="shown" class="section" data-testid="part-inspector">
      <h3>Part</h3>
      <div v-labelled class="row">
        <label>Name</label
        ><input
          v-model="partName"
          type="text"
          data-testid="part-name"
          @input="typedName.input(shown.id, $event)"
          @change="rename"
          @keydown.escape="cancelRename"
        />
      </div>
      <textarea
        v-model="partDoc"
        rows="2"
        class="pdoc"
        placeholder="What it does (the AI reads this too)"
        data-testid="part-doc"
        @input="typedDoc.input(shown.id, $event)"
        @change="describe"
        @keydown.escape="cancelDescribe"
      />
      <div class="muted small-text">
        {{ insideCount }} module{{ insideCount === 1 ? '' : 's' }} inside · used
        {{ usesOfShown.length }} time{{ usesOfShown.length === 1 ? '' : 's'
        }}<template v-if="usesOfShown.length > 1">
          ({{ usesOfShown.map(n => n.id).join(', ') }})</template
        >. Edits inside change every use; each use keeps its own parameter values.
      </div>
      <div class="buttons">
        <button
          v-if="usedPart"
          class="primary"
          data-testid="part-enter"
          @click="session.enterPart(node!.id)"
        >
          Go inside <span class="kbd-hint">↵</span>
        </button>
        <button v-else data-testid="part-leave" @click="session.leavePart()">
          Go out <span class="kbd-hint">Esc</span>
        </button>
        <button
          :class="{ on: alone }"
          data-testid="part-alone"
          @click="session.setSolo(alone ? null : soloPath)"
        >
          {{ alone ? 'Hear everything' : 'Hear alone' }}
        </button>
        <template v-if="usedPart">
          <button
            data-testid="part-unpack"
            :title="`Put the modules back in place of this part (${keyName('mod+shift+G')})`"
            @click="unpack"
          >
            Unpack <span class="kbd-hint">{{ keyName('mod+shift+G') }}</span>
          </button>
          <button
            data-testid="part-detach"
            :disabled="usesOfShown.length < 2"
            :title="
              usesOfShown.length < 2
                ? 'Used only here: it is already its own'
                : 'Give this use its own copy: edits inside it then change only this one'
            "
            @click="detach"
          >
            Own copy
          </button>
        </template>
      </div>
      <div v-if="usedPart && node" class="face" data-testid="part-face">
        <div class="muted small-text">
          Face: {{ faceText }}<template v-if="faceOn"> · in the UI</template>
        </div>
        <div v-if="node.inside" class="muted small-text">
          Add faces to the UI from the main patch.
        </div>
        <div v-else class="buttons">
          <button
            data-testid="part-face-put"
            :title="'Put this use\'s controls (its parameters) and decorations in the UI together; again puts the current face in place of the one there'"
            @click="putFace"
          >
            {{ faceOn ? 'Update face in UI' : 'Add face to UI' }}
          </button>
          <button
            v-if="usedPart.face"
            data-testid="part-face-reset"
            title="Back to the default face (its name over a knob per parameter)"
            @click="resetFace"
          >
            Default face
          </button>
        </div>
      </div>
      <div class="mine" data-testid="my-part">
        <div v-if="mine?.entry" class="muted small-text" data-testid="my-part-status">
          ★ From My parts: {{ mine.entry.name }} v{{ mine.version
          }}<template v-if="mine.changedHere"> · changed here since</template>
        </div>
        <div v-else-if="shown.from" class="muted small-text" data-testid="my-part-status">
          ★ Came from My parts (“{{ shown.from.id }}” is no longer there).
        </div>
        <div v-if="mine?.newer" class="newer" data-testid="my-part-newer">
          <div>
            v{{ mine.newer.version }} is in My parts:
            {{ mine.diff ? describeDiff(mine.diff) : '' }}.<template v-if="mine.changedHere">
              Updating replaces what was changed here.</template
            >
          </div>
          <button class="primary" data-testid="my-part-update" @click="updateMine">
            Update to v{{ mine.newer.version }}
          </button>
        </div>
        <button
          data-testid="my-part-save"
          :title="
            mine?.entry
              ? 'Save what this part is now as a new version in My parts (other patches are offered the update)'
              : 'Keep this part in My parts: every patch can place it from the palette'
          "
          @click="session.saveToMyParts(shown.id)"
        >
          {{
            mine?.entry
              ? `Save as v${(mine.entry.versions.at(-1)?.version ?? 0) + 1}`
              : 'Save to My parts'
          }}
        </button>
      </div>
      <div v-if="!usedPart && shown.params.length" class="plist">
        <div class="muted small-text">Parameters (each use has its own value):</div>
        <template v-for="p in shown.params" :key="p.id">
          <div class="prow" :data-param-row="p.id">
            <span>◆ {{ p.label ?? p.id }}</span
            ><span class="muted mono">{{ p.node }}.{{ p.port }}</span
            ><button class="small" title="Hide from the part" @click="removeParam(p.id)">×</button>
          </div>
          <div
            v-if="rangeOf(p)"
            class="prange"
            :data-param-range="p.id"
            :title="
              p.range
                ? 'Its own knob range'
                : 'The range of the knob inside (type to give it its own)'
            "
          >
            <input
              type="number"
              step="any"
              :value="rangeOf(p)!.min"
              aria-label="Knob from"
              data-range="min"
              @change="setRange(p, 'min', $event)"
            />
            <span class="muted">–</span>
            <input
              type="number"
              step="any"
              :value="rangeOf(p)!.max"
              aria-label="Knob to"
              data-range="max"
              @change="setRange(p, 'max', $event)"
            />
            <select
              :value="rangeOf(p)!.unit"
              aria-label="Unit"
              data-range="unit"
              @change="setRange(p, 'unit', $event)"
            >
              <option v-for="u in RANGE_UNITS" :key="u" :value="u">{{ u || '—' }}</option>
            </select>
            <button
              v-if="p.range"
              class="small"
              title="Back to the knob's own range"
              data-range="reset"
              @click="resetRange(p)"
            >
              ↺
            </button>
          </div>
        </template>
      </div>
      <div v-else-if="!usedPart" class="muted small-text">
        No parameters yet: select a module here and press ◇ next to a knob to show it on the part.
      </div>
    </div>
    <template v-if="node && def">
      <div v-if="def.kind === 'widget'" class="section">
        <h3>UI</h3>
        <PublishedControl :control="node" />
      </div>
      <div v-if="assetDefs.length" class="section">
        <h3>Files</h3>
        <div v-for="c in assetDefs" v-labelled :key="c.id" class="row" :title="c.doc">
          <HelpLabel
            v-if="settingHelp(node.type, c)"
            :name="c.label ?? c.id"
            :field="'setting:' + c.id"
            :expanded="activeHelp === 'setting:' + c.id"
            @toggle="toggleHelp('setting:' + c.id)"
          />
          <label v-else>{{ c.label ?? c.id }}</label>
          <select
            :value="String(node.config[c.id] ?? '')"
            :data-config="c.id"
            @change="setConfig(c, ($event.target as HTMLSelectElement).value)"
          >
            <option value="">{{ audioAssets.length ? '—' : 'No audio assets yet' }}</option>
            <option v-for="path in audioAssets" :key="path" :value="path">
              {{ path.slice('assets/'.length) }}
            </option>
          </select>
          <p v-if="activeHelp === 'setting:' + c.id" class="field-hint">
            {{ settingHelp(node.type, c) }}
          </p>
        </div>
      </div>
      <component
        v-for="group in inputGroups"
        :key="selectionKey + group.title"
        :is="group.fold ? 'details' : 'div'"
        class="section"
        :class="{ fold: !!group.fold }"
        :data-testid="group.fold || 'parameters'"
        :open="group.fold === 'connections' && connectionsOpen"
      >
        <summary v-if="group.fold">
          {{ group.title }}<span>{{ group.note }}</span>
        </summary>
        <div class="inputs" :class="{ 'fold-body': !!group.fold }">
          <h3 v-if="group.fold !== 'connections'">Parameters</h3>
          <span v-if="group.glide" class="column glide">Glide</span>
          <span v-if="group.target" class="column target">{{ node.inside ? 'Part' : 'UI' }}</span>
          <div
            v-for="{ p, words, cable, fallback, removeControl, editable, glide } in group.rows"
            v-labelled
            :key="p.id"
            class="row"
            :title="p.doc"
          >
            <HelpLabel
              :name="p.label ?? p.id"
              :field="p.id"
              :expanded="activeHelp === p.id"
              @toggle="toggleHelp(p.id)"
              ><template v-for="(word, index) in words" :key="index"
                ><wbr v-if="index" />{{ word }}</template
              ></HelpLabel
            >
            <template v-if="cable">
              <span class="source" :title="sourceName(cable.from)"
                >← {{ sourceLabel(cable.from) }}</span
              >
              <button
                class="action target"
                :aria-label="
                  removeControl
                    ? `Remove ${cable.from.node} and disconnect ${p.label ?? p.id}`
                    : `Disconnect ${p.label ?? p.id} from ${sourceName(cable.from)}`
                "
                :title="
                  removeControl
                    ? `Remove ${cable.from.node} from the patch and the UI. ${keyName('alt+click')} to disconnect only.`
                    : 'Disconnect'
                "
                @click="disconnect(cable, !removeControl || $event.altKey)"
              >
                ×
              </button>
            </template>
            <template v-else-if="editable">
              <ValueField v-bind="valueField(p)" />
              <button
                v-if="glide"
                class="action glide"
                :aria-label="`Glide ${p.label ?? p.id}`"
                :aria-pressed="!node.stepped?.includes(p.id)"
                :data-glide="p.id"
                title="Glide to a new value over 15 ms"
                @click="
                  commit([
                    {
                      op: 'setGlide',
                      node: node.id,
                      port: p.id,
                      glide: !!node.stepped?.includes(p.id),
                    },
                  ])
                "
              >
                <span aria-hidden="true"
                  ><svg viewBox="0 0 16 16" width="14" height="14">
                    <path
                      d="M3 8l3 3 7-7"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                    /></svg
                ></span>
              </button>
              <button
                v-if="node.inside && !p.hidden"
                class="action target ptoggle"
                :aria-label="`Show ${p.label ?? p.id} on the part`"
                :aria-pressed="!!paramOf(p)"
                :data-param-toggle="p.id"
                :title="
                  paramOf(p)
                    ? 'Shown on the part: each use has its own value. Click to hide.'
                    : 'Show this knob on the part (each use gets its own value)'
                "
                @click="toggleParam(p)"
              >
                {{ paramOf(p) ? '◆' : '◇' }}
              </button>
              <button
                v-else-if="published.has(p.id)"
                class="action target published"
                :data-published="p.id"
                :aria-label="`Unpublish ${p.label ?? p.id}`"
                :title="`Unpublish ${published.get(p.id)!.label ?? p.id} from the UI`"
                @click="
                  commit([{ op: 'removeNode', id: published.get(p.id)!.id }], {
                    label: 'Unpublish input',
                  })
                "
              >
                <i class="ui-mark" aria-hidden="true"></i>
              </button>
              <button
                v-else-if="!node.inside && !p.hidden"
                class="action target"
                :aria-label="`Add ${p.label ?? p.id} to UI`"
                :data-expose="p.id"
                title="Add a control for this input to the UI"
                @click="expose(p.id)"
              >
                +
              </button>
            </template>
            <span v-else class="muted fallback">{{
              p.binding
                ? `follows ${p.binding}`
                : fallback
                  ? `uses ${fallback}`
                  : usedPart && p.role === 'audio'
                    ? 'not connected'
                    : p.role === 'audio'
                      ? 'silent'
                      : String(p.default)
            }}</span>
            <p v-if="activeHelp === p.id" class="field-hint" :data-help-for="p.id">
              {{ inputHelp(node.type, p) }}
              <template v-if="cable">Connected to {{ sourceName(cable.from) }}.</template>
            </p>
          </div>
        </div>
      </component>
      <div v-if="published.size" class="section">
        <h3>UI</h3>
        <PublishedControl
          v-for="control of published.values()"
          :key="control.id"
          :control="control"
        />
      </div>
      <details
        :key="selectionKey"
        class="section fold"
        data-testid="module-settings"
        :open="settingsOpen"
      >
        <summary>
          Module settings <span class="as-written">{{ settingsHint }}</span>
        </summary>
        <div class="fold-body">
          <div v-labelled class="row">
            <label>Label</label
            ><input
              v-model="label"
              type="text"
              @input="typedLabel.input(node.id, $event)"
              @change="saveLabel"
              @keydown.escape="cancelLabel"
            />
          </div>

          <template v-if="configDefs.length">
            <div class="muted config-note">Changing these settings recompiles the sound.</div>
            <ConfigFields :node="node" v-model:help="activeHelp" />
          </template>
        </div>
      </details>
      <StackSection v-if="stackable(session.catalog, node.type)" :node="node" />
    </template>
    <div v-else-if="session.selection.value.length > 1" class="section">
      <h3>{{ session.selection.value.length }} modules selected</h3>
      <div class="muted">
        Make a part ({{ keyName('mod+G') }}), delete, copy ({{ keyName('mod+C') }}) or duplicate ({{
          keyName('mod+D')
        }}).
      </div>
    </div>
    <div v-else-if="!shown" class="section empty">
      <div class="muted">Select a module to see all of its settings.</div>
    </div>
  </div>
</template>

<style scoped>
.inspector {
  --name-width: clamp(55px, 100% - 152px, 140px);
  overflow-wrap: anywhere;
}

.identity {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 3px 10px;
}
.mname {
  min-width: 0;
  margin: 0;
  padding-left: 10px;
  border-left: 5px solid var(--c);
  color: var(--text-primary);
  font: var(--weight-title) 18px/1.22 var(--font-ui);
}
.mname .muted {
  font-size: 13px;
  font-weight: 500;
}
.msub {
  color: var(--text-muted);
  min-width: 0;
  font-size: 12px;
}
.mono {
  font-family: var(--font-mono);
}
.overview .summary {
  margin: 8px 0 0;
  font-size: 14px;
  line-height: 1.5;
  text-wrap: pretty;
}
.guide {
  margin-top: 6px;
}
.guide summary {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
  color: var(--accent-text);
  font-size: 12px;
  font-weight: 600;
  min-height: 24px;
  font-family: var(--font-control);
  text-transform: var(--case-control);
  letter-spacing: var(--tracking-control);
}
.guide summary::-webkit-details-marker {
  display: none;
}
.guide summary:hover {
  text-decoration: underline;
}
.guide summary::after {
  content: '';
  width: 5px;
  height: 5px;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: rotate(45deg);
  margin: -3px 3px 0;
}
.guide[open] > summary::after,
.technical[open] > summary::after {
  transform: rotate(225deg);
  margin-top: 3px;
}
.guide p {
  margin: 5px 0;
  font-size: 14px;
  line-height: 1.5;
}
.technical summary {
  color: var(--text-muted);
}
.technical p {
  font-size: 13px;
}
.config-note {
  font-size: 12px;
  line-height: 1.45;
  margin: 10px 0 6px;
}
.feedback {
  display: grid;
  gap: 8px;
  background: var(--app-chrome);
}
.feedback button {
  justify-self: start;
}
.feedback .issue {
  display: block;
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 13px;
}
.feedback .issue .sev {
  display: block;
  width: auto;
  font: 600 12px/1.4 var(--font-control);
  text-transform: var(--case-control);
  letter-spacing: var(--tracking-control);
  margin-bottom: 3px;
}
.feedback .issue.info {
  color: var(--text-muted);
  font-size: 12px;
}
.feedback .issue:is(.error, .warning) {
  --severity: var(--state-warn);
  padding: 9px 10px;
  border-left: 3px solid var(--severity);
  background: color-mix(in srgb, var(--severity) 7%, var(--app-chrome));
  border-radius: var(--radius-control);
}
.feedback .issue.error {
  --severity: var(--state-danger);
}
@media (min-height: 560px) {
  .timing-warning {
    position: sticky;
    z-index: 1;
    top: 0;
    max-height: 25vh;
    overflow-y: auto;
  }
}
.small {
  padding: 0 6px;
  font-size: 11px;
}
/* An input shares its columns with every other input and the headings. Only names and
   descriptions wrap, so the controls stay together even when the panel is narrow. */
.row {
  column-gap: 3px;
  flex-wrap: wrap;
}
.row > label,
.row > .help-label {
  width: var(--name-width);
}
.inputs {
  display: grid;
  grid-template-columns: minmax(0, var(--name-width)) minmax(84px, 1fr) min-content min-content;
  gap: 4px 3px;
}
.inputs h3 {
  grid-column: 1 / 3;
  margin: 0 0 4px;
}
.inputs .column {
  text-align: center;
  color: var(--text-muted);
  font-family: var(--font-control);
  font-weight: 600;
  font-size: 11px;
  text-transform: var(--case-control);
  letter-spacing: var(--tracking-control);
  white-space: nowrap;
}
.inputs .column.glide {
  padding-inline: 2px;
}
.inputs .row {
  display: grid;
  grid-column: 1 / -1;
  grid-template-columns: subgrid;
  column-gap: inherit;
  min-height: 24px;
  margin: 0;
}
.inputs .row > .help-label {
  width: auto;
  overflow: visible;
  font-size: 12px;
}
.source {
  grid-column: 2 / 4;
  color: var(--accent-text);
}
.fallback {
  grid-column: 2 / -1;
}
.glide {
  grid-column: 3;
}
.target {
  grid-column: 4;
}
.inputs .action {
  display: grid;
  place-items: center;
  justify-self: center;
  width: 26px;
  height: 26px;
  border: 0;
  padding: 0;
  font-size: 18px;
  line-height: 1;
  background: transparent;
}
.inputs .action:hover {
  background: color-mix(in srgb, var(--text-primary) 8%, var(--app-chrome));
}
.action.published {
  color: var(--text-on-ink);
  background: var(--ink);
}
.action.published .ui-mark {
  width: 16px;
  height: 16px;
}
.inputs .action.published:hover {
  color: var(--text-primary);
}
.action.glide span {
  display: grid;
  border: 1px solid var(--text-muted);
  border-radius: var(--radius-control);
  color: transparent;
}
.row select,
.row input[type='number'],
.row input[type='text'] {
  flex: 1;
  min-width: 0;
}
.row input[type='number']::placeholder {
  color: var(--text-muted);
}
.pdoc {
  width: 100%;
  box-sizing: border-box;
  margin: 4px 0;
  font-size: 12px;
  resize: vertical;
}
.small-text {
  font-size: 11.5px;
  margin: 2px 0 6px;
}
.buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 4px;
}
.buttons button.on,
.glide[aria-pressed='true'] span {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--text-on-accent);
}
.plist {
  margin-top: 8px;
}
.prow {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  padding: 2px 0;
}
.prow .mono {
  font-size: 11px;
  flex: 1;
}
.prange {
  display: flex;
  align-items: center;
  gap: 4px;
  margin: 0 0 4px 16px;
  font-size: 11px;
}
.prange input {
  flex: 1;
  min-width: 0;
  font-size: 11px;
  padding: 1px 4px;
}
.prange select {
  font-size: 11px;
}
.ptoggle {
  color: var(--accent-text);
}
.ptoggle[aria-pressed='true'] {
  background: color-mix(in srgb, var(--selection) 20%, transparent);
}
.face {
  margin-top: 8px;
}
.mine {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}
.newer {
  background: color-mix(in srgb, var(--state-warn) 8%, transparent);
  border: 1px solid color-mix(in srgb, var(--state-warn) 33%, transparent);
  border-radius: var(--radius-control);
  padding: 6px 8px;
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
</style>
