import { expect } from 'vite-plus/test';
import type { JsonObject } from '@earendil-works/pi-ai';
import { validateToolCall } from '@earendil-works/pi-ai/utils/validation';
import { editRefusal } from '../../../bridge/pi/music-tools.ts';
import { toolsFor } from '../../../src/ai/llm-spec.ts';
import { LlmWorkspace, type WorkspaceDeps } from '../../../src/ai/llm-workspace.ts';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { applyIntents } from '../../../src/work/ops.ts';
import { emptyDocument } from '../../../src/work/schema.ts';

const tools = toolsFor({ workspace: true, subAgents: 4 }).map(spec => ({
  name: spec.name,
  description: spec.description,
  parameters: spec.inputSchema,
}));
const parse = (name: string, args: JsonObject) =>
  validateToolCall(tools, { type: 'toolCall', id: 'test', name, arguments: args });

export function editor(extra: Partial<WorkspaceDeps> = {}) {
  let doc = emptyDocument('t', 't');
  const ws = new LlmWorkspace({
    catalog,
    verifyEdits: true,
    images: false,
    read: () => doc,
    land: intents => {
      doc = applyIntents(doc, intents, catalog).doc;
      return { ok: true };
    },
    compile: async () => ({ ok: true, ms: 1 }),
    render: async () => {
      throw Error('Unexpected render');
    },
    look: async () => {
      throw Error('Unexpected screenshot');
    },
    ...extra,
  });
  const call = async (name: string, args: JsonObject) => {
    const parsed = parse(name, args);
    expect(parsed).toEqual(args);
    if (name === 'kit_apply_ops') expect(editRefusal(parsed)).toBeUndefined();
    return ws.call(name, parsed);
  };
  async function edit(...ops: JsonObject[]) {
    const r = await call('kit_apply_ops', { ops });
    expect(r.success, r.text).toBe(true);
    return doc;
  }
  return { ws, call, edit, read: () => doc };
}
