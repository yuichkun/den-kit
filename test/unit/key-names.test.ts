// den-kit's code writes no Mac key sign (⌘ ⌥ ⇧ ⌃) into what it shows or tells the AI:
// shortcuts are named with the host's names of the keys (src/host/keys.ts), so a person on
// Windows or Linux never reads a Mac's keys. Comments may use them.
import { describe, expect, it } from 'vite-plus/test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../..', import.meta.url));
const SIGNS = /[⌘⌥⇧⌃]/;
/** Where the signs are the names themselves. */
const NAMES = ['src/host/keys.ts'];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

/** The strings and template texts of a script. */
function literals(code: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) found.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile('code.ts', code, ts.ScriptTarget.Latest, true));
  return found;
}

/** What a file can show: a script's literals, and a .vue file's template without its comments. */
function shown(path: string): string[] {
  const text = readFileSync(path, 'utf8');
  if (!path.endsWith('.vue')) return literals(text);
  const scripts = [...text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]!);
  const template = text
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  return [...scripts.flatMap(literals), template];
}

describe('key names', () => {
  it("no code in src shows a Mac's key signs", () => {
    const found: string[] = [];
    for (const file of files(join(root, 'src'))) {
      const rel = relative(root, file);
      if (!/\.(ts|vue)$/.test(file) || NAMES.includes(rel)) continue;
      for (const text of shown(file))
        if (SIGNS.test(text)) found.push(`${rel}: ${text.trim().slice(0, 80)}`);
    }
    expect(found).toEqual([]);
  });
});
