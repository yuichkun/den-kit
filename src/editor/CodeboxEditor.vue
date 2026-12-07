<script setup lang="ts">
// The dialog that edits a codebox: its source, its inputs and outputs, and the problems
// the type check and the compiler find. What is typed stays a draft until Apply
// (code-draft.ts).
import { computed, ref, watch } from 'vue';
import { indent } from './indent.ts';
import { CODEBOX_TEMPLATE } from '../work/codebox-template.ts';
import type { PortSpec } from '../work/schema.ts';
import { useCodeDraft } from './code-draft.ts';
import { useKeys, useSession } from './context.ts';
import CodeArea from './CodeArea.vue';
import CodeNotice from './CodeNotice.vue';
import { composing } from './keys.ts';

const props = defineProps<{ id: string }>();
const emit = defineEmits<{ (e: 'close'): void }>();
const session = useSession();
const keyName = useKeys();
const node = computed(() => session.doc.value.nodes[props.id]);
type Draft = { code: string; inputs: PortSpec[]; outputs: PortSpec[] };
const saved = (): Draft =>
  JSON.parse(
    JSON.stringify({
      code: node.value?.code ?? CODEBOX_TEMPLATE,
      inputs: node.value?.ports?.inputs ?? [{ id: 'in', type: 'signal' }],
      outputs: node.value?.ports?.outputs ?? [{ id: 'out', type: 'signal' }],
    }),
  );
const code = ref('');
const inputs = ref<PortSpec[]>([]);
const outputs = ref<PortSpec[]>([]);
function load(d: Draft) {
  code.value = d.code;
  inputs.value = d.inputs;
  outputs.value = d.outputs;
}
load(saved());
const draft = useCodeDraft<Draft>({
  saved,
  draft: () => ({
    code: code.value,
    inputs: inputs.value,
    outputs: outputs.value,
  }),
  load,
  key: d => JSON.stringify(d),
  close: () => emit('close'),
});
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
    JSON.stringify({ i: inputs.value, o: outputs.value }) !==
      JSON.stringify({
        i: node.value?.ports?.inputs,
        o: node.value?.ports?.outputs,
      }),
);
/** Apply; over a change to the work only when asked (`over`). */
function apply(over = false) {
  if (draft.changed.value && !over) return false;
  const r = session.commit(
    [
      {
        op: 'setCode',
        node: props.id,
        code: code.value,
        ports: { inputs: inputs.value, outputs: outputs.value },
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
  else code.value = CODEBOX_TEMPLATE;
}
// An answered question gives the keys back to the code.
watch(draft.ask, a => {
  if (!a) source.value?.focus();
});
const notice = computed(() => {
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
const add = (list: PortSpec[], stem: string) => {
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
          >unworklet core API · {{ keyName('mod+Enter') }} applies · Esc closes</span
        ><span style="flex: 1" /><button @click="template">Template</button
        ><button
          class="primary"
          :disabled="!dirty || draft.changed.value"
          :title="draft.changed.value ? 'The code changed while you were editing' : undefined"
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
            {{ session.compileStatus.value === 'compiling' ? 'Compiling…' : '' }}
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
