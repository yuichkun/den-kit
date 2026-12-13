import ts from 'typescript';
import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { applyIntents } from '../../../src/work/ops.ts';
import { checkPath as checkProjectPath, partNames } from '../../../src/work/files.ts';
import { parameters } from '../../../src/work/parameters.ts';
import { starter } from '../../../src/work/starters.ts';
import {
  controlsSource,
  starterPart,
  templateFiles,
  withTemplate,
} from '../../../src/workspace/template.ts';
import { kitFiles } from '../../../src/screen/kit-files.ts';
import { createKnob } from '../../../src/behaviors/index.ts';
import { checkPath } from '../../../src/work/files.ts';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

const syntaxErrors = (text: string) =>
  ts.transpileModule(text, {
    reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).diagnostics ?? [];

describe('pod template', () => {
  it('is a whole web project, without the files den-kit makes, and every path may be kept', () => {
    const files = templateFiles();
    for (const path of [
      'package.json',
      'package-lock.json',
      'AGENTS.md',
      '.gitignore',
      'index.html',
      'vite.config.ts',
      'tsconfig.json',
      'eslint.config.js',
      'src/main.ts',
      'src/kit/index.ts',
      'src/kit/runtime.ts',
    ])
      expect(files[path], path).toBeTypeOf('string');
    expect(files['src/kit/controls.ts']).toBeUndefined();
    for (const path of Object.keys(files)) expect(checkProjectPath(path), path).toBeNull();
    const pkg = JSON.parse(files['package.json']!);
    expect(pkg.scripts).toMatchObject({ check: 'tsc --noEmit', build: 'vite build' });
    expect(pkg.scripts).not.toHaveProperty('dev');
    // ESLint is handed the files: in BrowserPod (its Node 22.15) ESLint's own folder search finds nothing.
    expect(pkg.scripts.lint).toMatch(/^eslint \$\(find \. .*-prune -o -type f .*-print\)$/);
    // Native binaries do not run in the pod: the WebAssembly builds stand in.
    expect(pkg.overrides).toMatchObject({
      esbuild: expect.stringContaining('esbuild-wasm'),
      rollup: expect.stringContaining('@rollup/wasm-node'),
    });
    // The lockfile matches package.json (installs are the same everywhere) and has no native builds in it.
    const lock = JSON.parse(files['package-lock.json']!);
    expect(lock.packages[''].devDependencies).toEqual(pkg.devDependencies);
    expect(lock.packages['node_modules/esbuild'].name).toBe('esbuild-wasm');
    expect(lock.packages['node_modules/rollup'].name).toBe('@rollup/wasm-node');
    expect(Object.keys(lock.packages).filter(k => /@esbuild\/|@rollup\/rollup-/.test(k))).toEqual(
      [],
    );
  });
  it("the kit gives code parts den-kit's behaviors, as written in src/behaviors, and they are not kept in the work", () => {
    const kit = kitFiles();
    const sources = readdirSync('src/behaviors').filter(f => f.endsWith('.ts'));
    expect(Object.keys(kit).sort()).toEqual(sources.map(f => `src/kit/behaviors/${f}`).sort());
    for (const f of sources) {
      const text = kit[`src/kit/behaviors/${f}`]!;
      // The same code, its imports without the extension (the project's TypeScript setup).
      expect(text).toBe(
        readFileSync(`src/behaviors/${f}`, 'utf8').replace(/(from '\.\/[\w-]+)\.ts'/g, "$1'"),
      );
      expect(text).not.toMatch(/from '\.\/[\w-]+\.ts'/);
      expect(syntaxErrors(text)).toEqual([]);
      expect(checkPath(`src/kit/behaviors/${f}`)).toMatch(/made by den-kit/);
    }
    expect(templateFiles()['src/kit/index.ts']).toContain(
      "export * as behaviors from './behaviors/index';",
    );
    expect(templateFiles()['src/kit/behaviors/index.ts']).toBeUndefined();
  });
  it('ships the live asset API in new works and preserves a saved kit and custom guide', () => {
    const fresh = withTemplate({}, {});
    expect(fresh['src/kit/index.ts']).toContain('readonly assets:');
    expect(fresh['src/kit/runtime.ts']).toContain('assetList: true');
    expect(fresh['AGENTS.md']).toContain("kit.assets.list({ type: 'audio' })");
    const existing = {
      'src/kit/index.ts': {
        text: 'export interface Kit { asset(path: string): Promise<string | null> }',
      },
      'src/kit/runtime.ts': { text: 'export function boot() {}' },
      'AGENTS.md': { text: 'My own guide.' },
    };
    const edits = { 'src/parts/meter.ts': starterPart('meter') };
    expect(withTemplate(existing, edits)).toEqual(edits);
  });
  it('the starter part is valid TypeScript', () => {
    expect(syntaxErrors(starterPart('meter'))).toEqual([]);
  });
  it('accepts a .tsx code part name and reports TS17004 for JSX, as the guide says', () => {
    const files = templateFiles();
    const path = 'src/parts/meter.tsx';
    const part = starterPart('meter');
    expect(partNames({ [path]: { text: part } })).toEqual(['meter']);
    expect(files['AGENTS.md'].replace(/\s+/g, ' ')).toContain(
      'Both `.ts` and `.tsx` file extensions are accepted. The project is not configured for JSX.',
    );

    using project = mkdtempDisposableSync('node_modules/.den-kit-screen-');
    for (const [name, text] of Object.entries({
      ...files,
      ...kitFiles(),
      'src/kit/controls.ts': controlsSource({}),
      [path]: part,
    })) {
      const file = join(project.path, name);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
    const check = () =>
      spawnSync('npm run check', { cwd: project.path, shell: true, encoding: 'utf8' });
    const plain = check();
    expect(plain.status, plain.stdout + plain.stderr).toBe(0);

    writeFileSync(join(project.path, path), `${part}\nexport const label = <b>Level</b>;\n`);
    const jsx = check();
    expect(jsx.status).not.toBe(0);
    expect(jsx.stdout).toMatch(/meter\.tsx\(\d+,\d+\): error TS17004\b/);
  });
  it("controls.ts lists the patch's controls with their ranges, as valid TypeScript", () => {
    const doc = applyIntents(
      starter('bass', catalog),
      [
        {
          op: 'addNode',
          node: {
            id: 'kcut',
            type: 'ui.knob',
            label: 'Cutoff',
            config: { min: 20, max: 20000, scale: 'log', unit: 'Hz' },
          },
        },
        { op: 'addNode', node: { id: 'son', type: 'ui.toggle', label: 'On' } },
      ],
      catalog,
    ).doc;
    const controls = parameters(doc, catalog);
    const text = controlsSource(controls);
    expect(syntaxErrors(text)).toEqual([]);
    const ids = Object.keys(controls);
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(text).toContain(`${JSON.stringify(id)}: { kind:`);
    expect(text).toContain(
      '"kcut": { kind: "knob", label: "Cutoff", min: 20, max: 20000, scale: "log", default: 20, unit: "Hz" },',
    );
    expect(text).toContain('"son": { kind: "switch", label: "On" },');
    expect(controlsSource({})).toContain('export const CONTROLS = {\n} as const;');
  });
  it("a knob made from controls.ts returns to the control's default on a double-click", () => {
    const text = controlsSource({
      kcut: {
        id: 'kcut',
        kind: 'knob',
        label: 'Cutoff',
        min: 20,
        max: 20000,
        scale: 'linear',
        unit: 'Hz',
        default: { value: 1000 },
        value: { value: 5000 },
      },
      kmix: {
        id: 'kmix',
        kind: 'slider',
        label: 'Mix',
        min: 0,
        max: 1,
        scale: 'linear',
        default: { value: 0.5 },
        value: { value: 0.5 },
      },
    });
    expect(syntaxErrors(text)).toEqual([]);
    const literal = text.slice(
      text.indexOf('export const CONTROLS = ') + 'export const CONTROLS = '.length,
      text.indexOf(' as const;'),
    );
    const CONTROLS = new Function(`return ${literal}`)();
    expect(CONTROLS.kcut.default).toBe(1000);
    expect(CONTROLS.kmix.default).toBe(0.5);
    const knob = createKnob(CONTROLS.kcut, 5000);
    knob.doubleClick();
    expect(knob.value).toBe(1000);
  });
});
