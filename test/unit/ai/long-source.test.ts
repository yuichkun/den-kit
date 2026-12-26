// Exercise the editor, the wire format and Pi together. Check the next model input as well as the live work.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JsonObject, ToolCall } from '@earendil-works/pi-ai';
import { expect, it } from 'vite-plus/test';
import { ConversationEngine } from '../../../bridge/pi/engine.ts';
import { MAX_FRAME_BYTES, MAX_TOOL_TEXT, parseClientMessage } from '../../../bridge/protocol.ts';
import type { ToolOutput } from '../../../src/host/ai.ts';
import { textFiles } from '../../../src/work/files.ts';
import type { Intent } from '../../../src/work/ops.ts';
import { LIMITS } from '../../../src/work/ui.ts';
import { fixtureModel, musicProvider } from '../../fakes/music-provider.ts';
import { testSession } from '../../helpers/test-session.ts';
import { editor } from './tool-editor.ts';

const model = { ...fixtureModel, contextWindow: 500_000 };
const tool = (name: string, args: JsonObject): ToolCall => ({
  type: 'toolCall',
  id: name,
  name,
  arguments: args,
});
const rect = { x: 0, y: 0, w: 100, h: 60 };
const readLogo = tool('kit_get_plugin', { element: 'logo' });
const replace = tool('kit_apply_ops', {
  ops: [{ op: 'updateElement', id: 'logo', set: { svg: '<svg></svg>' } }],
});

function roundTrip(callId: string, output: ToolOutput) {
  const wire = JSON.stringify({ t: 'tool.result', id: 'art', callId, output });
  expect(Buffer.byteLength(wire)).toBeLessThan(MAX_FRAME_BYTES);
  const message = parseClientMessage(wire);
  if (!('t' in message) || message.t !== 'tool.result') throw Error('Invalid tool result');
  return message.output;
}

/** The person edits after the request starts. Each round is one model reply, possibly with parallel calls. */
async function run(edits: Intent[], ...rounds: ToolCall[][]) {
  const session = testSession();
  session.loadStarter('bass');
  const initial = session.commit([
    { op: 'addElement', element: { kind: 'svg', id: 'logo', svg: '<svg><g/></svg>', rect } },
  ]);
  if (!initial.ok) throw initial.error;
  const unexpected = (): never => {
    throw Error('Unexpected project operation');
  };
  const pod = {
    unavailable: () => null,
    ensure: async () => {},
    projectDir: () => '/work',
    readFile: async (path: string) => textFiles(session.doc.value.files)[path] ?? null,
    bash: unexpected,
    writeFile: unexpected,
    keepChanges: unexpected,
    parts: unexpected,
    status: unexpected,
  };
  const { ws } = editor({
    read: () => session.doc.value,
    pod,
    land: (ops, label, seen, reread) => {
      const author = { kind: 'ai-llm', take: 'art', trace: 'art' } as const;
      const result = session.commit(ops, { author, label, seen, reread });
      return result.ok ? { ok: true } : { ok: false, message: result.error.message };
    },
  });
  const change = session.commit(edits);
  if (!change.ok) throw change.error;
  const directory = await mkdtemp(join(tmpdir(), 'kit-source-'));
  const answers = new Map<string, string>();
  const engine = new ConversationEngine(directory, () =>
    musicProvider((_model, context) => {
      for (const m of context.messages)
        if (m.role === 'toolResult')
          answers.set(m.toolName, m.content.map(c => (c.type === 'text' ? c.text : '')).join(''));
      return rounds.shift() ?? [{ type: 'text', text: 'Done.' }];
    }, model),
  );
  try {
    await new Promise<void>((resolve, reject) => {
      engine.start(
        {
          id: 'art',
          instructions: 'Edit the instrument.',
          text: 'Change the design.',
          workspace: true,
        },
        { route: 'openai', catalog: [{ ...model, images: true }] },
        { model: model.id, effort: '', speed: '' },
        {
          call: (id, tool, args) => {
            void ws
              .call(tool, args)
              .then(output => engine.result('art', id, roundTrip(id, output)))
              .catch(reject);
          },
          event: event => {
            if (event.kind !== 'done') return;
            if (event.status === 'completed') resolve();
            else reject(Error(JSON.stringify(event)));
          },
        },
      );
    });
    return { answers, doc: session.doc.value };
  } finally {
    await engine.close();
    await rm(directory, { recursive: true, force: true });
  }
}

const end = '</desc><g id="mine"/></svg>';
const drawing = (fill: string) => '<svg><desc>'.padEnd(LIMITS.svg - end.length, fill) + end;
const changeLogo = (svg: string): Intent => ({ op: 'updateElement', id: 'logo', set: { svg } });

it('passes a full SVG including multibyte text and JSON escapes before allowing an edit', async () => {
  const svg = drawing('色"\n');
  const { answers, doc } = await run([changeLogo(svg)], [readLogo], [replace]);
  expect(answers.get('kit_get_plugin')?.includes(JSON.stringify(svg))).toBe(true);
  expect(doc.ui.elements.logo).toMatchObject({ svg: '<svg></svg>' });
});

it('keeps the last line of a full canvas and every escaped character of a full codebox', async () => {
  const canvas = 'export default () => {}'.padEnd(LIMITS.code - 6, '\n') + '// End';
  const code = '// '.padEnd(64_000, '"\\');
  const { answers } = await run(
    [
      { op: 'addElement', element: { kind: 'canvas', id: 'art', code: canvas, rect } },
      { op: 'addNode', node: { type: 'kit.codebox', id: 'box', code } },
    ],
    [tool('kit_get_plugin', { canvas: 'art' }), tool('kit_get_patch', { node: 'box' })],
  );
  expect(answers.get('kit_get_plugin')?.endsWith(canvas)).toBe(true);
  expect(answers.get('kit_get_patch')?.includes(JSON.stringify(code))).toBe(true);
});

it('delivers every line of a project file that fits a single read', async () => {
  const path = 'src/main.ts';
  const content = '// sample\n'.repeat(5900) + '// last line';
  const { answers } = await run(
    [{ op: 'setProjectFiles', files: { [path]: content } }],
    [tool('kit_read_file', { path })],
  );
  expect(answers.get('kit_read_file')?.endsWith(content)).toBe(true);
});

it('cannot overwrite a change using a read requested alongside the edit', async () => {
  const svg = drawing('x');
  const { answers, doc } = await run([changeLogo(svg)], [readLogo, replace]);
  expect(answers.get('kit_apply_ops')).toContain('after you read the work');
  expect(answers.get('kit_get_plugin')?.includes(JSON.stringify(svg))).toBe(true);
  expect(doc.ui.elements.logo).toMatchObject({ svg });
});

it('a part too large for one answer is marked as cut and remains protected', async () => {
  const svg = drawing('x');
  const elements = Array.from({ length: Math.ceil(MAX_TOOL_TEXT / svg.length) }, (_, i) => ({
    id: 'art' + i,
    kind: 'svg' as const,
    rect,
    svg,
  }));
  const { answers, doc } = await run(
    [
      { op: 'makePart', ids: ['cut1', 'filter1'], name: 'Tone', id: 'tone' },
      { op: 'updatePart', part: 'tone', face: { controls: [], width: 100, height: 60, elements } },
    ],
    [tool('kit_get_patch', { node: 'tone' })],
    [tool('kit_apply_ops', { ops: [{ op: 'updatePart', part: 'tone', name: 'New' }] })],
  );
  expect(answers.get('kit_get_patch')?.slice(-80)).toContain('(cut,');
  expect(answers.get('kit_apply_ops')).toContain('after you read the work');
  expect(doc.parts.tone.name).toBe('Tone');
});

it('answers an oversized tool result with a failure instead of a successful prefix', () => {
  const output = roundTrip('large', { success: true, text: 'x'.repeat(MAX_TOOL_TEXT + 1) });
  expect(output.success).toBe(false);
  expect(output.text).toContain('too long');
});
