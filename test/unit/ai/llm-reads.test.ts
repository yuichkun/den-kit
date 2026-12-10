// What the AI has read decides which of its edits land over a person's change
// (docs/principles.md, principle 3): each tool that reads the work counts as
// reading only what it showed, so an edit to something the person changed after
// the AI last saw it fails, saying which tool shows it; an edit to what the AI
// did see lands. Tools × the kinds of thing a person changes. A listing too long
// for one answer goes on in pages, and each page counts as read what it shows.
import { describe, expect, it } from 'vite-plus/test';
import { AiRequests } from '../../../src/ai/requests.ts';
import { LlmController, type LlmTransport } from '../../../src/ai/llm.ts';
import type { WorkspaceDeps } from '../../../src/ai/llm-workspace.ts';
import type { Intent } from '../../../src/work/ops.ts';
import type { PatchDocument } from '../../../src/work/schema.ts';
import { testSession } from '../../helpers/test-session.ts';
import { FakeLlmTransport } from '../../helpers/fake-llm-transport.ts';

const code = (op: string) =>
  `import { defineSubgraph, type Node } from '@unworklet/core';\nexport default defineSubgraph(() => ({ tick(i: { in: Node<'f32'> }) { return { out: i.in.${op}() }; } }));`;
const PORTS = { inputs: [{ id: 'in', type: 'signal' }], outputs: [{ id: 'out', type: 'signal' }] };

/** A request on the bass starter with a knob, a title and a codebox the person added before it. */
function request() {
  const session = testSession();
  session.loadStarter('bass');
  expect(
    session.commit([
      { op: 'addNode', node: { id: 'knob1', type: 'ui.knob' } },
      { op: 'setPanel', node: 'knob1', panel: { x: 20, y: 20, w: 64, h: 80 } },
      {
        op: 'addElement',
        element: {
          id: 'title1',
          kind: 'text',
          text: 'TITLE',
          rect: { x: 100, y: 20, w: 200, h: 30 },
        },
      },
      { op: 'addNode', node: { id: 'box1', type: 'kit.codebox' } },
      { op: 'setCode', node: 'box1', code: code('tanh'), ports: PORTS },
    ] as Intent[]).ok,
  ).toBe(true);
  const t = new FakeLlmTransport();
  const llm = new LlmController(session, new AiRequests(session), t as unknown as LlmTransport, {
    stopGraceMs: 200,
    deps: {
      compile: async () => ({ ok: true, ms: 1 }) as Awaited<ReturnType<WorkspaceDeps['compile']>>,
      look: async doc => ({
        issues: [],
        png: null,
        width: doc.panel.width,
        height: doc.panel.height,
        ms: 1,
      }),
    },
  });
  session.llm = llm;
  const o = llm.run('change it');
  let n = 0;
  const call = (tool: string, args: unknown = {}) => t.call(o.id, `c${++n}`, tool, args, 4000);
  return { session, t, o, call, doc: () => session.doc.value };
}

/** A kind of thing a person changes, the AI's edit of the same thing, and what is there afterwards. */
interface Kind {
  person: Intent[];
  ai: [tool: string, args: unknown];
  now(doc: PatchDocument): unknown;
  /** What the person's change left there. */
  theirs: unknown;
  /** The tools that show it, so the AI's edit lands after one of them. */
  shownBy: string[];
}
const apply = (...ops: unknown[]): [string, unknown] => ['kit_apply_ops', { ops }];
const KINDS: Record<string, Kind> = {
  "a module's value": {
    person: [{ op: 'setValue', node: 'cut1', port: 'hz', value: 444 }],
    ai: apply({ op: 'setValue', node: 'cut1', port: 'hz', value: 2000 }),
    now: d => d.nodes.cut1!.values.hz,
    theirs: 444,
    shownBy: ['kit_get_patch'],
  },
  "a module's setting": {
    person: [{ op: 'setConfig', node: 'osc1', key: 'waveform', value: 'sine' }],
    ai: apply({ op: 'setConfig', node: 'osc1', key: 'waveform', value: 'saw' }),
    now: d => d.nodes.osc1!.config.waveform,
    theirs: 'sine',
    shownBy: ['kit_get_patch'],
  },
  'a cable': {
    person: [{ op: 'disconnect', id: 'e4' }],
    ai: apply({
      op: 'connect',
      from: { node: 'cut1', port: 'out' },
      to: { node: 'filter1', port: 'cutoff' },
    }),
    now: d => Object.values(d.edges).some(e => e.to.node === 'filter1' && e.to.port === 'cutoff'),
    theirs: false,
    shownBy: ['kit_get_patch'],
  },
  "a codebox's code": {
    person: [{ op: 'setCode', node: 'box1', code: code('abs'), ports: PORTS }] as Intent[],
    ai: ['kit_write_codebox', { node: 'box1', code: code('sin'), ...PORTS }],
    now: d => d.nodes.box1!.code,
    theirs: code('abs'),
    shownBy: ['kit_get_patch'],
  },
  "a control's value": {
    person: [{ op: 'setValue', node: 'knob1', port: 'value', value: 0.2 }],
    ai: apply({ op: 'setValue', node: 'knob1', port: 'value', value: 0.8 }),
    now: d => d.nodes.knob1!.values.value,
    theirs: 0.2,
    // The plugin listing rounds a knob's value, so only the patch shows it exactly.
    shownBy: ['kit_get_patch'],
  },
  "a control's place": {
    person: [{ op: 'setRect', id: 'knob1', rect: { x: 300, y: 200, w: 64, h: 80 } }],
    ai: apply({ op: 'setRect', id: 'knob1', rect: { x: 400, y: 100, w: 64, h: 80 } }),
    now: d => d.nodes.knob1!.panel?.x,
    theirs: 300,
    shownBy: ['kit_get_plugin'],
  },
  "a control's look": {
    person: [{ op: 'setStyle', node: 'knob1', style: { tokens: { accent: '#ff0000' } } }],
    ai: apply({ op: 'setStyle', node: 'knob1', style: { tokens: { accent: '#00ff00' } } }),
    now: d => d.nodes.knob1!.style?.tokens?.accent,
    theirs: '#ff0000',
    shownBy: ['kit_get_plugin'],
  },
  'a decoration': {
    person: [{ op: 'updateElement', id: 'title1', set: { text: 'MY TITLE' } }],
    ai: apply({ op: 'updateElement', id: 'title1', set: { text: 'AI TITLE' } }),
    now: d => {
      const el = d.ui.elements.title1!;
      return el.kind === 'text' ? el.text : null;
    },
    theirs: 'MY TITLE',
    shownBy: ['kit_get_plugin'],
  },
  "the plugin's look": {
    person: [{ op: 'setLook', look: { tokens: { accent: '#ff0000' } } }],
    ai: apply({ op: 'setLook', look: { tokens: { accent: '#00ff00' } } }),
    now: d => d.ui.look.tokens.accent,
    theirs: '#ff0000',
    shownBy: ['kit_get_plugin'],
  },
};

const READS: Array<[name: string, calls: Array<[string, unknown]>]> = [
  ['nothing', []],
  ['kit_look', [['kit_look', {}]]],
  ['kit_look as seen', [['kit_look', { as: 'seen', view: 'patch' }]]],
  ['kit_get_patch', [['kit_get_patch', {}]]],
  ['kit_get_plugin', [['kit_get_plugin', {}]]],
  [
    'kit_get_patch and kit_get_plugin',
    [
      ['kit_get_patch', {}],
      ['kit_get_plugin', {}],
    ],
  ],
];

describe('after the person changes something, what the AI reads decides whether its edit of it lands', () => {
  for (const [kind, k] of Object.entries(KINDS))
    for (const [read, calls] of READS) {
      const lands = calls.some(
        ([tool, args]) => k.shownBy.includes(tool) && !('as' in (args as object)),
      );
      it(`${kind}, then ${read}: ${lands ? 'lands' : 'refused'}`, async () => {
        const { session, t, o, call, doc } = request();
        // The AI read the work before; the person changes it meanwhile.
        await call('kit_get_patch');
        await call('kit_get_plugin');
        expect(session.commit(k.person).ok).toBe(true);
        for (const [tool, args] of calls) expect((await call(tool, args)).success).toBe(true);
        const r = await call(...k.ai);
        if (lands) {
          expect(r.success, r.text).toBe(true);
          expect(k.now(doc())).not.toEqual(k.theirs);
        } else {
          expect(r.success, r.text).toBe(false);
          expect(r.text).toContain('after you read the work');
          // It names a tool that shows the change.
          expect(r.text).toMatch(
            new RegExp(`Read (it|them) again with (${k.shownBy.join('|')})( \\{[^}]*\\})? \\(`),
          );
          expect(k.now(doc())).toEqual(k.theirs);
        }
        t.done(o.id);
      });
    }
});

/** The note a page of a listing ends with when it has no room for the rest, and the entry the next page starts at. */
const NOT_SHOWN = (tool: string) =>
  new RegExp(
    `… Not shown \\(no room\\): [^\\n]*\\. Read them with ${tool} \\{"from": (\\d+)\\}\\.$`,
  );

describe('what a tool cuts or does not show is not read', () => {
  it('a module the first page of kit_get_patch has no room for is not read; one it shows is, and the next page or the module alone shows the other', async () => {
    const { session, t, o, call, doc } = request();
    // Codeboxes with long code make the patch too long for one answer: the last modules go on the next page.
    const long = (i: number) => `${code('abs')}\n// ${String(i).repeat(3800)}`;
    const boxes = Array.from({ length: 8 }, (_, i) => `long${i}`);
    expect(
      session.commit(
        boxes.flatMap(id => [
          { op: 'addNode', node: { id, type: 'kit.codebox' } },
          { op: 'setCode', node: id, code: long(boxes.indexOf(id)), ports: PORTS },
        ]) as Intent[],
      ).ok,
    ).toBe(true);
    const read = await call('kit_get_patch');
    expect(read.text).toMatch(NOT_SHOWN('kit_get_patch'));
    const first = boxes[0]!;
    const cut = boxes.at(-1)!;
    expect(read.text).toContain(`"id": "${first}"`);
    expect(read.text).not.toContain(`"id": "${cut}"`);
    expect(session.commit([{ op: 'setLabel', node: first, label: 'mine' }]).ok).toBe(true);
    expect(session.commit([{ op: 'setLabel', node: cut, label: 'mine too' }]).ok).toBe(true);
    const next = Number(NOT_SHOWN('kit_get_patch').exec((await call('kit_get_patch')).text)![1]);
    const label = (node: string) =>
      call('kit_apply_ops', { ops: [{ op: 'setLabel', node, label: 'ai' }] });
    expect((await label(first)).success).toBe(true);
    expect(doc().nodes[first]!.label).toBe('ai');
    // The refusal names the read that shows the module, which the listing's first page does not.
    const refused = await label(cut);
    expect(refused.success).toBe(false);
    expect(refused.text).toContain(
      `Read it again with kit_get_patch {"node":"${cut}"} (module ${cut} (label))`,
    );
    expect(doc().nodes[cut]!.label).toBe('mine too');
    // The page the note names shows it.
    const page = await call('kit_get_patch', { from: next });
    expect(page.text).toContain(`"id": "${cut}"`);
    expect((await label(cut)).success).toBe(true);
    expect(doc().nodes[cut]!.label).toBe('ai');
    // And so does the module alone.
    expect(session.commit([{ op: 'setLabel', node: cut, label: 'mine again' }]).ok).toBe(true);
    expect((await label(cut)).success).toBe(false);
    expect((await call('kit_get_patch', { node: cut })).text).toContain('"label": "mine again"');
    expect((await label(cut)).success).toBe(true);
    // A module the person removed, which the first page cannot say is gone: asked for alone, the AI is told so.
    expect(session.commit([{ op: 'removeNode', id: cut }]).ok).toBe(true);
    const again = () =>
      call('kit_apply_ops', { ops: [{ op: 'addNode', node: { id: cut, type: 'kit.gain' } }] });
    await call('kit_get_patch');
    const gone = await again();
    expect(gone.success).toBe(false);
    expect(gone.text).toContain(`again with kit_get_patch {"node":"${cut}"} (module ${cut}`);
    const none = await call('kit_get_patch', { node: cut });
    expect(none.success).toBe(false);
    expect(none.text).toContain(`No module or part "${cut}"`);
    const added = await again();
    expect(added.success, added.text).toBe(true);
    expect(doc().nodes[cut]!.type).toBe('kit.gain');
    t.done(o.id);
  });

  it("a module's place in the patch is read with the module alone: the listing's lines leave it out", async () => {
    const { session, t, o, call, doc } = request();
    expect(session.commit([{ op: 'move', node: 'osc1', pos: { x: 900, y: 700 } }]).ok).toBe(true);
    const move = () =>
      call('kit_apply_ops', { ops: [{ op: 'move', node: 'osc1', pos: { x: 40, y: 40 } }] });
    expect((await call('kit_get_patch')).text).not.toContain('"pos"');
    const refused = await move();
    expect(refused.success).toBe(false);
    expect(refused.text).toContain(
      'Read it again with kit_get_patch {"node":"osc1"} (module osc1 (pos))',
    );
    expect(doc().nodes.osc1!.pos).toEqual({ x: 900, y: 700 });
    expect((await call('kit_get_patch', { node: 'osc1' })).text).toMatch(
      /"pos": \{\s*"x": 900,\s*"y": 700\s*\}/,
    );
    const r = await move();
    expect(r.success, r.text).toBe(true);
    expect(doc().nodes.osc1!.pos).toEqual({ x: 40, y: 40 });
    t.done(o.id);
  });

  it('cables that go on over pages count as read once every page of them was read, and one of them with a module it joins', async () => {
    const { session, t, o, call, doc } = request();
    // Long ids make the cables alone longer than one answer.
    const id = (i: number) => `gain${'x'.repeat(24)}${String(i).padStart(3, '0')}`;
    const count = 330;
    const ops: Intent[] = [];
    for (let i = 0; i < count; i++) {
      ops.push({ op: 'addNode', node: { id: id(i), type: 'kit.gain' } });
      if (i)
        ops.push({
          op: 'connect',
          id: `chain${i}`,
          from: { node: id(i - 1), port: 'out' },
          to: { node: id(i), port: 'in' },
        });
    }
    expect(session.commit(ops).ok).toBe(true);
    const cable = (i: number) => `${id(i - 1)}.out -> ${id(i)}.in`;
    const first = (await call('kit_get_patch')).text;
    const left = NOT_SHOWN('kit_get_patch').exec(first)!;
    expect(left[0]).toMatch(/\d+ of 342 cables, 344 of 344 modules/);
    expect(first).toContain(cable(1));
    expect(first).not.toContain(cable(count - 1));
    // The person takes two cables out: one the first page shows, one it has no room for.
    expect(
      session.commit([
        { op: 'disconnect', id: 'chain1' },
        { op: 'disconnect', id: `chain${count - 1}` },
      ]).ok,
    ).toBe(true);
    const connect = (i: number) =>
      call('kit_apply_ops', {
        ops: [
          {
            op: 'connect',
            from: { node: id(i - 1), port: 'out' },
            to: { node: id(i), port: 'in' },
          },
        ],
      });
    // The first page alone does not show every cable, so not what an input is connected to either.
    await call('kit_get_patch');
    const refused = await connect(count - 1);
    expect(refused.success).toBe(false);
    expect(refused.text).toContain(`kit_get_patch {"node":"${id(count - 1)}"}`);
    // Every page, read at one revision of the work: the cables now count as read whole, over the two pages they take.
    let pages = 0;
    for (let from: number | undefined; pages < 20; pages++) {
      const text = (await call('kit_get_patch', from === undefined ? {} : { from })).text;
      const more = NOT_SHOWN('kit_get_patch').exec(text);
      if (!more) break;
      from = Number(more[1]);
    }
    expect(pages).toBeGreaterThan(1);
    const r = await connect(count - 1);
    expect(r.success, r.text).toBe(true);
    // The modules the other cable joined, read alone, show that it is gone.
    expect(session.commit([{ op: 'disconnect', id: 'chain2' }]).ok).toBe(true);
    expect((await connect(2)).success).toBe(false);
    await call('kit_get_patch', { node: id(1) });
    await call('kit_get_patch', { node: id(2) });
    const alone = await connect(2);
    expect(alone.success, alone.text).toBe(true);
    expect(
      Object.values(doc().edges).filter(e => e.to.node === id(2) && e.to.port === 'in'),
    ).toHaveLength(1);
    t.done(o.id);
  });

  it('a cable the person removed counts as read from a long patch, or with "node"', async () => {
    const { session, t, o, call, doc } = request();
    // Codeboxes with long code make the patch too long to show whole.
    const long = (i: number) => `${code('abs')}\n// ${String(i).repeat(3800)}`;
    expect(
      session.commit(
        Array.from({ length: 8 }, (_, i) => [
          { op: 'addNode', node: { id: `long${i}`, type: 'kit.codebox' } },
          { op: 'setCode', node: `long${i}`, code: long(i), ports: PORTS },
        ]).flat() as Intent[],
      ).ok,
    ).toBe(true);
    expect(session.commit([{ op: 'disconnect', id: 'e4' }]).ok).toBe(true);
    const connect = () =>
      call('kit_apply_ops', {
        ops: [
          {
            op: 'connect',
            from: { node: 'cut1', port: 'out' },
            to: { node: 'filter1', port: 'cutoff' },
          },
        ],
      });
    expect((await connect()).success).toBe(false);
    // The cables come before the modules, so a patch too long for one answer still shows them all on its first page.
    expect((await call('kit_get_patch')).text).toMatch(NOT_SHOWN('kit_get_patch'));
    expect((await connect()).success).toBe(true);
    // A module read alone shows its cables too.
    expect(session.commit([{ op: 'disconnect', id: 'e5' }]).ok).toBe(true);
    const input = () =>
      call('kit_apply_ops', {
        ops: [
          {
            op: 'connect',
            from: { node: 'osc1', port: 'out' },
            to: { node: 'filter1', port: 'input' },
          },
        ],
      });
    expect((await input()).success).toBe(false);
    await call('kit_get_patch', { node: 'osc1' });
    await call('kit_get_patch', { node: 'filter1' });
    const r = await input();
    expect(r.success, r.text).toBe(true);
    expect(
      Object.values(doc().edges).some(e => e.to.node === 'filter1' && e.to.port === 'input'),
    ).toBe(true);
    t.done(o.id);
  });

  it('a part\'s definition is read alone with "node"', async () => {
    const { session, t, o, call, doc } = request();
    expect(
      session.commit([
        { op: 'makePart', ids: ['cut1', 'filter1'], name: 'Tone', id: 'tone' },
      ] as Intent[]).ok,
    ).toBe(true);
    await call('kit_get_patch');
    expect(session.commit([{ op: 'updatePart', part: 'tone', name: 'Mine' }]).ok).toBe(true);
    const rename = () =>
      call('kit_apply_ops', { ops: [{ op: 'updatePart', part: 'tone', name: 'AI' }] });
    expect((await rename()).success).toBe(false);
    expect((await call('kit_get_patch', { node: 'tone' })).text).toContain('"name": "Mine"');
    expect((await rename()).success).toBe(true);
    expect(doc().parts.tone!.name).toBe('AI');
    t.done(o.id);
  });

  it('a part whose face holds a long SVG is read whole alone with "node"', async () => {
    const { session, t, o, call, doc } = request();
    const svg = `<svg viewBox="0 0 10 10">${'<rect width="1" height="1"/>'.repeat(2400)}</svg>`;
    expect(svg.length).toBeGreaterThan(65000);
    expect(
      session.commit([
        { op: 'makePart', ids: ['cut1', 'filter1'], name: 'Tone', id: 'tone' },
        {
          op: 'updatePart',
          part: 'tone',
          face: {
            width: 200,
            height: 60,
            controls: [],
            elements: [{ id: 'art1', kind: 'svg', svg, rect: { x: 0, y: 0, w: 60, h: 60 } }],
          },
        },
      ] as Intent[]).ok,
    ).toBe(true);
    const whole = await call('kit_get_patch', { node: 'tone' });
    expect(whole.text).not.toContain('(cut,');
    const r = await call('kit_apply_ops', {
      ops: [{ op: 'updatePart', part: 'tone', name: 'AI' }],
    });
    expect(r.success, r.text).toBe(true);
    expect(doc().parts.tone!.name).toBe('AI');
    t.done(o.id);
  });

  it('a part with the id of a module it holds is read alone with that module', async () => {
    const { session, t, o, call, doc } = request();
    // A part named after a module it holds, with a face longer than one answer: no page of the listing shows it whole.
    const svg = `<svg viewBox="0 0 10 10">${'<rect width="1" height="1"/>'.repeat(2400)}</svg>`;
    expect(
      session.commit([
        { op: 'makePart', ids: ['cut1', 'filter1'], name: 'Tone', id: 'filter1' },
        {
          op: 'updatePart',
          part: 'filter1',
          face: {
            width: 200,
            height: 60,
            controls: [],
            elements: [{ id: 'art1', kind: 'svg', svg, rect: { x: 0, y: 0, w: 60, h: 60 } }],
          },
        },
      ] as Intent[]).ok,
    ).toBe(true);
    expect(doc().nodes.filter1).toBeDefined();
    expect(doc().parts.filter1).toBeDefined();
    const rename = () =>
      call('kit_apply_ops', { ops: [{ op: 'updatePart', part: 'filter1', name: 'AI' }] });
    const refused = await rename();
    expect(refused.success).toBe(false);
    expect(refused.text).toContain('Read it again with kit_get_patch {"node":"filter1"}');
    const both = await call('kit_get_patch', { node: 'filter1' });
    expect(both.text).toContain('Module filter1:');
    expect(both.text).toContain('Part filter1:');
    expect(both.text).not.toContain('(cut,');
    const r = await rename();
    expect(r.success, r.text).toBe(true);
    expect(doc().parts.filter1!.name).toBe('AI');
    t.done(o.id);
  });

  it("a part's definition counts as read after kit_get_patch even when the patch's summary cuts it off", async () => {
    const { session, t, o, call, doc } = request();
    // Thirty parts make the summary longer than it shows: the last of them are cut off it.
    const type = doc().nodes.gain1!.type;
    const ids = Array.from({ length: 30 }, (_, i) => `p${String(i).padStart(2, '0')}`);
    expect(
      session.commit(
        ids.flatMap(id => [
          { op: 'addNode', node: { id: `${id}n`, type, pos: { x: 0, y: 900 } } },
          { op: 'makePart', ids: [`${id}n`], name: `Part ${id}`, id },
        ]) as Intent[],
      ).ok,
    ).toBe(true);
    const read = (await call('kit_get_patch')).text;
    expect(read).toContain('… (truncated');
    expect(read).not.toContain('Inside (nodes with inside: "p29")');
    expect(session.commit([{ op: 'updatePart', part: 'p29', name: 'Mine' }]).ok).toBe(true);
    const rename = () =>
      call('kit_apply_ops', { ops: [{ op: 'updatePart', part: 'p29', name: 'AI' }] });
    const refused = await rename();
    expect(refused.success).toBe(false);
    expect(refused.text).toContain('Read it again with kit_get_patch (part p29)');
    expect(doc().parts.p29!.name).toBe('Mine');
    await call('kit_get_patch');
    const r = await rename();
    expect(r.success, r.text).toBe(true);
    expect(doc().parts.p29!.name).toBe('AI');
    t.done(o.id);
  });

  it('a codebox\'s code longer than kit_get_patch shows is read only with "node"', async () => {
    const { session, t, o, call, doc } = request();
    const long = `${code('abs')}\n// ${'y'.repeat(5000)}`;
    expect(
      session.commit([{ op: 'setCode', node: 'box1', code: long, ports: PORTS }] as Intent[]).ok,
    ).toBe(true);
    await call('kit_get_patch');
    const write = () => call('kit_write_codebox', { node: 'box1', code: code('sin'), ...PORTS });
    const refused = await write();
    expect(refused.success).toBe(false);
    expect(refused.text).toContain(
      'Read it again with kit_get_patch {"node":"box1"} (module box1 (code))',
    );
    expect(doc().nodes.box1!.code).toBe(long);
    const whole = await call('kit_get_patch', { node: 'box1' });
    expect(whole.text).toContain('y'.repeat(5000));
    const r = await write();
    expect(r.success, r.text).toBe(true);
    expect(doc().nodes.box1!.code).toBe(code('sin'));
    t.done(o.id);
  });

  it('a codebox as long as the work takes is read whole with "node", lines, quotes and all', async () => {
    const { session, t, o, call, doc } = request();
    const head = `${code('abs')}\n`;
    // 64,000 characters, the most a codebox holds; each line break and quote is two characters in the answer.
    const long = (head + '//"\n'.repeat((64000 - head.length) / 4)).padEnd(64000, '/');
    expect(long.length).toBe(64000);
    expect(
      session.commit([{ op: 'setCode', node: 'box1', code: long, ports: PORTS }] as Intent[]).ok,
    ).toBe(true);
    const whole = await call('kit_get_patch', { node: 'box1' });
    expect(whole.text).not.toContain('(cut,');
    expect(whole.text).toContain('Its cables:');
    const r = await call('kit_write_codebox', { node: 'box1', code: code('sin'), ...PORTS });
    expect(r.success, r.text).toBe(true);
    expect(doc().nodes.box1!.code).toBe(code('sin'));
    t.done(o.id);
  });

  it('an SVG longer than the plugin list shows is read only with "element"', async () => {
    const { session, t, o, call, doc } = request();
    const svg = (fill: string) =>
      `<svg viewBox="0 0 10 10">${'<rect width="1" height="1"/>'.repeat(20)}<circle r="4" fill="${fill}"/></svg>`;
    expect(
      session.commit([
        {
          op: 'addElement',
          element: {
            id: 'art1',
            kind: 'svg',
            svg: svg('red'),
            rect: { x: 0, y: 0, w: 100, h: 100 },
          },
        },
      ] as Intent[]).ok,
    ).toBe(true);
    expect(
      session.commit([{ op: 'updateElement', id: 'art1', set: { svg: svg('blue') } }]).ok,
    ).toBe(true);
    const edit = () =>
      call('kit_apply_ops', {
        ops: [{ op: 'updateElement', id: 'art1', set: { svg: svg('green') } }],
      });
    await call('kit_get_plugin');
    const refused = await edit();
    expect(refused.success).toBe(false);
    expect(refused.text).toContain(
      'Read it again with kit_get_plugin {"element":"art1"} (art1 on the plugin (svg))',
    );
    await call('kit_get_plugin', { element: 'art1' });
    const r = await edit();
    expect(r.success, r.text).toBe(true);
    const el = doc().ui.elements.art1!;
    expect(el.kind === 'svg' ? el.svg : null).toBe(svg('green'));
    t.done(o.id);
  });

  it('an SVG as long as the work takes is read whole with "element"', async () => {
    const { session, t, o, call, doc } = request();
    const rect = '<rect width="1" height="1"/>';
    const svg = (fill: string) =>
      `<svg viewBox="0 0 10 10">${rect.repeat(7000)}<circle r="4" fill="${fill}"/></svg>`;
    expect(svg('red').length).toBeGreaterThan(190000);
    expect(
      session.commit([
        {
          op: 'addElement',
          element: {
            id: 'art1',
            kind: 'svg',
            svg: svg('red'),
            rect: { x: 0, y: 0, w: 100, h: 100 },
          },
        },
      ] as Intent[]).ok,
    ).toBe(true);
    const whole = await call('kit_get_plugin', { element: 'art1' });
    expect(whole.text).not.toContain('(cut,');
    const r = await call('kit_apply_ops', {
      ops: [{ op: 'updateElement', id: 'art1', set: { svg: svg('green') } }],
    });
    expect(r.success, r.text).toBe(true);
    const el = doc().ui.elements.art1!;
    expect(el.kind === 'svg' ? el.svg : null).toBe(svg('green'));
    t.done(o.id);
  });

  it('a look whose CSS is longer than the plugin list shows is read only with "look"', async () => {
    const { session, t, o, call, doc } = request();
    const css = (color: string) => `.x { color: ${color}; }\n${'/* pad */\n'.repeat(60)}`;
    expect(session.commit([{ op: 'setLook', look: { css: css('red') } }]).ok).toBe(true);
    const edit = () =>
      call('kit_apply_ops', { ops: [{ op: 'setLook', look: { tokens: { accent: '#00ff00' } } }] });
    await call('kit_get_plugin');
    const refused = await edit();
    expect(refused.success).toBe(false);
    expect(refused.text).toContain('Read it again with kit_get_plugin {"look":true}');
    await call('kit_get_plugin', { look: true });
    const r = await edit();
    expect(r.success, r.text).toBe(true);
    expect(doc().ui.look.tokens.accent).toBe('#00ff00');
    expect(doc().ui.look.css).toBe(css('red'));
    t.done(o.id);
  });

  it('a look whose CSS is as long as the work takes is read whole with "look", line breaks and all', async () => {
    const { session, t, o, call, doc } = request();
    // Each line break is two characters in the answer.
    const css = `.x { color: red; }\n/*${'\n'.repeat(31000)}*/`;
    expect(session.commit([{ op: 'setLook', look: { css } }]).ok).toBe(true);
    const whole = await call('kit_get_plugin', { look: true });
    expect(whole.text).not.toContain('(cut,');
    const r = await call('kit_apply_ops', {
      ops: [{ op: 'setLook', look: { tokens: { accent: '#00ff00' } } }],
    });
    expect(r.success, r.text).toBe(true);
    expect(doc().ui.look.css).toBe(css);
    t.done(o.id);
  });

  it("a canvas's code is read only when kit_get_plugin shows that canvas alone", async () => {
    const { session, t, o, call, doc } = request();
    const canvas = (body: string) => `export default function draw(g) { ${body} }`;
    expect(
      session.commit([
        {
          op: 'addElement',
          element: {
            id: 'canvas1',
            kind: 'canvas',
            code: canvas('// a'),
            rect: { x: 0, y: 0, w: 100, h: 100 },
          },
        },
      ] as Intent[]).ok,
    ).toBe(true);
    await call('kit_get_plugin');
    expect(
      session.commit([{ op: 'updateElement', id: 'canvas1', set: { code: canvas('// mine') } }]).ok,
    ).toBe(true);
    const edit = () =>
      call('kit_apply_ops', {
        ops: [{ op: 'updateElement', id: 'canvas1', set: { code: canvas('// ai') } }],
      });
    await call('kit_get_plugin');
    const refused = await edit();
    expect(refused.success).toBe(false);
    expect(refused.text).toContain(
      'Read it again with kit_get_plugin {"element":"canvas1"} (canvas1 on the plugin (code))',
    );
    const codeOf = () => {
      const el = doc().ui.elements.canvas1!;
      return el.kind === 'canvas' ? el.code : null;
    };
    expect(codeOf()).toBe(canvas('// mine'));
    await call('kit_get_plugin', { canvas: 'canvas1' });
    expect((await edit()).success).toBe(true);
    expect(codeOf()).toBe(canvas('// ai'));
    t.done(o.id);
  });

  it("a canvas's code as long as the work takes is read whole when kit_get_plugin shows that canvas alone", async () => {
    const { session, t, o, call, doc } = request();
    const long = 'export default function draw(g) {}\n'.padEnd(64000, '/');
    expect(
      session.commit([
        {
          op: 'addElement',
          element: {
            id: 'canvas1',
            kind: 'canvas',
            code: long,
            rect: { x: 0, y: 0, w: 100, h: 100 },
          },
        },
      ] as Intent[]).ok,
    ).toBe(true);
    // The listing shows all of the canvas the person added but its code, which the canvas alone shows.
    await call('kit_get_plugin');
    const whole = await call('kit_get_plugin', { canvas: 'canvas1' });
    expect(whole.text).not.toContain('(cut,');
    const r = await call('kit_apply_ops', {
      ops: [
        { op: 'updateElement', id: 'canvas1', set: { code: 'export default function draw(g) {}' } },
      ],
    });
    expect(r.success, r.text).toBe(true);
    const el = doc().ui.elements.canvas1!;
    expect(el.kind === 'canvas' ? el.code.length : null).toBe(34);
    t.done(o.id);
  });

  it("a canvas read alone counts as read for what it shows, not for the person's change to its look", async () => {
    const { session, t, o, call, doc } = request();
    expect(
      session.commit([
        {
          op: 'addElement',
          element: {
            id: 'canvas1',
            kind: 'canvas',
            code: 'export default function draw(g) {}',
            rect: { x: 0, y: 0, w: 100, h: 100 },
          },
        },
      ] as Intent[]).ok,
    ).toBe(true);
    await call('kit_get_plugin');
    // The person fades the canvas; the AI then reads its code alone.
    expect(
      session.commit([{ op: 'updateElement', id: 'canvas1', set: { style: { opacity: 0.5 } } }]).ok,
    ).toBe(true);
    await call('kit_get_plugin', { canvas: 'canvas1' });
    const restyle = () =>
      call('kit_apply_ops', {
        ops: [{ op: 'updateElement', id: 'canvas1', set: { style: { opacity: 1 } } }],
      });
    const opacity = () => doc().ui.elements.canvas1!.style?.opacity;
    const refused = await restyle();
    expect(refused.success).toBe(false);
    expect(refused.text).toContain('Read it again with kit_get_plugin {"element":"canvas1"}');
    expect(opacity()).toBe(0.5);
    await call('kit_get_plugin', { element: 'canvas1' });
    const r = await restyle();
    expect(r.success, r.text).toBe(true);
    expect(opacity()).toBe(1);
    t.done(o.id);
  });

  it("a knob's value that the plugin listing rounds counts as read only where it is shown exactly", async () => {
    const { session, t, o, call, doc } = request();
    const set = (value: number) =>
      session.commit([{ op: 'setValue', node: 'knob1', port: 'value', value }] as Intent[]).ok;
    expect(set(0.1234)).toBe(true);
    await call('kit_get_plugin');
    // The person turns the knob a little: the listing rounds it to what it showed before.
    expect(set(0.12349)).toBe(true);
    const listing = await call('kit_get_plugin');
    expect(listing.text).toContain('"value":"0.123"');
    const turn = () =>
      call('kit_apply_ops', {
        ops: [{ op: 'setValue', node: 'knob1', port: 'value', value: 0.5 }],
      });
    const refused = await turn();
    expect(refused.success).toBe(false);
    expect(refused.text).toContain('Read it again with kit_get_patch');
    expect(doc().nodes.knob1!.values.value).toBe(0.12349);
    await call('kit_get_patch');
    const r = await turn();
    expect(r.success, r.text).toBe(true);
    expect(doc().nodes.knob1!.values.value).toBe(0.5);
    t.done(o.id);
  });

  it('a refusal over a control the person added names the read that shows what the AI changes of it', async () => {
    const { session, t, o, call, doc } = request();
    // The person adds a knob with its place on the plugin, which kit_get_patch does not show.
    expect(
      session.commit([
        {
          op: 'addNode',
          node: { id: 'knob3', type: 'ui.knob', panel: { x: 100, y: 100, w: 64, h: 80 } },
        },
      ] as Intent[]).ok,
    ).toBe(true);
    await call('kit_get_patch');
    const move = () =>
      call('kit_apply_ops', {
        ops: [{ op: 'setRect', id: 'knob3', rect: { x: 300, y: 100, w: 64, h: 80 } }],
      });
    const refused = await move();
    expect(refused.success).toBe(false);
    expect(refused.text).toContain('Read it again with kit_get_plugin {"element":"knob3"}');
    expect(doc().nodes.knob3!.panel?.x).toBe(100);
    await call('kit_get_plugin', { element: 'knob3' });
    const r = await move();
    expect(r.success, r.text).toBe(true);
    expect(doc().nodes.knob3!.panel?.x).toBe(300);
    t.done(o.id);
  });

  it('a control the person added counts as read for what the AI changes of it only where that was shown exactly', async () => {
    const { session, t, o, call, doc } = request();
    // The person adds a knob: the plugin listing shows its value rounded.
    expect(
      session.commit([
        { op: 'addNode', node: { id: 'knob2', type: 'ui.knob', values: { value: 0.12349 } } },
        { op: 'setPanel', node: 'knob2', panel: { x: 100, y: 100, w: 64, h: 80 } },
      ] as Intent[]).ok,
    ).toBe(true);
    await call('kit_get_plugin');
    const turn = () =>
      call('kit_apply_ops', {
        ops: [{ op: 'setValue', node: 'knob2', port: 'value', value: 0.5 }],
      });
    const refused = await turn();
    expect(refused.success).toBe(false);
    expect(refused.text).toContain('Read it again with kit_get_patch');
    expect(doc().nodes.knob2!.values.value).toBe(0.12349);
    await call('kit_get_patch');
    const r = await turn();
    expect(r.success, r.text).toBe(true);
    expect(doc().nodes.knob2!.values.value).toBe(0.5);
    t.done(o.id);
  });

  it('a control the person took off the plugin counts as read once kit_get_plugin lists what is on it', async () => {
    const { session, t, o, call, doc } = request();
    const place = { x: 20, y: 200, w: 200, h: 60 };
    expect(
      session.commit([
        { op: 'addNode', node: { id: 'meter1', type: 'ui.meter' } },
        { op: 'setPanel', node: 'meter1', panel: place },
      ] as Intent[]).ok,
    ).toBe(true);
    await call('kit_get_plugin');
    expect(session.commit([{ op: 'setPanel', node: 'meter1', panel: null }]).ok).toBe(true);
    const back = () =>
      call('kit_apply_ops', { ops: [{ op: 'setPanel', node: 'meter1', panel: place }] });
    await call('kit_get_patch');
    const refused = await back();
    expect(refused.success).toBe(false);
    expect(refused.text).toContain('kit_get_plugin {"element":"meter1"} (module meter1 (panel))');
    expect(refused.text).toContain("kit_get_plugin (the plugin's order)");
    await call('kit_get_plugin', { element: 'meter1' });
    const orderUnread = await back();
    expect(orderUnread.success).toBe(false);
    expect(orderUnread.text).toContain("Read it again with kit_get_plugin (the plugin's order)");
    expect(doc().nodes.meter1!.panel).toBeUndefined();
    await call('kit_get_plugin');
    const r = await back();
    expect(r.success, r.text).toBe(true);
    expect(doc().nodes.meter1!.panel).toBeDefined();
    t.done(o.id);
  });

  it('a read still counts for what no later read showed, however many reads come after it', async () => {
    const { session, t, o, call, doc } = request();
    expect(
      session.commit([{ op: 'setRect', id: 'knob1', rect: { x: 300, y: 200, w: 64, h: 80 } }]).ok,
    ).toBe(true);
    await call('kit_get_plugin');
    for (let i = 0; i < 80; i++) await call('kit_get_patch');
    const r = await call('kit_apply_ops', {
      ops: [{ op: 'setRect', id: 'knob1', rect: { x: 400, y: 100, w: 64, h: 80 } }],
    });
    expect(r.success, r.text).toBe(true);
    expect(doc().nodes.knob1!.panel?.x).toBe(400);
    t.done(o.id);
  });

  it('the order on the plugin counts as read from a long listing, and a control off the plugin is read alone', async () => {
    const { session, t, o, call, doc } = request();
    // Long decorations make the listing longer than it shows.
    expect(
      session.commit(
        Array.from({ length: 15 }, (_, i) => ({
          op: 'addElement',
          element: {
            id: `note${i}`,
            kind: 'text',
            text: 'n'.repeat(2000),
            rect: { x: 0, y: i * 10, w: 50, h: 10 },
          },
        })) as Intent[],
      ).ok,
    ).toBe(true);
    expect(session.commit([{ op: 'arrange', ids: ['note0'], to: 'front' }] as Intent[]).ok).toBe(
      true,
    );
    const arrange = () =>
      call('kit_apply_ops', { ops: [{ op: 'arrange', ids: ['note1'], to: 'front' }] });
    expect((await arrange()).success).toBe(false);
    expect((await call('kit_get_plugin')).text).toMatch(NOT_SHOWN('kit_get_plugin'));
    const r = await arrange();
    expect(r.success, r.text).toBe(true);
    expect(doc().ui.order.at(-1)).toBe('note1');
    // A decoration the first page has no room for counts as read from the page that shows it.
    expect(session.commit([{ op: 'updateElement', id: 'note1', set: { text: 'mine' } }]).ok).toBe(
      true,
    );
    const retext = () =>
      call('kit_apply_ops', { ops: [{ op: 'updateElement', id: 'note1', set: { text: 'ai' } }] });
    const first = (await call('kit_get_plugin')).text;
    expect(first).not.toContain('"id":"note1"');
    expect((await retext()).success).toBe(false);
    const rest = await call('kit_get_plugin', {
      from: Number(NOT_SHOWN('kit_get_plugin').exec(first)![1]),
    });
    expect(rest.text).toContain('"id":"note1"');
    const retexted = await retext();
    expect(retexted.success, retexted.text).toBe(true);
    // A keyboard off the plugin is not in the listing; read alone, its look counts as read.
    expect(
      session.commit([
        { op: 'addNode', node: { id: 'keys1', type: 'ui.keyboard' } },
        { op: 'setStyle', node: 'keys1', style: { tokens: { accent: '#ff0000' } } },
      ] as Intent[]).ok,
    ).toBe(true);
    const style = () =>
      call('kit_apply_ops', {
        ops: [{ op: 'setStyle', node: 'keys1', style: { tokens: { accent: '#00ff00' } } }],
      });
    const refused = await style();
    expect(refused.success).toBe(false);
    expect(refused.text).toContain('kit_get_plugin {"element":"keys1"}');
    await call('kit_get_plugin', { element: 'keys1' });
    const styled = await style();
    expect(styled.success, styled.text).toBe(true);
    expect(doc().nodes.keys1!.style?.tokens?.accent).toBe('#00ff00');
    t.done(o.id);
  });

  it('assets too many for one answer count as read once every page of them was read', async () => {
    const { session, t, o, call, doc } = request();
    const id = (i: number) => `assets/s${i}.wav`;
    const asset = (i: number, title: string) => ({
      id: id(i),
      name: `s${i}.wav`,
      mime: 'audio/wav',
      bytes: 44,
      hash: `sha256-${String(i).padStart(64, '0')}`,
      source: { title },
    });
    expect(
      session.commit(
        Array.from({ length: 100 }, (_, i) => ({
          op: 'addAsset',
          asset: asset(i, `${i} `.padEnd(300, 't')),
        })) as Intent[],
      ).ok,
    ).toBe(true);
    const first = await call('kit_get_plugin');
    expect(first.text).toContain('Assets in this patch (100;');
    const next =
      /Not shown \(no room\): (\d+) of 100 assets[^\n]*kit_get_plugin \{"from": (\d+)\}/.exec(
        first.text,
      );
    expect(next, first.text.slice(-300)).not.toBeNull();
    // The person removes an asset the first page had no room for.
    expect(session.commit([{ op: 'removeAsset', id: id(99) }] as Intent[]).ok).toBe(true);
    const add = () =>
      call('kit_apply_ops', { ops: [{ op: 'addAsset', asset: asset(99, 'mine') }] });
    await call('kit_get_plugin');
    const refused = await add();
    expect(refused.success).toBe(false);
    expect(refused.text).toContain('Read it again with kit_get_plugin (file assets/s99.wav)');
    // Every page of the assets at this revision: the list is read whole, with what is not in it.
    let from: number | undefined;
    for (let pages = 0; pages < 20; pages++) {
      const page = await call('kit_get_plugin', from ? { from } : {});
      const more = /of \d+ assets[^\n]*kit_get_plugin \{"from": (\d+)\}/.exec(page.text);
      if (!more) break;
      from = Number(more[1]);
    }
    const r = await add();
    expect(r.success, r.text).toBe(true);
    expect(Object.keys(doc().files)).toContain(id(99));
    t.done(o.id);
  });

  it('groups too many for one answer count as read once every page of them was read', async () => {
    const { session, t, o, call, doc } = request();
    // 32 characters each, the longest an id may be; with the request's title, as many decorations as a plugin holds.
    const el = (i: number) => `decorationWithAVeryLongName${String(i).padStart(5, '0')}`;
    const ops: unknown[] = [];
    for (let i = 0; i < 498; i++)
      ops.push({
        op: 'addElement',
        element: { id: el(i), kind: 'text', text: 'x', rect: { x: 0, y: 0, w: 10, h: 10 } },
      });
    for (let i = 0; i < 498; i += 2) ops.push({ op: 'group', ids: [el(i), el(i + 1)] });
    const made = session.commit(ops as Intent[]);
    expect(made.ok, made.ok ? '' : made.error.message).toBe(true);
    const groups = () => Object.keys(doc().ui.groups);
    expect(groups()).toHaveLength(249);
    await call('kit_get_plugin');
    // The person takes one group apart.
    expect(session.commit([{ op: 'ungroup', id: groups()[248]! }] as Intent[]).ok).toBe(true);
    const regroup = () =>
      call('kit_apply_ops', { ops: [{ op: 'group', ids: [el(496), el(497)] }] });
    await call('kit_get_plugin');
    const refused = await regroup();
    expect(refused.success).toBe(false);
    expect(refused.text).toContain('Read it again with kit_get_plugin');
    let from: number | undefined;
    for (let pages = 0; pages < 40; pages++) {
      const page = await call('kit_get_plugin', from ? { from } : {});
      const more = /Not shown \(no room\)[^\n]*kit_get_plugin \{"from": (\d+)\}/.exec(page.text);
      if (!more) break;
      from = Number(more[1]);
    }
    const r = await regroup();
    expect(r.success, r.text).toBe(true);
    expect(groups()).toHaveLength(249);
    t.done(o.id);
  });

  it('a group too long to share the first page with its other lines is read from a page of its own', async () => {
    const { session, t, o, call, doc } = request();
    // 32 characters each, the longest an id may be; with the request's title, as many decorations as a plugin holds,
    // all in one group, and a long brief and long reasons for the origins on the first page.
    const el = (i: number) => `decorationWithAVeryLongName${String(i).padStart(5, '0')}`;
    const ids = Array.from({ length: 499 }, (_, i) => el(i));
    const made = session.commit([
      ...ids.map(id => ({
        op: 'addElement',
        element: { id, kind: 'text', text: 'x', rect: { x: 0, y: 0, w: 10, h: 10 } },
      })),
      { op: 'group', ids },
      { op: 'setBrief', brief: 'b'.repeat(2000) },
      {
        op: 'setNetwork',
        network: Array.from({ length: 20 }, (_, i) => ({
          origin: `https://host${i}.example.com`,
          reason: 'r'.repeat(200),
        })),
      },
    ] as Intent[]);
    expect(made.ok, made.ok ? '' : made.error.message).toBe(true);
    await call('kit_get_plugin');
    // The person takes two decorations out into a group of their own.
    expect(session.commit([{ op: 'group', ids: [el(0), el(1)] }] as Intent[]).ok).toBe(true);
    const small = Object.keys(doc().ui.groups).find(g => doc().ui.groups[g]!.length === 2)!;
    const ungroup = () => call('kit_apply_ops', { ops: [{ op: 'ungroup', id: small }] });
    const first = await call('kit_get_plugin');
    expect(first.text).toMatch(/kit_get_plugin \{"from": 1\}\.$/);
    expect((await ungroup()).success).toBe(false);
    let from = 1;
    for (let pages = 0; pages < 40; pages++) {
      const page = await call('kit_get_plugin', { from });
      const more = NOT_SHOWN('kit_get_plugin').exec(page.text);
      if (!more) break;
      from = Number(more[1]);
    }
    const r = await ungroup();
    expect(r.success, r.text).toBe(true);
    expect(doc().ui.groups[small]).toBeUndefined();
    t.done(o.id);
  });

  it('the order on a plugin with more on it than the first page has room for counts as read once "On the plugin" was read through', async () => {
    const { session, t, o, call, doc } = request();
    // Decorations the person added by hand, with ids of 32 characters (the longest an id may be): the order and the list
    // of what the person changed are longer together than one answer.
    const id = (kind: string, i: number) =>
      `${kind}WithAnUncommonlyLongName${String(i).padStart(4, '0')}`.slice(0, 32);
    const ops: unknown[] = [];
    for (let i = 0; i < 350; i++)
      ops.push({
        op: 'addElement',
        element: { id: id('deco', i), kind: 'text', text: 'x', rect: { x: 0, y: 0, w: 10, h: 10 } },
      });
    const made = session.commit(ops as Intent[]);
    expect(made.ok, made.ok ? '' : made.error.message).toBe(true);
    await call('kit_get_plugin');
    // The person brings a decoration to the front.
    expect(
      session.commit([{ op: 'arrange', ids: [id('deco', 0)], to: 'front' }] as Intent[]).ok,
    ).toBe(true);
    const arrange = () =>
      call('kit_apply_ops', { ops: [{ op: 'arrange', ids: [id('deco', 1)], to: 'front' }] });
    const first = await call('kit_get_plugin');
    expect(first.text).toContain(
      'The order on the plugin, back to front: as "On the plugin" lists it below (',
    );
    // What the person added by hand, the newest of it, leaves the first page room for the lists.
    expect(first.text).toMatch(
      /keep these unless the request is about them; the \d+ newest of \d+\)/,
    );
    expect((await arrange()).success).toBe(false);
    let from = Number(NOT_SHOWN('kit_get_plugin').exec(first.text)![1]);
    for (let pages = 0; pages < 40; pages++) {
      const page = await call('kit_get_plugin', { from });
      const more = NOT_SHOWN('kit_get_plugin').exec(page.text);
      if (!more) break;
      from = Number(more[1]);
    }
    const r = await arrange();
    expect(r.success, r.text).toBe(true);
    expect(doc().ui.order.at(-1)).toBe(id('deco', 1));
    t.done(o.id);
  });

  it('a refusal over things two tools show names both', async () => {
    const { session, t, o, call } = request();
    expect(
      session.commit([
        { op: 'setValue', node: 'cut1', port: 'hz', value: 444 },
        { op: 'updateElement', id: 'title1', set: { text: 'MY TITLE' } },
      ]).ok,
    ).toBe(true);
    const r = await call('kit_apply_ops', {
      ops: [
        { op: 'setValue', node: 'cut1', port: 'hz', value: 2000 },
        { op: 'updateElement', id: 'title1', set: { text: 'AI TITLE' } },
      ],
    });
    expect(r.success).toBe(false);
    expect(r.text).toContain(
      'Read them again with kit_get_patch (module cut1 (hz)) and kit_get_plugin {"element":"title1"} (title1 on the plugin (text))',
    );
    t.done(o.id);
  });
});
