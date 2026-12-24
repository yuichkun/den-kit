// Model replies for editor requests. The agent calls the real tools and sees
// their output before the next reply. Refuse to repair a failure we did not see.
import type { JsonObject } from '@earendil-works/pi-ai';

interface Step {
  name: string;
  args: JsonObject;
  expect?: RegExp;
  error?: boolean;
}
const readPatch = { name: 'kit_get_patch', args: {} };
const look = { name: 'kit_look', args: {} };
const listen = { name: 'kit_listen', args: { phrase: 'bass', seconds: 1.5 } };
const drums = {
  name: 'kit_listen',
  args: { phrase: 'drums', seconds: 2 },
  expect: /"silent":false/,
};
const guide = { name: 'kit_read_file', args: { path: 'AGENTS.md' }, expect: /## Code parts/ };
const finish = (summary: string) => ({ name: 'kit_finish', args: { summary } });
const edit = (...ops: JsonObject[]) => ({ name: 'kit_apply_ops', args: { ops } });
const write = (path: string, content: string) => ({
  name: 'kit_write_file',
  args: { path, content },
});
const bash = (command: string) => ({
  name: 'kit_bash',
  args: { command, timeout_s: 300 },
  expect: /\[exit 0 /,
});
const wire = (from: string, output: string, to: string, input: string) => ({
  op: 'connect',
  from: { node: from, port: output },
  to: { node: to, port: input },
  replace: true,
});
const place = (part: string, x: number, y: number, w: number, h: number, props: JsonObject = {}) =>
  edit({
    op: 'addElement',
    element: { id: part + '1', kind: 'code', part, rect: { x, y, w, h }, props },
  });
const crusher = (code: string) => ({
  name: 'kit_write_codebox',
  args: {
    node: 'crush1',
    inputs: [
      { id: 'in', type: 'signal' },
      { id: 'bits', type: 'signal' },
    ],
    outputs: [{ id: 'out', type: 'signal' }],
    code,
  },
});
const BOX_BROKEN =
  "import { defineSubgraph, type Node } from '@unworklet/core';\nexport default defineSubgraph(() => ({ tick(i: { in: Node<'f32'>; bits: Node<'f32'> }) { return { out: i.in.mul( } } }));";
const BOX_FIXED =
  "import { defineSubgraph, type Node } from '@unworklet/core';\n// a crude bitcrusher: quantise to 2^bits steps\nexport default defineSubgraph(() => ({ tick(i: { in: Node<'f32'>; bits: Node<'f32'> }) { const steps = i.bits.clamp(1, 16).mul(0.6931472).exp(); return { out: i.in.mul(steps).add(0.5).floor().div(steps) }; } }));";

// A code part written the way a model would in the pod: TypeScript that reads a knob and moves it.
const METER_PART = `import { part } from '../kit';

// A bar that shows the cutoff knob; a click sets it (one undo step).
export default part({
  props: { color: { type: 'color', default: 'accent', label: 'Colour' } },
  mount(root, kit) {
    const bar = root.appendChild(document.createElement('div'));
    bar.id = 'meter-bar';
    Object.assign(bar.style, { position: 'absolute', left: '0', bottom: '0', width: '100%', background: \`var(--dk-\${kit.props.color})\` });
    root.addEventListener('pointerdown', e => { kit.begin(); kit.setNorm('knob1', 1 - e.offsetY / kit.size.height); kit.end(); });
    return kit.frame(() => { bar.style.height = \`\${Math.round(kit.norm('knob1') * 100)}%\`; });
  },
});
`;

// Render a Three.js mesh without depending on GPU acceleration in CI.
const echoScreen = `import { part } from '../kit';
import { Scene, PerspectiveCamera, BoxGeometry, Mesh, MeshBasicMaterial } from 'three';
import { SVGRenderer } from 'three/addons/renderers/SVGRenderer.js';

export default part({
  mount(root, kit) {
    const scene = new Scene();
    const camera = new PerspectiveCamera(45, 2, 0.1, 100);
    camera.position.z = 4;
    const mesh = new Mesh(new BoxGeometry(), new MeshBasicMaterial({ color: 0x48e8bf, wireframe: true }));
    scene.add(mesh);
    const renderer = new SVGRenderer();
    renderer.setSize(240, 120);
    root.appendChild(renderer.domElement);
    const draw = () => {
      mesh.rotation.set(0.35, kit.norm('mix1') * Math.PI, 0.1);
      renderer.render(scene, camera);
    };
    root.onpointerdown = () => { kit.begin(); kit.setNorm('mix1', 0.75); kit.end(); };
    draw();
    return kit.on('mix1', draw);
  }
});
`;

export const repairPrompt = 'Repair the broken Three.js screen without changing the sound.';
export const delayPrompt = 'create a delay plugin';
export const screenPrompt = '音はそのままで Three.js でかっこいい UI を作って';
export const codeRequests = new Map<string, Step[]>([
  [
    'tell the den-kit team that the delay clicks when I turn Time',
    [
      { name: 'kit_feedback_draft', args: {}, expect: /^The draft is empty\.$/ },
      {
        name: 'kit_feedback_draft',
        args: { text: 'The delay clicks when I turn Time.' },
        expect: /The person reads it there/,
      },
      finish('Wrote the feedback draft. Read it in the feedback form and send it.'),
    ],
  ],
  [
    'write a bitcrusher',
    [
      readPatch,
      edit(
        { op: 'addNode', node: { id: 'crush1', type: 'kit.codebox', label: 'Crusher' } },
        wire('gain1', 'out', 'crush1', 'in'),
        wire('crush1', 'out', 'out1', 'left'),
      ),
      { ...crusher(BOX_BROKEN), error: true, expect: /would not compile/ },
      { ...crusher(BOX_FIXED), expect: /Compiled OK/ },
      edit({ op: 'setValue', node: 'crush1', port: 'bits', value: 4 }),
      listen,
      finish('Added a 4-bit crusher codebox after the gain.'),
    ],
  ],
  [
    'add reverb',
    [
      readPatch,
      { name: 'kit_describe_block', args: { type: 'den.algorithmicReverb' }, expect: /Reverb/ },
      edit(
        { op: 'addNode', node: { type: 'den.algorithmicReverb', id: 'verb1' } },
        wire('gain1', 'out', 'verb1', 'left'),
        wire('gain1', 'out', 'verb1', 'right'),
        wire('verb1', 'left', 'out1', 'left'),
        wire('verb1', 'right', 'out1', 'right'),
      ),
      listen,
      finish('Added stereo reverb.'),
    ],
  ],
  [
    'make a code part',
    [
      { name: 'kit_get_plugin', args: {}, expect: /No screen project yet/ },
      guide,
      edit({ op: 'addControl', for: { node: 'cut1', port: 'hz' }, label: 'Cutoff' }),
      bash(
        `mkdir -p src/parts && cat > src/parts/meter.ts <<'EOF'\n${METER_PART}EOF\ngit status --short`,
      ),
      bash('npm run check && npm run lint'),
      place('meter', 400, 40, 60, 160, { color: 'accent' }),
      look,
      listen,
      finish('Created a meter code part and placed it on the plugin'),
    ],
  ],
  [
    'fix the broken part',
    [
      write(
        'src/parts/oops.ts',
        "import { part } from '../kit';\nexport default part({ mount() { throw new Error('oops: the canvas is missing'); } });\n",
      ),
      place('oops', 20, 20, 120, 80),
      { ...look, expect: /oops: the canvas is missing/ },
      write(
        'src/parts/oops.ts',
        "import { part } from '../kit';\nexport default part({ mount(root) { root.textContent = 'fixed'; } });\n",
      ),
      look,
      finish('Fixed the broken part'),
    ],
  ],
  [
    delayPrompt,
    [
      readPatch,
      edit(
        { op: 'setName', name: 'Afterimage' },
        {
          op: 'addNode',
          node: {
            type: 'den.delayFx',
            id: 'delay1',
            values: {
              timeLeftSeconds: 0.28,
              timeRightSeconds: 0.42,
              feedback: 0.4,
              mix: 0.32,
            },
          },
        },
        wire('in1', 'left', 'delay1', 'left'),
        wire('in1', 'right', 'delay1', 'right'),
        wire('delay1', 'left', 'out1', 'left'),
        wire('delay1', 'right', 'out1', 'right'),
        {
          op: 'addControl',
          id: 'mix1',
          for: { node: 'delay1', port: 'mix' },
          label: 'Mix',
          panel: { x: 20, y: 20, w: 90, h: 100 },
        },
      ),
      look,
      drums,
      finish('Created Afterimage.'),
    ],
  ],
  [
    repairPrompt,
    [
      readPatch,
      { ...look, expect: /echo1 fails: mount: Error: Missing echo mesh/ },
      { name: 'kit_read_file', args: { path: 'src/parts/echo.ts' }, expect: /Missing echo mesh/ },
      write('src/parts/echo.ts', echoScreen),
      bash('npm run check && npm run lint'),
      look,
      drums,
      finish('Repaired the Three.js view.'),
    ],
  ],
  [
    screenPrompt,
    [
      readPatch,
      { name: 'kit_ui_reference', args: { topic: 'code' }, expect: /three/ },
      guide,
      bash(
        `node -e 'const p = require("./package.json"); p.dependencies = { ...p.dependencies, three: "0.180.0", "@types/three": "0.180.0" }; require("fs").writeFileSync("package.json", JSON.stringify(p, null, 2))'`,
      ),
      write('src/parts/echo.ts', echoScreen),
      bash('npm run check && npm run lint && npm run build'),
      place('echo', 130, 20, 240, 120),
      look,
      drums,
      finish('Added an interactive Three.js view.'),
    ],
  ],
]);
