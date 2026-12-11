import { expect, it } from 'vite-plus/test';
import { toolsFor, developerInstructions, KIT_TOOLS } from '../../../src/ai/llm-spec.ts';
it('preserves all sixteen declarations and selects their schemas and instructions by host capability', () => {
  const all = toolsFor({ workspace: true, subAgents: 4 });
  expect(all).toHaveLength(16);
  for (const spec of KIT_TOOLS)
    expect(all.find(tool => tool.name === spec.name)?.inputSchema).toBe(spec.inputSchema);
  const local = toolsFor({ workspace: false, subAgents: 0 }).map(tool => tool.name);
  expect(local).toHaveLength(12);
  expect(local).toContain('kit_get_patch');
  const groups = ['kit_bash', 'kit_read_file', 'kit_write_file', 'kit_claim_scope'];
  for (const name of groups) expect(local).not.toContain(name);
  expect(developerInstructions('Oscillator', { workspace: false, subAgents: 0 })).not.toContain(
    'Sub-agents\n',
  );
});
