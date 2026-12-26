// Codebox source → an IIFE that can be inlined into the generated processor.
// The source is a normal core-API module; we only rewrite its imports into a
// destructure of the core namespace (`boxCore` in codegen.ts) and of the asset
// API, and its default export into a return, and keep line numbers stable so
// diagnostics map back onto the codebox. Assets are named by their path written
// out, so the processor knows which ones to hold before it runs.
import { assetApiNames, assetCalls } from '../work/codebox-assets.ts';
import type { Issue } from '../work/issues.ts';

export interface InlinedCodebox {
  lines: string[];
  issues: Issue[];
  /** The asset paths it reads through `@den-kit/assets`. */
  assets: { audio: string[]; bytes: string[] };
}

const SIDE_EFFECT_IMPORT = /^[ \t]*import\s+(['"])[^'"]+\1\s*;?/m;
const MODULES = '@unworklet/core and @den-kit/assets';
const ASSET_API = new Set(['audio', 'bytes']);

/** Read each import once and leave its line breaks in the source for diagnostics. */
function withoutImports(code: string, read: (clause: string, from: string, line: number) => void) {
  // Each keyword takes just one space on the clause side. Extra whitespace belongs to the clause.
  const start = /^[ \t]*import\s/gm;
  const end = /\sfrom\s+(['"])([^'"]+)\1\s*;?/g;
  const breaks = (text: string) => text.split('\n').length - 1;
  let body = '',
    copied = 0,
    line = 1;
  for (;;) {
    const head = start.exec(code);
    if (!head) break;
    end.lastIndex = start.lastIndex;
    const tail = end.exec(code);
    if (!tail) break; // No later import can have a closing clause either.
    const before = code.slice(copied, head.index);
    line += breaks(before);
    read(code.slice(start.lastIndex, tail.index).trimStart(), tail[2], line);
    const count = breaks(code.slice(head.index, end.lastIndex));
    body += before + '\n'.repeat(count);
    line += count;
    copied = start.lastIndex = end.lastIndex;
  }
  return body + code.slice(copied);
}

export function inlineCodebox(node: string, code: string): InlinedCodebox {
  const issues: Issue[] = [];
  const names: string[] = [];
  /** Local names of the asset API's functions. */
  const assetNames = assetApiNames(code);
  if (SIDE_EFFECT_IMPORT.test(code))
    issues.push({
      severity: 'error',
      code: 'codebox-import',
      node,
      message: `Codebox may only import from ${MODULES}.`,
    });
  let body = withoutImports(code, (clause, from, line) => {
    if (from !== '@unworklet/core' && from !== '@den-kit/assets') {
      issues.push({
        severity: 'error',
        code: 'codebox-import',
        node,
        line,
        message: `Codebox may only import from ${MODULES} (found "${from}").`,
      });
      return;
    }
    if (/^type\s/.test(clause)) return;
    const clauseText = clause.trimEnd();
    const namespace = /^\*\s+as\s+([A-Za-z_$][\w$]*)$/.exec(clauseText);
    if (namespace && from === '@unworklet/core') {
      names.push(`__ns:${namespace[1]}`);
      return;
    }
    const braces = /^\{([\s\S]*)\}$/.exec(clauseText);
    if (!braces) {
      issues.push({
        severity: 'error',
        code: 'codebox-import',
        node,
        line,
        message:
          from === '@den-kit/assets'
            ? "Use named imports: import { audio } from '@den-kit/assets'."
            : "Use named imports: import { f32, state } from '@unworklet/core'.",
      });
      return;
    }
    for (const part of braces[1]!
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)) {
      if (/^type\s/.test(part)) continue;
      const alias = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(part);
      if (!alias) {
        issues.push({
          severity: 'error',
          code: 'codebox-import',
          node,
          line,
          message: `Cannot read import "${part}".`,
        });
        continue;
      }
      if (from === '@den-kit/assets') {
        if (!ASSET_API.has(alias[1]!)) {
          if (/^[A-Z]/.test(alias[1]!)) continue; // a type, such as AssetAudio
          issues.push({
            severity: 'error',
            code: 'codebox-import',
            node,
            line,
            message: `@den-kit/assets has audio and bytes (found "${alias[1]}").`,
          });
          continue;
        }
        continue;
      }
      names.push(alias[2] ? `${alias[1]}: ${alias[2]}` : alias[1]!);
    }
  });
  const defaults = [...body.matchAll(/^([ \t]*)export\s+default\s+/gm)];
  if (defaults.length !== 1)
    issues.push({
      severity: 'error',
      code: 'codebox-export',
      node,
      message: 'Codebox must have exactly one `export default defineSubgraph(...)`.',
    });
  body = body
    .replace(/^([ \t]*)export\s+default\s+/m, '$1const __default = ')
    .replace(/^([ \t]*)export\s+(?=(const|let|function|class|interface|type)\b)/gm, '$1');
  if (/^[^\S\r\n\u2028\u2029]*export\b/m.test(body))
    issues.push({
      severity: 'error',
      code: 'codebox-export',
      node,
      message: 'Only one default export is allowed in a codebox.',
    });
  // Each use of the asset API names its asset by a path written out.
  const assets = { audio: new Set<string>(), bytes: new Set<string>() };
  for (const { api, path, line } of assetCalls(body, assetNames)) {
    if (path) assets[api].add(path);
    else
      issues.push({
        severity: 'error',
        code: 'codebox-asset',
        node,
        line,
        message: `${api}() takes the asset's path written out in quotes, such as ${api}('assets/${api === 'audio' ? 'kick.wav' : 'table.bin'}').`,
      });
  }
  const destructure = names.filter(n => !n.startsWith('__ns:'));
  const namespaces = names.filter(n => n.startsWith('__ns:')).map(n => n.slice(5));
  const head = [
    destructure.length ? `const { ${destructure.join(', ')} } = boxCore;` : '',
    ...namespaces.map(n => `const ${n} = boxCore;`),
    assetNames.size
      ? `const { ${[...assetNames].map(([local, api]) => (local === api ? api : `${api}: ${local}`)).join(', ')} } = assets;`
      : '',
  ]
    .filter(Boolean)
    .join(' ');
  const lines = body.trimEnd().split('\n');
  lines[0] = `${head} ${lines[0]}`.trim();
  lines.push('return __default;');
  return { lines, issues, assets: { audio: [...assets.audio], bytes: [...assets.bytes] } };
}
