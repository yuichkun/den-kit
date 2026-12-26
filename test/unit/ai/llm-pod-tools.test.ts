// The AI's pod tools (kit_bash, kit_read_file, kit_write_file) against a pod
// stand-in: what they report, what lands in the work (one step of the request),
// what does not (a file the person changed that the AI has not read, a command
// whose project another agent took meanwhile), and what they say when there is
// no pod.
import { sha256, textFiles } from '../../../src/work/files.ts';
import { assetsOf } from '../../../src/work/ui.ts';
import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { starter } from '../../../src/work/starters.ts';
import { applyIntents, type Intent } from '../../../src/work/ops.ts';
import { LlmWorkspace, type PodAccess, type WorkspaceDeps } from '../../../src/ai/llm-workspace.ts';
import {
  KIT_TOOLS,
  KIT_TOOL_NAMES,
  developerInstructions,
  toolDeadlineMs,
} from '../../../src/ai/llm-spec.ts';
import { describePlugin, uiReference } from '../../../src/ai/plugin-tools.ts';
import { checkPlugin } from '../../../src/screen/checks.ts';
import type { Land, PartReport, ReadBack } from '../../../src/workspace/pod-session.ts';
import { AiRequests } from '../../../src/ai/requests.ts';
import { LlmController, type LlmTransport } from '../../../src/ai/llm.ts';
import { testSession } from '../../helpers/test-session.ts';
import { FakeLlmTransport } from '../../helpers/fake-llm-transport.ts';

/** A pod whose files are a map; commands are scripted by the test. What the work refuses goes back as the pod was last kept. */
function fakePod(
  files: Record<string, string>,
  run: (
    command: string,
    files: Record<string, string>,
  ) => { output: string; exitCode: number | null; timedOut?: boolean } = () => ({
    output: '',
    exitCode: 0,
  }),
) {
  const state = {
    files: { ...files },
    base: { ...files },
    commands: [] as string[],
    parts: {} as Record<string, PartReport>,
    off: null as null | { reason: string; fix?: string },
    ensured: 0,
  };
  const pod: PodAccess & { keepChanges(land: Land): Promise<ReadBack> } = {
    unavailable: () => state.off,
    ensure: async () => {
      state.ensured++;
    },
    bash: async (command, _timeoutMs, land) => {
      state.commands.push(command);
      const r = run(command, state.files);
      const result = { exitCode: r.exitCode, output: r.output, timedOut: !!r.timedOut, ms: 12 };
      return { result, ...(await pod.keepChanges(land)) };
    },
    readFile: async path => state.files[path] ?? null,
    writeFile: async (path, text, land) => {
      state.files[path] = text;
      return pod.keepChanges(land);
    },
    keepChanges: async land => {
      const out: Record<string, string | null> = {};
      for (const [p, t] of Object.entries(state.files)) if (state.base[p] !== t) out[p] = t;
      for (const p of Object.keys(state.base)) if (!(p in state.files)) out[p] = null;
      const changes = Object.fromEntries(
        Object.entries(out).map(([p, t]) => [
          p,
          t === null
            ? ('deleted' as const)
            : p in state.base
              ? ('changed' as const)
              : ('new' as const),
        ]),
      );
      const kept = state.base;
      state.base = { ...state.files };
      if (!Object.keys(out).length) return { changes, skipped: [] };
      const r = land([{ op: 'setProjectFiles', files: out }]);
      if (r.ok) return { changes, skipped: [] };
      state.files = { ...kept };
      state.base = { ...kept };
      return { changes, skipped: [], refused: r.message };
    },
    projectDir: () => '/home/user/work',
    parts: () => state.parts,
    status: () => ({ state: 'ready', message: 'Ready.' }),
  };
  return { pod, state };
}

function workspace(
  pod?: PodAccess,
  doc = starter('bass', catalog),
  extra: Partial<WorkspaceDeps> = {},
) {
  const landed: Array<{ intents: Intent[]; label: string }> = [];
  const live = { doc };
  const deps: WorkspaceDeps = {
    catalog,
    images: false,
    read: () => live.doc,
    land: (intents, label) => {
      try {
        live.doc = applyIntents(live.doc, intents, catalog).doc;
        landed.push({ intents, label });
        return { ok: true };
      } catch (error) {
        return { ok: false, message: (error as Error).message };
      }
    },
    compile: async () => ({ ok: true, ms: 1 }),
    render: async () => {
      throw new Error('no');
    },
    look: async d => ({
      issues: checkPlugin(d, catalog),
      png: null,
      width: d.panel.width,
      height: d.panel.height,
      ms: 1,
    }),
    pod,
    ...extra,
  };
  return { ws: new LlmWorkspace(deps), landed, live, deps };
}

describe('pod tools: specs and instructions', () => {
  it('the tools exist and the instructions tell the model it has a shell and files in the pod', () => {
    for (const name of ['kit_bash', 'kit_read_file', 'kit_write_file'])
      expect(KIT_TOOL_NAMES.has(name)).toBe(true);
    expect(KIT_TOOLS.find(t => t.name === 'kit_bash')?.description).toMatch(
      /den-kit rebuilds code parts when their files change/,
    );
    const text = developerInstructions('…', { workspace: true, subAgents: 4 });
    expect(text).not.toMatch(/cannot run shell commands/);
    expect(text).toMatch(/kit_bash runs commands there/);
    expect(text).toMatch(/AGENTS\.md/);
    expect(uiReference('code')).toMatch(/src\/parts\/<name>\.ts/);
  });
  it("the bridge waits longer for the pod's tools: the pod may start first, and a command runs as long as it was given", () => {
    expect(toolDeadlineMs('kit_get_patch', {}, 90_000)).toBe(90_000);
    expect(toolDeadlineMs('kit_look', {}, 90_000)).toBe(90_000);
    expect(toolDeadlineMs('kit_bash', { command: 'ls' }, 90_000)).toBe(120_000 + 600_000);
    expect(toolDeadlineMs('kit_bash', { command: 'npm run build', timeout_s: 600 }, 90_000)).toBe(
      1_200_000,
    );
    expect(toolDeadlineMs('kit_bash', { command: 'x', timeout_s: 'soon' }, 90_000)).toBe(720_000);
    expect(toolDeadlineMs('kit_write_file', {}, 90_000)).toBe(600_000);
    expect(toolDeadlineMs('kit_read_file', null, 300)).toBe(600_000);
  });
});

describe('pod tools', () => {
  it('the lead rechecks the combined screen after a sub-agent changes project files alone', async () => {
    const { pod } = fakePod({});
    const checked: number[] = [];
    const {
      ws: lead,
      deps,
      live,
    } = workspace(pod, undefined, {
      verifyEdits: true,
      look: async doc => {
        checked.push(doc.revision);
        return { issues: [], png: null, width: doc.panel.width, height: doc.panel.height, ms: 1 };
      },
    });
    const child = new LlmWorkspace(deps, lead);
    const finish = () => lead.call('kit_finish', { summary: 'Checked the plugin.' });
    const expected: number[] = [];
    for (const [path, content] of [
      ['src/parts/reels.ts', 'export default 1;'],
      ['package.json', '{"dependencies":{"three":"0.180.0"}}'],
    ] as const) {
      expect((await child.call('kit_write_file', { path, content })).success).toBe(true);
      expected.push(live.doc.revision);
      expect(lead.summary).toBeNull();
      expect((await finish()).success).toBe(true);
      expect(lead.summary).toBe('Checked the plugin.');
      expect(checked).toEqual(expected);
    }
    await child.call('kit_bash', { command: 'git status' });
    expect((await finish()).success).toBe(true);
    expect(checked).toEqual(expected);
  });

  it('kit_bash runs in the project, reports output and exit status, and keeps changed files in the work as one step', async () => {
    const { pod, state } = fakePod({ 'package.json': '{}' }, (command, files) => {
      if (command.startsWith('cat > src/parts/meter.ts')) {
        files['src/parts/meter.ts'] = 'export default 1;\n';
        return { output: '', exitCode: 0 };
      }
      if (command === 'npm run check')
        return { output: 'src/parts/meter.ts(1,1): error TS2322: nope', exitCode: 2 };
      return { output: 'ok', exitCode: 0 };
    });
    const { ws, landed, live } = workspace(pod);
    const r1 = await ws.call('kit_bash', {
      command: "cat > src/parts/meter.ts <<'EOF'\nexport default 1;\nEOF",
    });
    expect(r1.success).toBe(true);
    expect(r1.text).toMatch(/\[exit 0/);
    expect(r1.text).toMatch(/Kept in the work: src\/parts\/meter\.ts \(new\)/);
    expect(landed).toHaveLength(1);
    expect(landed[0]!.intents[0]).toMatchObject({ op: 'setProjectFiles' });
    expect(textFiles(live.doc.files)['src/parts/meter.ts']).toBe('export default 1;\n');
    expect(ws.projectTouched).toBe(true);
    const r2 = await ws.call('kit_bash', { command: 'npm run check' });
    expect(r2.text).toContain('error TS2322');
    expect(r2.text).toMatch(/\[exit 2/);
    expect(landed).toHaveLength(1);
    expect(state.commands).toEqual([
      "cat > src/parts/meter.ts <<'EOF'\nexport default 1;\nEOF",
      'npm run check',
    ]);
  });
  it('kit_bash says which files and assets the work kept, what it left out and why, and why nothing could be kept', async () => {
    const { pod } = fakePod({});
    const { ws, landed } = workspace(pod);
    pod.keepChanges = async land => {
      expect(land([{ op: 'setName', name: 'Kept' }]).ok).toBe(true);
      return {
        changes: {
          'assets/logo.svg': 'changed',
          'assets/kick.wav': 'new',
          'assets/old.png': 'deleted',
          'src/main.ts': 'changed',
        },
        skipped: ['gen.sh (why)', 'assets/loop.wav (why)'],
      };
    };
    const r = await ws.call('kit_bash', { command: 'node gen.mjs' });
    expect(r.success).toBe(true);
    expect(r.text).toContain(
      'Kept in the work: assets/kick.wav (new), assets/logo.svg (changed), assets/old.png (deleted), src/main.ts (changed).',
    );
    expect(r.text).toContain('Not kept: gen.sh (why); assets/loop.wav (why).');
    expect(landed).toHaveLength(1);
    expect(ws.projectTouched).toBe(true);
    pod.keepChanges = async () => ({
      changes: { 'src/main.ts': 'changed' },
      skipped: [],
      refused: 'The work changed meanwhile.',
    });
    // The command ran, but what it changed did not land: that fails.
    expect(await ws.call('kit_bash', { command: 'true' })).toMatchObject({
      success: false,
      text: expect.stringContaining(
        'The project changed (src/main.ts (changed)) but could not be kept in the work: The work changed meanwhile.',
      ),
    });
  });
  it('a command does not keep its changes when another agent took the screen project while it ran; they do not land later either', async () => {
    let holder: string | null = null;
    const { pod, state } = fakePod({ 'src/main.ts': 'work\n' }, (command, files) => {
      if (command === 'regen') {
        holder = 'The screen project is held by “Project” while it works. Wait until it is done.';
        files['src/main.ts'] = 'regenerated\n';
      }
      return { output: '', exitCode: 0 };
    });
    const doc = applyIntents(
      starter('bass', catalog),
      [{ op: 'setProjectFiles', files: { 'src/main.ts': 'work\n' } }],
      catalog,
    ).doc;
    const { ws, landed, live } = workspace(pod, doc, { project: () => holder });
    expect(await ws.call('kit_bash', { command: 'regen' })).toMatchObject({
      success: false,
      text: expect.stringContaining(
        'could not be kept in the work: The screen project is held by “Project” while it works.',
      ),
    });
    expect(landed).toEqual([]);
    expect(ws.landed).toBe(0);
    expect(textFiles(live.doc.files)['src/main.ts']).toBe('work\n');
    expect(state.files['src/main.ts']).toBe('work\n');
    // Once the project is free again, the next command keeps nothing of it.
    holder = null;
    expect((await ws.call('kit_bash', { command: 'true' })).success).toBe(true);
    expect(landed).toEqual([]);
  });
  it('a command that runs too long says so', async () => {
    const { pod } = fakePod({}, () => ({ output: 'partial', exitCode: null, timedOut: true }));
    const { ws } = workspace(pod);
    const r = await ws.call('kit_bash', { command: 'npm run dev', timeout_s: 5 });
    expect(r.text).toMatch(/stopped after 5 s/);
  });
  it('kit_read_file reads whole files or lines, inside the project only', async () => {
    const { pod } = fakePod({ 'AGENTS.md': 'one\ntwo\nthree\nfour' });
    const { ws } = workspace(pod);
    expect((await ws.call('kit_read_file', { path: 'AGENTS.md' })).text).toBe(
      'AGENTS.md (4 lines):\none\ntwo\nthree\nfour',
    );
    expect(
      (
        await ws.call('kit_read_file', {
          path: '/home/user/work/AGENTS.md',
          from_line: 2,
          to_line: 3,
        })
      ).text,
    ).toBe('AGENTS.md (4 lines; lines 2–3):\ntwo\nthree');
    expect((await ws.call('kit_read_file', { path: 'nope.ts' })).success).toBe(false);
    for (const bad of ['/etc/passwd', '../x', 'node_modules/vite/package.json'])
      expect((await ws.call('kit_read_file', { path: bad })).success, bad).toBe(false);
  });
  it('kit_write_file writes and keeps it; the generated controls file is refused', async () => {
    const { pod, state } = fakePod({});
    const { ws, live } = workspace(pod);
    const r = await ws.call('kit_write_file', {
      path: 'src/parts/dial.ts',
      content: 'export default 2;\n',
    });
    expect(r.success).toBe(true);
    expect(state.files['src/parts/dial.ts']).toBe('export default 2;\n');
    expect(textFiles(live.doc.files)['src/parts/dial.ts']).toBe('export default 2;\n');
    expect(
      (await ws.call('kit_write_file', { path: 'src/kit/controls.ts', content: 'x' })).success,
    ).toBe(false);
    expect((await ws.call('kit_write_file', { path: 'a.ts' })).success).toBe(false);
  });
  it('kit_write_file fails when the work refuses the file or leaves it out', async () => {
    const { pod } = fakePod({});
    const { ws } = workspace(pod);
    pod.keepChanges = async () => ({
      changes: { 'src/a.ts': 'new' },
      skipped: [],
      refused: 'The work changed meanwhile.',
    });
    expect(await ws.call('kit_write_file', { path: 'src/a.ts', content: 'a' })).toMatchObject({
      success: false,
      text: expect.stringContaining('could not be kept in the work: The work changed meanwhile.'),
    });
    pod.keepChanges = async () => ({ changes: {}, skipped: ['gen.sh (outside assets/)'] });
    expect(await ws.call('kit_write_file', { path: 'gen.sh', content: 'echo' })).toMatchObject({
      success: false,
      text: expect.stringContaining('Not kept: gen.sh (outside assets/).'),
    });
  });
  it('only reports a write with no changes when the work already holds those contents', async () => {
    const { pod } = fakePod({});
    const content = '<svg/>';
    const bytes = new TextEncoder().encode(content);
    const doc = starter('bass', catalog);
    doc.files = {
      'src/b.ts': { text: 'b' },
      'assets/icon.svg': { hash: await sha256(bytes), bytes: bytes.length, type: 'image/svg+xml' },
    };
    const { ws } = workspace(pod, doc);
    pod.keepChanges = async () => ({ changes: {}, skipped: [] });
    const write = (path: string, content: string) => ws.call('kit_write_file', { path, content });
    expect((await write('src/b.ts', 'b')).success).toBe(true);
    expect((await write('assets/icon.svg', content)).success).toBe(true);
    for (const path of ['src/b.ts', 'src/missing.ts', 'assets/icon.svg']) {
      const answer = await write(path, 'different');
      expect(answer.success).toBe(false);
      expect(answer.text).toContain(path);
      expect(answer.text).not.toContain('Wrote');
    }
  });
  it('reports how the code parts on the plugin are doing', async () => {
    const { pod, state } = fakePod({ 'src/parts/meter.ts': 'x' });
    let doc = applyIntents(
      starter('bass', catalog),
      [
        { op: 'setProjectFiles', files: { 'src/parts/meter.ts': 'x' } },
        {
          op: 'addElement',
          element: {
            id: 'code1',
            kind: 'code',
            part: 'meter',
            rect: { x: 0, y: 0, w: 100, h: 80 },
            props: {},
          },
        },
      ],
      catalog,
    ).doc;
    state.parts.code1 = {
      part: 'meter',
      state: 'error',
      error: 'TypeError: kit.vale is not a function',
      logs: [],
    };
    const { ws } = workspace(pod, doc);
    const r = await ws.call('kit_bash', { command: 'true' });
    expect(r.text).toContain(
      'Code parts on the plugin: code1 (part "meter"): error — TypeError: kit.vale is not a function',
    );
    doc = ws['deps'].read();
    expect(describePlugin(doc, catalog, { parts: state.parts })).toMatch(
      /"kind":"code".*"part":"meter".* — error: TypeError/,
    );
    expect(describePlugin(doc, catalog)).toMatch(
      /Screen project \(in the pod; kit_bash, kit_read_file, kit_write_file\): 1 files; code parts it offers: meter \(src\/parts\/meter\.ts\)/,
    );
  });
  it('without a pod (code tools off), the tools say why and how to fix it, and change nothing', async () => {
    const { pod, state } = fakePod({});
    state.off = {
      reason: 'Code tools are off.',
      fix: 'Enable code tools in the host.',
    };
    const { ws, landed } = workspace(pod);
    const r = await ws.call('kit_bash', { command: 'ls' });
    expect(r.success).toBe(false);
    expect(r.text).toMatch(/Code tools are off.*Enable code tools/i);
    expect(state.commands).toEqual([]);
    expect(landed).toEqual([]);
    const none = workspace(undefined);
    expect((await none.ws.call('kit_write_file', { path: 'a.ts', content: '' })).text).toMatch(
      /no pod/,
    );
    expect(describePlugin(starter('bass', catalog), catalog)).toMatch(/No screen project yet/);
  });
  it('a pod that fails to start is reported with its state', async () => {
    const { pod } = fakePod({});
    pod.ensure = async () => {
      throw new Error('npm install failed');
    };
    const { ws } = workspace(pod);
    const r = await ws.call('kit_bash', { command: 'ls' });
    expect(r.success).toBe(false);
    expect(r.text).toMatch(/The pod did not start: npm install failed/);
  });
});

describe('reading a project file counts as reading it', () => {
  function request(
    run?: Parameters<typeof fakePod>[1],
    keep?: ReturnType<typeof fakePod>['pod']['keepChanges'],
  ) {
    const session = testSession();
    session.loadStarter('bass');
    const { pod, state } = fakePod({}, run);
    if (keep) pod.keepChanges = keep;
    const t = new FakeLlmTransport();
    const llm = new LlmController(session, new AiRequests(session), t as unknown as LlmTransport, {
      stopGraceMs: 200,
      deps: {
        compile: async () => ({ ok: true, ms: 1 }) as Awaited<ReturnType<WorkspaceDeps['compile']>>,
        pod,
      },
    });
    session.llm = llm;
    return { session, state, t, o: llm.run('change the main file') };
  }

  it("after the person changes a file, the AI's write is refused until it reads that file; reading it covers neither other files nor the patch", async () => {
    const { session, state, t, o } = request();
    // After the request started, the person changes two files (in the work and the pod) and a knob.
    const person = { 'src/main.ts': 'person\n', 'src/b.ts': 'person b\n' };
    expect(session.commit([{ op: 'setProjectFiles', files: person }]).ok).toBe(true);
    expect(
      session.commit([{ op: 'setValue', node: 'filter1', port: 'resonance', value: 2 }]).ok,
    ).toBe(true);
    Object.assign(state.files, person);
    Object.assign(state.base, person);
    const work = () => textFiles(session.doc.value.files);
    const write = (id: string, path: string, content: string) =>
      t.call(o.id, id, 'kit_write_file', { path, content }, 4000);
    // Not read: the person's file stays, and the AI is told which tool reads it.
    expect(await write('w1', 'src/main.ts', 'ai\n')).toMatchObject({
      success: false,
      text: expect.stringMatching(/after you read the work[\s\S]*kit_read_file/),
    });
    expect(work()['src/main.ts']).toBe('person\n');
    // Read: the write lands.
    const read = await t.call(o.id, 'r1', 'kit_read_file', { path: 'src/main.ts' }, 4000);
    expect(read.text).toContain('person');
    expect((await write('w2', 'src/main.ts', 'ai\n')).success).toBe(true);
    expect(work()['src/main.ts']).toBe('ai\n');
    // The other file and the knob were not read.
    expect((await write('w3', 'src/b.ts', 'ai b\n')).success).toBe(false);
    expect(work()['src/b.ts']).toBe('person b\n');
    const knob = await t.call(o.id, 'k1', 'kit_apply_ops', {
      ops: [{ op: 'setValue', node: 'filter1', port: 'resonance', value: 3 }],
    });
    expect(knob.success).toBe(false);
    expect(session.doc.value.nodes.filter1!.values.resonance).toBe(2);
    t.done(o.id);
  });

  it('a file counts as read once every line of it was shown, in one read or in parts', async () => {
    const { session, state, t, o } = request();
    const long = 'x'.repeat(40000);
    const person = { 'src/main.ts': `${long}\n${long}\n` };
    expect(session.commit([{ op: 'setProjectFiles', files: person }]).ok).toBe(true);
    Object.assign(state.files, person);
    Object.assign(state.base, person);
    let n = 0;
    const read = (from?: number, to?: number) =>
      t.call(
        o.id,
        `r${++n}`,
        'kit_read_file',
        { path: 'src/main.ts', from_line: from, to_line: to },
        4000,
      );
    const write = async () =>
      (
        await t.call(
          o.id,
          `w${++n}`,
          'kit_write_file',
          { path: 'src/main.ts', content: 'ai\n' },
          4000,
        )
      ).success;
    // Too long to show at once: the second line is cut, so the file is not read yet.
    expect((await read()).text).toContain('too long to show at once');
    expect(await write()).toBe(false);
    // Only the first line again: still not all of it.
    await read(1, 1);
    expect(await write()).toBe(false);
    expect(textFiles(session.doc.value.files)['src/main.ts']).toBe(person['src/main.ts']);
    // The rest: now every line was shown.
    await read(2, 3);
    expect(await write()).toBe(true);
    expect(textFiles(session.doc.value.files)['src/main.ts']).toBe('ai\n');
    t.done(o.id);
  });

  it('a line too long to show by itself is named, and the file does not count as read', async () => {
    const { session, state, t, o } = request();
    const person = { 'src/data.ts': `${'x'.repeat(70000)}\nshort\n` };
    expect(session.commit([{ op: 'setProjectFiles', files: person }]).ok).toBe(true);
    Object.assign(state.files, person);
    Object.assign(state.base, person);
    const read = await t.call(o.id, 'r1', 'kit_read_file', { path: 'src/data.ts' }, 4000);
    expect(read.text).toContain(
      'line 1 alone is longer than 60000 characters, so only its start can be shown and this file cannot count as read',
    );
    await t.call(o.id, 'r2', 'kit_read_file', { path: 'src/data.ts', from_line: 2 }, 4000);
    const written = await t.call(
      o.id,
      'w1',
      'kit_write_file',
      { path: 'src/data.ts', content: 'ai\n' },
      4000,
    );
    expect(written.success).toBe(false);
    expect(textFiles(session.doc.value.files)['src/data.ts']).toBe(person['src/data.ts']);
    t.done(o.id);
  });

  it('reading the patch or the plugin does not count as reading a project file; the refusal names the file', async () => {
    const { session, state, t, o } = request();
    const person = { 'src/main.ts': 'person\n' };
    expect(session.commit([{ op: 'setProjectFiles', files: person }]).ok).toBe(true);
    Object.assign(state.files, person);
    Object.assign(state.base, person);
    expect((await t.call(o.id, 'g1', 'kit_get_patch', {}, 4000)).success).toBe(true);
    expect((await t.call(o.id, 'g2', 'kit_get_plugin', {}, 4000)).success).toBe(true);
    const written = await t.call(
      o.id,
      'w1',
      'kit_write_file',
      { path: 'src/main.ts', content: 'ai\n' },
      4000,
    );
    expect(written).toMatchObject({
      success: false,
      text: expect.stringContaining('file src/main.ts was changed by the person'),
    });
    expect(textFiles(session.doc.value.files)['src/main.ts']).toBe('person\n');
    expect(state.files['src/main.ts']).toBe('person\n');
    t.done(o.id);
  });

  it('each file a command changes is checked against when the AI last read that file', async () => {
    const { session, state, t, o } = request((_command, files) => {
      files['src/a.ts'] = 'ai a\n';
      files['src/b.ts'] = 'ai b\n';
      return { output: '', exitCode: 0 };
    });
    const work = () => textFiles(session.doc.value.files);
    // The person changes files in the work and the pod.
    const change = (files: Record<string, string>) => {
      expect(session.commit([{ op: 'setProjectFiles', files }]).ok).toBe(true);
      Object.assign(state.files, files);
      Object.assign(state.base, files);
    };
    let n = 0;
    const read = (path: string) => t.call(o.id, `r${++n}`, 'kit_read_file', { path }, 4000);
    const run = () => t.call(o.id, `b${++n}`, 'kit_bash', { command: 'edit a and b' }, 4000);
    // The person changes a.ts and the AI reads it; then the person changes b.ts.
    change({ 'src/a.ts': 'person a\n' });
    await read('src/a.ts');
    change({ 'src/b.ts': 'person b\n' });
    // b.ts is not read yet: the command is refused, naming b.ts only.
    const refused = await run();
    expect(refused.success).toBe(false);
    expect(refused.text).toContain('file src/b.ts was changed by the person');
    expect(refused.text).not.toContain('file src/a.ts');
    expect(work()).toMatchObject({ 'src/a.ts': 'person a\n', 'src/b.ts': 'person b\n' });
    // Once b.ts is read, the command lands: a.ts was read after the person last changed it.
    await read('src/b.ts');
    expect((await run()).success).toBe(true);
    expect(work()).toMatchObject({ 'src/a.ts': 'ai a\n', 'src/b.ts': 'ai b\n' });
    t.done(o.id);
  });

  it('seeing that a file the person deleted is gone counts as reading it', async () => {
    const { session, t, o } = request((_command, files) => {
      files['src/x.ts'] = 'ai\n';
      return { output: '', exitCode: 0 };
    });
    // After the request started, the person adds a file and deletes it again.
    expect(session.commit([{ op: 'setProjectFiles', files: { 'src/x.ts': 'person\n' } }]).ok).toBe(
      true,
    );
    expect(session.commit([{ op: 'setProjectFiles', files: { 'src/x.ts': null } }]).ok).toBe(true);
    const run = (id: string) => t.call(o.id, id, 'kit_bash', { command: 'make x' }, 4000);
    expect(await run('b1')).toMatchObject({
      success: false,
      text: expect.stringContaining('file src/x.ts was changed by the person'),
    });
    expect(textFiles(session.doc.value.files)['src/x.ts']).toBeUndefined();
    // kit_read_file shows that it is gone: the command may make it again.
    const read = await t.call(o.id, 'r1', 'kit_read_file', { path: 'src/x.ts' }, 4000);
    expect(read).toMatchObject({
      success: false,
      text: expect.stringContaining('no file src/x.ts'),
    });
    expect((await run('b2')).success).toBe(true);
    expect(textFiles(session.doc.value.files)['src/x.ts']).toBe('ai\n');
    t.done(o.id);
  });

  // A sound, and a file imported with a text file's name (kept as an asset all the same).
  it.each([
    { id: 'assets/loop.wav', mime: 'audio/wav' },
    { id: 'assets/data.json', mime: 'text/plain' },
  ])(
    'an asset counts as read when the AI reads the work, which lists the assets ($id)',
    async kind => {
      const asset = {
        ...kind,
        name: kind.id.split('/').at(-1)!,
        bytes: 44,
        hash: `sha256-${'e'.repeat(64)}`,
      };
      // The AI's command removes the asset.
      const { session, t, o } = request(undefined, async land => {
        const r = land([{ op: 'removeAsset', id: asset.id }]);
        return {
          changes: { [asset.id]: 'deleted' },
          skipped: [],
          ...(r.ok ? {} : { refused: r.message }),
        };
      });
      // After the request started, the person adds it.
      expect(session.commit([{ op: 'addAsset', asset }]).ok).toBe(true);
      const run = (id: string) => t.call(o.id, id, 'kit_bash', { command: 'rm it' }, 4000);
      const refused = await run('b1');
      expect(refused.success).toBe(false);
      expect(refused.text).toContain(`file ${asset.id} was changed by the person`);
      expect(refused.text).toContain('an asset counts as read once kit_get_plugin lists it');
      expect(assetsOf(session.doc.value.files)[asset.id]).toBeDefined();
      // kit_get_plugin lists the assets: after it, the command lands.
      expect((await t.call(o.id, 'g1', 'kit_get_plugin', {}, 4000)).success).toBe(true);
      expect((await run('b2')).success).toBe(true);
      expect(assetsOf(session.doc.value.files)[asset.id]).toBeUndefined();
      t.done(o.id);
    },
  );
});
