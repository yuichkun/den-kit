<script setup lang="ts">
// The dialog that edits a codebox: its source, its inputs and outputs, and the problems
// the type check and the compiler find. What is typed stays a draft until Apply
// (code-draft.ts).
import { computed, ref, watch } from 'vue';
import { indent } from './indent.ts';
import { CODEBOX_TEMPLATE } from '../work/codebox-template.ts';
import { droppedCables, type PortRenames } from '../work/ops.ts';
import type { PatchEdge, PortSpec } from '../work/schema.ts';
import { useCodeDraft } from './code-draft.ts';
import { useCodeTarget } from './code-target.ts';
import { useKeys, useSession } from './context.ts';
import CodeArea from './CodeArea.vue';
import CodeNotice from './CodeNotice.vue';
import { composing } from './keys.ts';

const props = defineProps<{ id: string }>();
const emit = defineEmits<{ (e: 'close'): void }>();
const session = useSession();
const keyName = useKeys();
const node = useCodeTarget(props.id, doc => {
  const node = doc.nodes[props.id];
  return node?.type === 'kit.codebox' ? node : undefined;
});
type Draft = { code: string; inputs: PortSpec[]; outputs: PortSpec[] };
const saved = (): Draft =>
  JSON.parse(
    JSON.stringify({
      code: node.value?.code ?? CODEBOX_TEMPLATE,
      inputs: node.value?.ports?.inputs ?? [{ id: 'in', type: 'signal' }],
      outputs: node.value?.ports?.outputs ?? [{ id: 'out', type: 'signal' }],
    }),
  );
/**
 * A port row: `was` is the id the codebox has for it, so typing a new name renames that port (rows added here have
 * none). `lost` is the id of the port it stood for while an undo has taken that port away.
 */
type PortRow = PortSpec & { was?: string; lost?: string };
const rows = (list: PortSpec[]): PortRow[] => list.map(p => ({ ...p, was: p.id }));
const specs = (list: PortRow[]): PortSpec[] => list.map(({ id, type }) => ({ id, type }));
const code = ref('');
const inputs = ref<PortRow[]>([]);
const outputs = ref<PortRow[]>([]);
function load(d: Draft) {
  code.value = d.code;
  inputs.value = rows(d.inputs);
  outputs.value = rows(d.outputs);
}
load(saved());
const draft = useCodeDraft<Draft>({
  saved: () => node.value && saved(),
  draft: () => ({
    code: code.value,
    inputs: specs(inputs.value),
    outputs: specs(outputs.value),
  }),
  load,
  key: d => JSON.stringify(d),
  close: () => emit('close'),
});
/** Where a step of the work's history is: done, undone (redo brings it back), or out of the history. */
type StepState = 'done' | 'undone' | 'gone';
const stepState = (step: string): StepState =>
  session.history.entries().some(tx => tx.id === step)
    ? 'done'
    : session.history.redoEntries().some(tx => tx.id === step)
      ? 'undone'
      : 'gone';
/** What this dialog applied: its step and where that is, old id → new id per side, and the ports it added. */
interface Applied {
  step: string;
  state: StepState;
  renames: Required<PortRenames>;
  added: { inputs: string[]; outputs: string[] };
}
const applied: Applied[] = [];
/**
 * When undo or redo changes the codebox's ports under typed rows, each row follows the port it
 * stood for, through what this dialog applied: back when its step is undone, forward when it is
 * redone. The history tells which step that is, as two steps can leave the same ports. A port a
 * step added goes with its undo, whatever its name, and its row stands for it again when the redo
 * brings it back. Any other change keeps the rows whose port is still there; a row whose port went
 * is a new port. So applying the typed rows over an undone rename renames again. (Rows that
 * nothing was typed into show the work's ports again: code-draft.ts.)
 */
watch(
  () => node.value?.ports,
  after => {
    // A missing codebox can return with its cables. Keep the rows tied to their ports.
    if (!node.value) return;
    // The latest undone first, the earliest redone first.
    const undone: Applied[] = [],
      redone: Applied[] = [];
    for (const a of applied) {
      const state = stepState(a.step);
      if (a.state === 'done' && state === 'undone') undone.unshift(a);
      else if (a.state === 'undone' && state === 'done') redone.push(a);
      a.state = state;
    }
    for (const side of ['inputs', 'outputs'] as const) {
      const now = (after?.[side] ?? []).map(p => p.id);
      for (const row of side === 'inputs' ? inputs.value : outputs.value) {
        for (const a of undone) {
          if (row.was === undefined) break;
          if (a.added[side].includes(row.was)) {
            row.lost = row.was;
            row.was = undefined;
          } else {
            const from = Object.entries(a.renames[side]).find(([, to]) => to === row.was)?.[0];
            if (from !== undefined) row.was = from;
          }
        }
        for (const a of redone) {
          if (row.was !== undefined) {
            if (Object.hasOwn(a.renames[side], row.was)) row.was = a.renames[side][row.was]!;
          } else if (row.lost !== undefined && a.added[side].includes(row.lost)) {
            row.was = row.lost;
            row.lost = undefined;
          }
        }
        if (row.was !== undefined && !now.includes(row.was)) {
          row.lost = row.was;
          row.was = undefined;
        }
      }
    }
  },
  // Before apply() reads the rows again after its own commit.
  { flush: 'sync' },
);
const renamed = (list: PortRow[]) =>
  Object.fromEntries(list.filter(p => p.was && p.was !== p.id).map(p => [p.was!, p.id]));
const cable = (e: PatchEdge) => `${e.from.node}.${e.from.port} → ${e.to.node}.${e.to.port}`;
// A problem inside a part names the use on the main patch and the codebox at the end of its path;
// a part used more than once has the same problem in each use, and it is listed once.
const issues = computed(() => {
  if (!node.value) return [];
  const seen = new Set<string>();
  return session.issues.value.filter(i => {
    if ((i.path?.at(-1) ?? i.node) !== props.id) return false;
    const key = JSON.stringify([i.severity, i.code, i.line, i.column, i.message]);
    return !seen.has(key) && !!seen.add(key);
  });
});
const source = ref<InstanceType<typeof CodeArea> | null>(null);
const dirty = computed(
  () =>
    code.value !== (node.value?.code ?? '') ||
    JSON.stringify({ i: specs(inputs.value), o: specs(outputs.value) }) !==
      JSON.stringify({
        i: node.value?.ports?.inputs,
        o: node.value?.ports?.outputs,
      }),
);
/** Apply; over a change to the work only when asked (`over`). */
function apply(over = false) {
  if (!node.value || (draft.changed.value && !over)) return false;
  const before = session.doc.value;
  const renames: PortRenames = { inputs: renamed(inputs.value), outputs: renamed(outputs.value) };
  const r = session.commit(
    [
      {
        op: 'setCode',
        node: props.id,
        code: code.value,
        ports: { inputs: specs(inputs.value), outputs: specs(outputs.value) },
        renames,
      },
    ],
    { label: `Edit ${props.id} code` },
  );
  if (!r.ok) {
    session.toast('warn', r.error.message);
    return false;
  }
  const portsBefore = before.nodes[props.id]?.ports;
  const added = (side: 'inputs' | 'outputs') => {
    const map = renames[side] ?? {};
    const targets = new Set(Object.values(map));
    const had = new Set((portsBefore?.[side] ?? []).map(p => p.id));
    // A port with a name it did not have before, or with the name of a port renamed away, is new.
    return (node.value?.ports?.[side] ?? [])
      .map(p => p.id)
      .filter(id => !targets.has(id) && (!had.has(id) || Object.hasOwn(map, id)));
  };
  // An Apply that changed nothing is no step of the history.
  if (r.step)
    applied.push({
      step: r.step,
      state: stepState(r.step),
      renames: { inputs: renames.inputs ?? {}, outputs: renames.outputs ?? {} },
      added: { inputs: added('inputs'), outputs: added('outputs') },
    });
  for (const p of [...inputs.value, ...outputs.value]) {
    p.was = p.id;
    p.lost = undefined;
  }
  draft.applied();
  draft.ask.value = null;
  // A port that is gone takes its cables with it: say so, or the sound just stops.
  const dropped = droppedCables(before, session.doc.value, props.id);
  if (dropped.length)
    session.toast(
      'warn',
      `Disconnected ${dropped.length === 1 ? 'a cable' : `${dropped.length} cables`} from ports that are gone: ${dropped.map(cable).join(', ')}. ${keyName('mod+Z')} brings ${dropped.length === 1 ? 'it' : 'them'} back.`,
    );
  // Apply turns itself off: the code keeps the keys.
  source.value?.focus();
  return true;
}
function template() {
  if (code.value !== saved().code) draft.ask.value = 'template';
  else code.value = CODEBOX_TEMPLATE;
}
// An answered question gives the keys back to the code.
watch(draft.ask, a => {
  if (!a) source.value?.focus();
});
const notice = computed(() => {
  if (!node.value) return draft.missingNotice('codebox');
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
            code.value = CODEBOX_TEMPLATE;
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
      text: 'The code changed while you were editing (by the AI or another edit). Problems are for the changed code.',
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
function tab(e: KeyboardEvent) {
  if (composing(e)) return;
  if (e.key === 'Tab') {
    e.preventDefault();
    indent(e.target as HTMLTextAreaElement);
  }
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') apply();
}
const add = (list: PortRow[], stem: string) => {
  let k = list.length + 1;
  while (list.some(p => p.id === `${stem}${k}`)) k++;
  list.push({ id: `${stem}${k}`, type: 'signal' });
};
</script>

<template>
  <div class="overlay" @pointerdown.self="draft.requestClose">
    <div class="modal" data-testid="codebox-editor">
      <header>
        <b>Codebox {{ id }}</b
        ><span class="muted"
          >unworklet core API ·
          <template v-if="node">{{ keyName('mod+Enter') }} applies · </template>Esc closes</span
        ><span style="flex: 1" /><button :disabled="!node" @click="template">Template</button
        ><button
          class="primary"
          :disabled="!node || !dirty || draft.changed.value"
          :title="
            node && draft.changed.value ? 'The code changed while you were editing' : undefined
          "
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
          language="typescript"
          data-testid="codebox-source"
          @keydown="tab"
        />
        <aside>
          <h4>Inputs</h4>
          <div v-for="(p, i) in inputs" :key="i" class="port">
            <input v-model="p.id" type="text" /><select v-model="p.type">
              <option>signal</option>
              <option>gate</option></select
            ><button @click="inputs.splice(i, 1)">×</button>
          </div>
          <button @click="add(inputs, 'in')">+ input</button>
          <h4>Outputs</h4>
          <div v-for="(p, i) in outputs" :key="i" class="port">
            <input v-model="p.id" type="text" /><select v-model="p.type">
              <option>signal</option>
              <option>gate</option></select
            ><button @click="outputs.splice(i, 1)">×</button>
          </div>
          <button @click="add(outputs, 'out')">+ output</button>
          <h4>Problems</h4>
          <div v-if="!issues.length" class="muted">
            None.
            {{ session.compile.value.is === 'compiling' ? 'Compiling…' : '' }}
          </div>
          <div
            v-for="(i, k) in issues"
            :key="k"
            class="issue"
            :class="i.severity"
            data-testid="codebox-issue"
          >
            <span class="sev">{{ i.line ? `L${i.line}` : i.severity }}</span
            ><span>{{ i.message }}</span>
          </div>
        </aside>
      </div>
      <footer class="muted">
        tick(i) gets the inputs as Node values and must return {{ '{' }}
        {{ outputs.map(o => o.id).join(', ') }} {{ '}' }}. Only @unworklet/core can be imported.
      </footer>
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
  grid-template-columns: 1fr 260px;
  min-height: 0;
}
aside {
  border-left: 1px solid var(--line-subtle);
  padding: 8px;
  overflow: auto;
  font-size: 12px;
}
h4 {
  margin: 8px 0 4px;
  color: var(--text-muted);
  font-size: 11px;
  text-transform: var(--case-control);
}
.port {
  display: flex;
  gap: 4px;
  margin-bottom: 4px;
}
.port input {
  width: 90px;
}
</style>
