<script setup lang="ts">
// The dialog that edits a codebox: its source, its inputs and outputs, and the problems
// the type check and the compiler find.
import { computed, ref, watch } from 'vue';
import { indent } from './indent.ts';
import { CODEBOX_TEMPLATE } from '../work/codebox-template.ts';
import { droppedCables, type PortRenames } from '../work/ops.ts';
import type { PatchEdge, PatchNode, PortSpec } from '../work/schema.ts';
import { useSession } from './context.ts';
import CodeArea from './CodeArea.vue';
import { composing } from './keys.ts';

const props = defineProps<{ id: string }>();
const emit = defineEmits<{ (e: 'close'): void }>();
const session = useSession();
const node = computed(() => session.doc.value.nodes[props.id]);
const code = ref(node.value?.code || CODEBOX_TEMPLATE);
/**
 * A port row: `was` is the id the codebox has for it, so typing a new name renames that port (rows added here have
 * none). `lost` is the id of the port it stood for while an undo has taken that port away.
 */
type PortRow = PortSpec & { was?: string; lost?: string };
const rows = (list: PortSpec[]): PortRow[] => list.map(p => ({ ...p, was: p.id }));
const inputs = ref<PortRow[]>(rows(node.value?.ports?.inputs ?? [{ id: 'in', type: 'signal' }]));
const outputs = ref<PortRow[]>(rows(node.value?.ports?.outputs ?? [{ id: 'out', type: 'signal' }]));
/** A rename this dialog applied: the ports before and after, and old id → new id per side. */
interface Applied {
  before: string;
  after: string;
  renames: Required<PortRenames>;
}
const applied: Applied[] = [];
const portsKey = (ports: PatchNode['ports']) => JSON.stringify(ports ?? null);
/**
 * When undo or redo changes the codebox's ports behind the dialog, each row follows the port
 * it stood for, through the renames this dialog applied: back when one is undone, forward
 * when it is redone. Any other change keeps the rows whose port is still there; a row whose
 * port went is a new port until that port comes back (a redo of its adding). So Apply after
 * an undone rename renames again.
 */
watch(
  () => node.value?.ports,
  (after, before) => {
    const from = portsKey(before),
      to = portsKey(after);
    const undone = applied.findLast(a => a.after === from && a.before === to);
    const redone = undone ? undefined : applied.findLast(a => a.before === from && a.after === to);
    for (const side of ['inputs', 'outputs'] as const) {
      const map = undone
        ? Object.fromEntries(Object.entries(undone.renames[side]).map(([a, b]) => [b, a]))
        : (redone?.renames[side] ?? {});
      const now = (after?.[side] ?? []).map(p => p.id);
      for (const row of side === 'inputs' ? inputs.value : outputs.value) {
        const stood = row.was ?? row.lost;
        if (stood === undefined) continue;
        const next = Object.hasOwn(map, stood) ? map[stood]! : stood;
        if (now.includes(next)) {
          row.was = next;
          row.lost = undefined;
        } else if (row.was !== undefined) {
          row.lost = row.was;
          row.was = undefined;
        }
      }
    }
  },
  // Before apply() reads the rows again after its own commit.
  { flush: 'sync' },
);
const specs = (list: PortRow[]): PortSpec[] => list.map(({ id, type }) => ({ id, type }));
const renamed = (list: PortRow[]) =>
  Object.fromEntries(list.filter(p => p.was && p.was !== p.id).map(p => [p.was!, p.id]));
const cable = (e: PatchEdge) => `${e.from.node}.${e.from.port} → ${e.to.node}.${e.to.port}`;
// A problem inside a part names the use on the main patch and the codebox at the end of its path;
// a part used more than once has the same problem in each use, and it is listed once.
const issues = computed(() => {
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
      JSON.stringify({ i: node.value?.ports?.inputs, o: node.value?.ports?.outputs }),
);
function apply() {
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
    return;
  }
  applied.push({
    before: portsKey(before.nodes[props.id]?.ports),
    after: portsKey(node.value?.ports),
    renames: { inputs: renames.inputs ?? {}, outputs: renames.outputs ?? {} },
  });
  for (const p of [...inputs.value, ...outputs.value]) {
    p.was = p.id;
    p.lost = undefined;
  }
  // A port that is gone takes its cables with it: say so, or the sound just stops.
  const dropped = droppedCables(before, session.doc.value, props.id);
  if (dropped.length)
    session.toast(
      'warn',
      `Disconnected ${dropped.length === 1 ? 'a cable' : `${dropped.length} cables`} from ports that are gone: ${dropped.map(cable).join(', ')}. ⌘Z brings ${dropped.length === 1 ? 'it' : 'them'} back.`,
    );
  // Apply turns itself off: the code keeps the keys.
  source.value?.focus();
}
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
  <div class="overlay" @pointerdown.self="emit('close')">
    <div class="modal" data-testid="codebox-editor">
      <header>
        <b>Codebox {{ id }}</b
        ><span class="muted">unworklet core API · ⌘/Ctrl+Enter applies</span
        ><span style="flex: 1" /><button @click="code = CODEBOX_TEMPLATE">Template</button
        ><button class="primary" :disabled="!dirty" @click="apply">Apply</button
        ><button @click="emit('close')">Close</button>
      </header>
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
            None. {{ session.compileStatus.value === 'compiling' ? 'Compiling…' : '' }}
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
.body {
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
