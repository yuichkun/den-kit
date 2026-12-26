<script setup lang="ts">
// Publishing a parameter and placing a control for it are independent edits.
import { vDraft } from './inspector-draft.ts';
import type { PatchNode } from '../work/schema.ts';
import type { Intent } from '../work/ops.ts';
import { CONTROL_OF } from '../work/skins.ts';
import { freeSpot } from '../screen/controls.ts';
import { insertSize } from '../screen/inserts.ts';
import ConfigFields from './ConfigFields.vue';
import { useSession } from './context.ts';

const props = defineProps<{ control: PatchNode }>();
const session = useSession();
function commit(intents: Intent[], label: string) {
  const result = session.commit(intents, { label });
  if (!result.ok) session.toast('warn', result.error.message);
}
function show() {
  const n = props.control;
  const [w, h] = insertSize(CONTROL_OF[n.type]!);
  const panel =
    freeSpot(session.doc.value, session.catalog, w, h) ??
    freeSpot(session.doc.value, session.catalog, w, h, [], 0, 0);
  if (!panel) {
    session.toast('warn', 'The UI has no free space. Make it bigger or move things.');
    return;
  }
  const intents: Intent[] = [];
  if (n.patchOnly) intents.push({ op: 'setPatchOnly', node: n.id, patchOnly: false });
  intents.push({ op: 'setPanel', node: n.id, panel });
  commit(intents, 'Show control in UI');
}
function hide(unpublish = false) {
  const n = props.control;
  const intents: Intent[] = [];
  if (n.panel) intents.push({ op: 'setPanel', node: n.id, panel: null });
  if (unpublish) intents.push({ op: 'setPatchOnly', node: n.id, patchOnly: true });
  commit(intents, unpublish ? 'Unpublish control' : 'Hide control in UI');
}
</script>
<template>
  <div class="publication">
    <button v-if="control.patchOnly" @click="show">+ Add to UI</button>
    <template v-else>
      <div class="actions">
        <code class="as-written" :title="control.id">{{ control.id }}</code>
        <button
          v-if="control.panel"
          class="small"
          title="Keep this parameter available to code and XY pads"
          @click="hide()"
        >
          Hide control
        </button>
        <button v-else class="small" @click="show">Show control</button>
        <button v-if="!control.binding" class="small" @click="hide(true)">
          <i class="ui-mark" aria-hidden="true"></i> Unpublish
        </button>
      </div>
      <details v-if="control.binding" :data-control="control.id">
        <summary class="as-written">{{ control.label ?? control.id }}</summary>
        <label class="row"
          >Name
          <input
            type="text"
            v-draft="[control.id, control.label]"
            maxlength="80"
            @change="
              commit(
                [
                  {
                    op: 'setLabel',
                    node: control.id,
                    label: ($event.target as HTMLInputElement).value || null,
                  },
                ],
                'Name parameter',
              )
            "
          />
        </label>
        <ConfigFields :node="control" />
      </details>
    </template>
  </div>
</template>
<style scoped>
.publication + .publication {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--line-subtle);
}
.actions {
  display: flex;
  gap: 4px;
  align-items: center;
  flex-wrap: wrap;
}
code {
  font: 12px var(--font-mono);
  margin-right: auto;
  overflow: hidden;
  text-overflow: ellipsis;
}
summary {
  margin-top: 6px;
  font-size: 12px;
  cursor: pointer;
  overflow-wrap: anywhere;
}
.row {
  display: flex;
  align-items: center;
  gap: 8px;
}
input {
  min-width: 0;
  flex: 1;
}
</style>
