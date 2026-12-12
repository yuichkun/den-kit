<script setup lang="ts">
// The patch's inspector: what the selected module is and does, its label, copies
// (×N), inputs, part, face and My parts actions, or what several selected modules share.
import { computed, ref, watch } from 'vue';
import { isParamInput, type ConfigDef, type PortDef } from '../work/catalog.ts';
import type { ConfigValue, PatchEdge } from '../work/schema.ts';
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
import { composing } from './keys.ts';
import { vLabelled } from './labelled.ts';
import { ControlError, controlFor, removableControl } from '../screen/controls.ts';
import ValueField from './ValueField.vue';
import InputSelect from './InputSelect.vue';
import StackSection from './StackSection.vue';
import { stackable } from '../work/stacks.ts';
import { typeOfPath } from '../work/files.ts';
import { assetsOf } from '../work/ui.ts';

const emit = defineEmits<{ (e: 'edit-code', id: string): void }>();
const session = useSession();
const keyName = useKeys();
const node = computed(() =>
  session.selection.value.length === 1
    ? session.doc.value.nodes[session.selection.value[0]!]
    : undefined,
);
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
const label = ref('');
watch(
  node,
  n => {
    label.value = n?.label ?? '';
  },
  { immediate: true },
);
/**
 * Text typed in a field, kept with the module or part it was typed for: a press on the
 * empty patch empties the selection before the field's change arrives, and the change saves it
 * there. Esc drops it, and the field shows what the work has again. So does a change of the
 * work to what the field shows (the AI's, an undo), which never leaves text the person no
 * longer sees to be saved over it.
 */
function typed() {
  let draft: { for: string; text: string } | null = null;
  return {
    input(id: string, e: Event) {
      draft = { for: id, text: (e.target as HTMLInputElement | HTMLTextAreaElement).value };
    },
    take() {
      const d = draft;
      draft = null;
      return d;
    },
    drop(id: string) {
      if (draft?.for === id) draft = null;
    },
  };
}
/** Drops what was typed for a module or part when the work changes what its field shows (`shows`: its id and the text). */
function dropWhenChanged(
  field: ReturnType<typeof typed>,
  shows: () => readonly [id: string | undefined, text: string | undefined],
) {
  watch(shows, ([id, text], [was, wasText]) => {
    // Another module or part in the field is not a change of the work: the text stays for the one it was typed for.
    if (id !== undefined && id === was && text !== wasText) field.drop(id);
  });
}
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
  return session.issues.value.filter(i =>
    path.length
      ? i.path?.[path.length] === node.value!.id && path.every((p, k) => i.path![k] === p)
      : i.node === node.value!.id,
  );
});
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
        removeControl,
        editable,
        glide: editable && session.catalog.canGlide(n, p),
      };
    });
  const params = rows.filter(row => row.editable);
  return [
    { title: 'Inputs', rows: rows.filter(row => !row.editable) },
    {
      title: 'Parameters',
      rows: params,
      glide: params.some(row => row.glide),
      target: params.some(row => !row.p.hidden),
    },
  ].filter(group => group.rows.length);
});

function commit(...args: Parameters<typeof session.commit>) {
  const r = session.commit(...args);
  if (!r.ok) session.toast('warn', r.error.message);
  return r;
}
function setConfig(c: ConfigDef, value: ConfigValue | null, id = node.value!.id) {
  return commit([{ op: 'setConfig', node: id, key: c.id, value }]);
}
/** A number typed in a setting's field, saved for the module it was typed for (as a name is).
 * An incomplete number in an initially empty field blurs without a change event. */
const typedConfig = typed();
const savedConfig = computed(() => node.value && JSON.stringify(node.value.config));
const effectiveConfig = computed(() => node.value && session.catalog.config(node.value));
dropWhenChanged(typedConfig, () => [node.value?.id, savedConfig.value]);
function restoreConfig(c: ConfigDef, e: Event, n = node.value) {
  const field = e.target as HTMLInputElement;
  field.value = String(n ? (session.catalog.config(n)[c.id] ?? '') : '');
}
function cancelConfig(c: ConfigDef, e: KeyboardEvent) {
  if (composing(e)) return;
  typedConfig.take();
  restoreConfig(c, e);
}
function saveConfig(c: ConfigDef, e: Event) {
  const d = typedConfig.take();
  const n = d && session.doc.value.nodes[d.for];
  if (!n) return;
  const value = d.text.trim() === '' ? null : Number(d.text);
  const valid =
    value === null
      ? c.default === undefined && !(e.target as HTMLInputElement).validity.badInput
      : Number.isFinite(value);
  if (valid && setConfig(c, value, n.id).ok) return;
  restoreConfig(c, e, n);
}
function expose(port: string) {
  let made;
  try {
    made = controlFor(session.doc.value, session.catalog, {
      node: node.value!.id,
      port,
      fromInspector: true,
    });
  } catch (error) {
    if (error instanceof ControlError) {
      session.toast('warn', error.message);
      return;
    }
    throw error;
  }
  const r = commit(made.intents, { label: `Expose ${port} to panel` });
  if (r.ok)
    session.toast(
      'info',
      made.placed
        ? `Added "${session.doc.value.nodes[made.id]?.label}" to the plugin.`
        : `Added "${session.doc.value.nodes[made.id]?.label}" in the corner: the plugin has no free space (make it bigger, or move things).`,
    );
}
function disconnect(cable: PatchEdge, keepControl: boolean) {
  const doc = session.doc.value;
  if (doc.edges[cable.id] !== cable) return;
  if (!keepControl && removableControl(doc, session.catalog, cable))
    commit([{ op: 'removeNode', id: cable.from.node }], { label: 'Remove plugin control' });
  else commit([{ op: 'disconnect', id: cable.id }]);
}
const configDefs = computed(() => (def.value?.config ?? []).filter(c => c.kind !== 'asset'));
/** Configs that point at an asset: changing them sends the asset's samples, without recompiling. */
const assetDefs = computed(() => (def.value?.config ?? []).filter(c => c.kind === 'asset'));
const audioAssets = computed(() =>
  Object.keys(assetsOf(session.doc.value.files)).filter(p => typeOfPath(p).as === 'audio'),
);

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
  <div class="inspector" data-testid="inspector">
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
          Face: {{ faceText }}<template v-if="faceOn"> · on the plugin</template>
        </div>
        <div v-if="node.inside" class="muted small-text">
          Faces go on the plugin from uses in the main patch.
        </div>
        <div v-else class="buttons">
          <button
            data-testid="part-face-put"
            :title="'Put this use\'s controls (its parameters) and decorations on the plugin, together; again puts the current face in place of the one there'"
            @click="putFace"
          >
            {{ faceOn ? 'Update face on plugin' : 'Put face on plugin' }}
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
      <div class="section">
        <h3>{{ usedPart ? 'This use' : 'Module' }}</h3>
        <div class="mname">
          {{ node.label ?? usedPart?.name ?? def.title }}
          <span v-if="usedPart || (node.label && node.label !== def.title)" class="muted"
            >({{ usedPart ? 'part' : def.title }})</span
          >
        </div>
        <div class="msub">
          <span class="mono">{{ node.id }}</span
          >{{ scope === 'voice' ? ' · runs per voice' : ''
          }}<template v-if="node.inside">
            · inside {{ session.doc.value.parts[node.inside]?.name }}</template
          >
        </div>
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
        <button v-if="def.kind === 'codebox'" class="primary" @click="emit('edit-code', node.id)">
          Edit code
        </button>
        <div
          v-if="node.type === 'kit.audioIn'"
          v-labelled
          class="row"
          title="What this effect patch hears while you try it"
        >
          <label>Input</label><InputSelect />
        </div>
      </div>
      <div v-if="assetDefs.length" class="section">
        <h3>Files</h3>
        <div v-for="c in assetDefs" v-labelled :key="c.id" class="row" :title="c.doc">
          <label>{{ c.label ?? c.id }}</label>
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
        </div>
      </div>
      <div v-if="configDefs.length" class="section">
        <h3>Construction (recompiles)</h3>
        <!-- Keep native number drafts through unrelated redraws, such as a recompile finishing. -->
        <div
          v-for="c in configDefs"
          :key="c.id"
          v-memo="[node.id, savedConfig, c]"
          v-labelled
          class="row"
          :title="c.doc"
        >
          <label>{{ c.label ?? c.id }}</label>
          <select
            v-if="c.kind === 'enum'"
            :value="String(effectiveConfig?.[c.id])"
            :data-config="c.id"
            @change="setConfig(c, ($event.target as HTMLSelectElement).value)"
          >
            <option v-for="o in c.options" :key="o" :value="o">{{ o || '—' }}</option>
          </select>
          <input
            v-else-if="c.kind === 'boolean'"
            type="checkbox"
            :checked="Boolean(effectiveConfig?.[c.id])"
            :data-config="c.id"
            @change="setConfig(c, ($event.target as HTMLInputElement).checked)"
          />
          <input
            v-else
            type="number"
            :value="effectiveConfig?.[c.id]"
            :placeholder="c.placeholder"
            :min="c.min"
            :max="c.max"
            :step="c.integer ? 1 : 'any'"
            :data-config="c.id"
            @input="typedConfig.input(node.id, $event)"
            @keydown.escape="cancelConfig(c, $event)"
            @change="saveConfig(c, $event)"
            @blur="($event.target as HTMLInputElement).validity.badInput && saveConfig(c, $event)"
          />
        </div>
      </div>
      <div v-for="group in inputGroups" :key="group.title" class="section inputs">
        <h3>{{ group.title }}</h3>
        <span v-if="group.glide" class="column glide">Glide</span>
        <span v-if="group.target" class="column target">{{ node.inside ? 'Part' : 'Plugin' }}</span>
        <div
          v-for="{ p, words, cable, removeControl, editable, glide } in group.rows"
          v-labelled
          :key="p.id"
          class="row"
          :title="p.doc"
        >
          <label
            ><template v-for="(word, index) in words" :key="index"
              ><wbr v-if="index" />{{ word }}</template
            ></label
          >
          <template v-if="cable">
            <span class="source">← {{ sourceName(cable.from) }}</span>
            <button
              class="action target"
              :aria-label="
                removeControl
                  ? `Remove ${cable.from.node} and disconnect ${p.label ?? p.id}`
                  : `Disconnect ${p.label ?? p.id} from ${sourceName(cable.from)}`
              "
              :title="
                removeControl
                  ? `Remove ${cable.from.node} from the patch and plugin. ${keyName('alt+click')} to disconnect only.`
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
                  <path d="M3 8l3 3 7-7" fill="none" stroke="currentColor" stroke-width="2" /></svg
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
              v-else-if="!node.inside && !p.hidden"
              class="action target"
              :aria-label="`Add ${p.label ?? p.id} to Plugin`"
              :data-expose="p.id"
              title="Put a control for this on the plugin"
              @click="expose(p.id)"
            >
              +
            </button>
          </template>
          <span v-else class="muted fallback">{{
            p.binding
              ? `follows ${p.binding}`
              : p.fallback
                ? `uses ${p.fallback}`
                : usedPart && p.role === 'audio'
                  ? 'not connected'
                  : p.role === 'audio'
                    ? 'silent'
                    : String(p.default)
          }}</span>
        </div>
      </div>
      <StackSection v-if="stackable(session.catalog, node.type)" :node="node" />
      <div v-if="!usedPart && (def.summary || def.doc)" class="section">
        <h3>About</h3>
        <div class="summary">{{ def.summary }}</div>
        <div v-if="def.doc" class="muted doc">{{ def.doc }}</div>
      </div>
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
    <!-- Keep a delay warning in view while the person turns a knob above it. -->
    <div
      v-if="issues.length"
      class="section"
      :class="{ 'timing-warning': issues.length === 1 && issues[0]?.code === 'delay-timing' }"
    >
      <h3>Issues</h3>
      <div v-for="(i, k) in issues" :key="k" class="issue" :class="i.severity">
        <span class="sev">{{ i.severity }}</span
        ><span
          >{{ i.message }}<template v-if="i.line"> (line {{ i.line }})</template></span
        >
      </div>
    </div>
  </div>
</template>

<style scoped>
.inspector {
  --name-width: clamp(55px, 100% - 152px, 140px);
  overflow-wrap: anywhere;
}
.section:first-child > h3,
.inspector .section.empty {
  padding-right: 30px;
}
@media (min-height: 560px) {
  .timing-warning {
    position: sticky;
    bottom: 0;
    background: var(--app-chrome);
    border-top: 1px solid var(--line-strong);
    overflow-wrap: anywhere;
    max-height: 25vh;
    overflow-y: auto;
  }
  .timing-warning .issue {
    display: block;
  }
  .timing-warning .sev {
    margin-right: 6px;
  }
}
.doc {
  margin-top: 4px;
  font-size: 12px;
}
.mname {
  font-size: 15px;
  color: var(--text-primary);
  font-weight: var(--weight-title);
}
.msub {
  color: var(--text-muted);
  font-size: 12px;
  margin: 2px 0 8px;
}
.mono {
  font-family: var(--font-mono);
}
.summary {
  font-size: 12px;
}
.small {
  padding: 0 6px;
  font-size: 11px;
}
/* An input shares its columns with every other input and the headings. Only names and
   descriptions wrap, so the controls stay together even when the panel is narrow. */
.row {
  column-gap: 3px;
}
.row > label {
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
.inputs .row label {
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
