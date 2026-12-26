// The source a code part takes to another work. Follow literal imports and
// kit.asset paths only, never the whole project or its settings. The receiving
// work supplies the kit, build tools and permissions.
import { parse } from '@babel/parser';
import type { Node } from '@babel/types';
import { cssUrls } from './css.ts';
import type { Issue } from './issues.ts';
import {
  isContent,
  isText,
  isTextPath,
  partNames,
  partPath,
  readFiles,
  type WorkFile,
} from './files.ts';
import { fail } from './op-error.ts';
import type { PartDef, PatchNode } from './schema.ts';
import type { UiElement } from './ui.ts';

type Files = Readonly<Record<string, WorkFile>>;
type Layers = readonly (UiElement | PatchNode)[];
export interface PartCode {
  files: Record<string, string>;
  dependencies: Record<string, string>;
}

export function faceLayers(bundle: { part: PartDef; parts: Record<string, PartDef> }) {
  return [bundle.part, ...Object.values(bundle.parts)].flatMap(def => def.face?.elements ?? []);
}

export function codePath(files: Readonly<Record<string, unknown>>, name: string) {
  const path = partPath(name);
  return Object.hasOwn(files, path) || !Object.hasOwn(files, path + 'x') ? path : path + 'x';
}

function references(path: string, text: string) {
  const imports = new Set<string>(),
    assets = new Set<string>();
  let dynamicAssets = false;
  if (path.endsWith('.css'))
    for (const url of cssUrls(text, true)) {
      if (!url || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(url)) continue;
      // A bare file name in CSS is relative to the stylesheet.
      imports.add(url.startsWith('.') ? url : './' + url);
    }
  if (!/\.[cm]?[jt]sx?$/.test(path)) return { imports, assets, dynamicAssets };
  const tree = parse(text, {
    sourceType: 'module',
    plugins: path.endsWith('x') ? ['typescript', 'jsx'] : ['typescript'],
    createImportExpressions: true,
  });
  const visit = (node: Node) => {
    if (
      node.type === 'ImportDeclaration' ||
      node.type === 'ExportAllDeclaration' ||
      node.type === 'ExportNamedDeclaration' ||
      node.type === 'ImportExpression'
    ) {
      if (node.source?.type === 'StringLiteral') imports.add(node.source.value);
    }
    if (
      node.type === 'CallExpression' &&
      node.callee.type === 'MemberExpression' &&
      node.callee.object.type === 'Identifier' &&
      node.callee.object.name === 'kit' &&
      node.callee.property.type === 'Identifier' &&
      node.callee.property.name === 'asset'
    ) {
      const arg = node.arguments[0];
      if (arg?.type !== 'StringLiteral') dynamicAssets = true;
      else if (arg.value.startsWith('assets/')) assets.add(arg.value);
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const item of value) if (item?.type) visit(item);
      } else if (value?.type) visit(value);
    }
  };
  visit(tree.program);
  return { imports, assets, dynamicAssets };
}

function localPath(from: string, specifier: string) {
  const parts = from.split('/').slice(0, -1);
  for (const piece of specifier.split(/[?#]/)[0]!.split('/')) {
    if (piece === '..') {
      if (!parts.pop()) return '';
    } else if (piece !== '.') parts.push(piece);
  }
  return parts.join('/');
}

const extensions = ['', '.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.json'];
function resolve(files: Readonly<Record<string, unknown>>, path: string) {
  for (const base of [path, path + '/index'])
    for (const ext of extensions) if (Object.hasOwn(files, base + ext)) return base + ext;
  return undefined;
}

function manifest(files: Files): Record<string, unknown> {
  const pkg = files['package.json'];
  if (isText(pkg)) {
    try {
      const json = JSON.parse(pkg.text);
      if (object(json)) return json;
    } catch {
      /* reported when a package is needed */
    }
  }
  return {};
}
const object = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === 'object' && !Array.isArray(x);

function version(pkg: Record<string, unknown>, name: string) {
  for (const field of [pkg.dependencies, pkg.devDependencies])
    if (object(field) && Object.hasOwn(field, name)) return field[name];
  return undefined;
}

/** Keep an incomplete face readable so the editor can still show and repair it.
 * Refuse to move it at the point of saving or placing it. */
export function collectCode(files: Files, layers: Layers, packages?: Record<string, unknown>) {
  const names = new Set(
    layers.flatMap(el => ('kind' in el && el.kind === 'code' ? [el.part] : [])),
  );
  const assets = new Set<string>();
  const code: PartCode = { files: {}, dependencies: {} };
  const pending = new Set<string>();
  let problem: string | undefined;
  let dynamicAssets = false;
  for (const name of names) {
    const path = codePath(files, name);
    if (isText(files[path])) pending.add(path);
    else problem ??= `Missing "${partPath(name)}". Restore the file and try again.`;
  }
  let pkg = packages;
  for (const path of pending) {
    const file = files[path];
    if (isContent(file) && path.startsWith('assets/')) {
      assets.add(path);
      continue;
    }
    if (!isText(file)) {
      problem ??= `Missing "${path}". Restore the file and try again.`;
      continue;
    }
    code.files[path] = file.text;
    if (path.startsWith('assets/') && !path.endsWith('.css')) continue;
    let refs;
    try {
      refs = references(path, file.text);
    } catch {
      problem ??= `Check the code in "${path}" before copying it.`;
      continue;
    }
    dynamicAssets ||= refs.dynamicAssets;
    for (const asset of refs.assets) pending.add(asset);
    for (const spec of refs.imports) {
      if (spec.startsWith('.')) {
        const base = localPath(path, spec);
        if (base === 'src/kit' || base.startsWith('src/kit/')) continue;
        const target = resolve(files, base);
        if (
          target &&
          (target.startsWith('src/') || target.startsWith('assets/')) &&
          !/^src\/(?:main|kit)\./.test(target) &&
          !target.includes('/.') &&
          !target.includes('/node_modules/')
        )
          pending.add(target);
        else problem ??= `Cannot bring "${spec}" from "${path}". Check the import and try again.`;
      } else {
        const name = spec
          .split('/')
          .slice(0, spec.startsWith('@') ? 2 : 1)
          .join('/');
        const v = version((pkg ??= manifest(files)), name);
        if (
          /^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(name) &&
          name !== '__proto__' &&
          typeof v === 'string' &&
          /^[~^]?\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(v)
        )
          code.dependencies[name] = v;
        else problem ??= `Give "${name}" a version in package.json before copying "${path}".`;
      }
    }
  }
  return { code: names.size ? code : undefined, assets, dynamicAssets, problem };
}

/** A My parts file can supply only the files and package versions those faces use. */
export function checkCode(raw: unknown, layers: Layers, assets: Files): PartCode | string {
  if (!object(raw) || !object(raw.files) || !object(raw.dependencies)) return 'invalid code files';
  if (!Object.keys(raw.files).every(path => isTextPath(path) && /^(src|assets)\//.test(path)))
    return 'code files must be text';
  const report: Issue[] = [];
  const files = readFiles(
    Object.fromEntries(Object.entries(raw.files).map(([path, text]) => [path, { text }])),
    report,
  );
  if (report.length) return report[0]!.message;
  const { code, problem } = collectCode({ ...files, ...assets }, layers, {
    dependencies: raw.dependencies,
  });
  if (problem) return problem;
  if (
    !code ||
    Object.keys(code.files).length !== Object.keys(raw.files).length ||
    Object.keys(code.dependencies).length !== Object.keys(raw.dependencies).length
  )
    return 'unexpected files or packages for this code part';
  return code;
}

/** Reuse each source where possible. The same name selects .ts before .tsx in the kit. */
export function placeCode(files: Files, layers: Layers, code?: PartCode) {
  const names = new Map<string, string>();
  const add: Record<string, string> = {};
  const sources = code?.files ?? {};
  if (!code && !layers.some(el => 'kind' in el && el.kind === 'code')) return { names, add };
  const taken = new Set(partNames(files));
  const reserved = new Set(Object.keys(sources).map(p => p.replace(/\.tsx?$/, '')));
  const entries = new Set<string>();
  for (const el of layers) {
    if (!('kind' in el) || el.kind !== 'code' || names.has(el.part)) continue;
    const path = codePath(sources, el.part);
    const text = sources[path];
    if (text === undefined)
      fail('bad-file', `Missing "${path}". Restore the file and save the part again.`);
    entries.add(path);
    const suffix = path.endsWith('x') ? 'x' : '';
    let name = el.part;
    for (let i = 1; ; i++) {
      const tail = i === 1 ? '' : '-' + i;
      name = el.part.slice(0, 40 - tail.length) + tail;
      if (name !== el.part && reserved.has('src/parts/' + name)) continue;
      const target = partPath(name) + suffix;
      if (!taken.has(name)) {
        add[target] = text;
        break;
      }
      const source = files[target];
      if (target === codePath(files, name) && isText(source) && source.text === text) break;
    }
    taken.add(name);
    names.set(el.part, name);
  }
  for (const [path, text] of Object.entries(sources)) {
    if (entries.has(path)) continue;
    const here = files[path];
    if (!here && !Object.hasOwn(add, path)) add[path] = text;
    else if (!isText(here) || here.text !== text)
      fail(
        'bad-file',
        `This work already has a different file at "${path}". Rename it before placing the code part.`,
      );
  }
  // An import without an extension can select a sibling or an index file.
  // Keep both the incoming and the existing modules' resolution intact.
  const combined = { ...files, ...add };
  for (const path of Object.keys(add)) {
    if (!path.startsWith('src/')) continue;
    const stem = path.replace(/\.(?:[cm]?[jt]sx?|json)$/, '');
    for (const base of new Set([stem, stem.replace(/\/index$/, '')])) {
      const before = resolve(files, base);
      if (before && resolve(combined, base) !== before)
        fail('bad-file', `"${path}" would hide "${before}". Rename one of them first.`);
    }
  }
  for (const [path, text] of Object.entries(sources)) {
    if (!path.startsWith('src/')) continue;
    for (const spec of references(path, text).imports) {
      if (!spec.startsWith('.')) continue;
      const base = localPath(path, spec);
      const expected = resolve(sources, base);
      if (
        expected &&
        (resolve(combined, base) !== expected ||
          (entries.has(expected) &&
            !Object.hasOwn(add, expected) &&
            (!isText(files[expected]) || files[expected].text !== sources[expected])))
      )
        fail(
          'bad-file',
          `"${spec}" in "${path}" would import a different file. Rename it and try again.`,
        );
    }
  }
  if (code && Object.keys(code.dependencies).length) {
    const pkg = manifest(files);
    for (const [name, v] of Object.entries(code.dependencies)) {
      const installed = version(pkg, name);
      if (installed === v) continue;
      if (
        installed !== undefined ||
        !Object.keys(pkg).length ||
        (pkg.dependencies && !object(pkg.dependencies))
      )
        fail('bad-file', `Check package.json. This code part needs ${name} ${v}.`);
      pkg.dependencies = { ...(object(pkg.dependencies) ? pkg.dependencies : {}), [name]: v };
      add['package.json'] = JSON.stringify(pkg, null, 2) + '\n';
    }
  }
  return { names, add };
}
