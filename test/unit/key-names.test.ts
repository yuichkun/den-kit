// den-kit's code writes no key names into what it shows or tells the AI: shortcuts are named
// with the host's names of the keys (src/host/keys.ts), so a person on Windows or Linux never
// reads a Mac's keys, nor a Mac user a PC's. Comments in src may use them; the code-part
// guide and kit (pod-template), which go into each work's workspace for the AI, name no keys.
import { describe, expect, it } from 'vite-plus/test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../..', import.meta.url));
const SIGNS = /[⌘⌥⇧⌃]/;
/** A shortcut written out: Shift+Space, Ctrl+Z, Alt+A. */
const WRITTEN = /\b(Shift|Ctrl|Alt|Cmd|Option)\+/;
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
      // The exemptions are written with forward slashes, as Windows' paths are not.
      const rel = relative(root, file).split(sep).join('/');
      if (!/\.(ts|vue)$/.test(file) || NAMES.includes(rel)) continue;
      for (const text of shown(file))
        if (SIGNS.test(text) || WRITTEN.test(text))
          found.push(`${rel}: ${text.trim().slice(0, 80)}`);
    }
    expect(found).toEqual([]);
  });

  it('the code-part guide and kit name no Mac key, comments included (the AI reads them)', () => {
    const found = files(join(root, 'pod-template'))
      .filter(file => /\.(ts|md|json)$/.test(file) && !file.includes('node_modules'))
      .filter(file => SIGNS.test(readFileSync(file, 'utf8')))
      .map(file => relative(root, file));
    expect(found).toEqual([]);
  });
});
