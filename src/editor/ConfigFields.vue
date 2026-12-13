<script setup lang="ts">
// Numeric, choice and switch settings of a module or published control.
import { computed, toRef } from 'vue';
import type { ConfigDef } from '../work/catalog.ts';
import type { PatchNode, ConfigValue } from '../work/schema.ts';
import { useSession } from './context.ts';
import { vLabelled } from './labelled.ts';
import { composing } from './keys.ts';
import { typed, dropWhenChanged } from './inspector-draft.ts';
const props = defineProps<{ node: PatchNode }>();
const node = toRef(props, 'node');
const session = useSession();
const configDefs = computed(() =>
  session.catalog.get(node.value.type).config.filter(c => c.kind !== 'asset'),
);
function setConfig(c: ConfigDef, value: ConfigValue | null, id = node.value.id) {
  const r = session.commit([{ op: 'setConfig', node: id, key: c.id, value }]);
  if (!r.ok) session.toast('warn', r.error.message);
  return r;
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
</script>
<template>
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
</template>
<style scoped>
.row {
  column-gap: 3px;
}
.row > label {
  width: var(--name-width);
}
.row select,
.row input[type='number'] {
  flex: 1;
  min-width: 0;
}
.row input[type='number']::placeholder {
  color: var(--text-muted);
}
</style>
