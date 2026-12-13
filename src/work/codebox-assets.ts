// The assets a codebox's code reads through `@den-kit/assets`, named by their
// paths written out (audio('assets/kick.wav')): found, so that an asset that is
// read cannot be removed, a read of a path the work lacks is reported, and moved
// with the asset when it is renamed.
import { tokenizer, tokTypes } from 'acorn';

/** Named imports from the asset API (type-only imports name nothing that runs). */
const ASSETS_IMPORT = /^[ \t]*import\s+(?!type\s)\{([^}]*)\}\s*from\s+(['"])@den-kit\/assets\2/gm;
const API = new Set(['audio', 'bytes']);

/** The local names the code gives the asset API's functions (import { bytes as raw } …). */
export function assetApiNames(code: string): Map<string, 'audio' | 'bytes'> {
  const names = new Map<string, 'audio' | 'bytes'>();
  for (const m of code.matchAll(ASSETS_IMPORT))
    for (const part of m[1]!.split(',').map(s => s.trim())) {
      const alias = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(part);
      if (alias && API.has(alias[1]!))
        names.set(alias[2] ?? alias[1]!, alias[1] as 'audio' | 'bytes');
    }
  return names;
}

/** Direct calls only. Token boundaries distinguish code from examples in comments, strings and templates. */
export function* assetCalls(code: string, names = assetApiNames(code)) {
  if (!names.size) return;
  const tokens = tokenizer(code, { ecmaVersion: 'latest', sourceType: 'module', locations: true });
  let member = false;
  for (;;) {
    let token;
    try {
      token = tokens.getToken();
    } catch {
      // While editing, the source can end inside a token. Keep complete reads before it.
      return;
    }
    if (token.type === tokTypes.eof) return;
    const direct = !member && token.type === tokTypes.name;
    member = token.type === tokTypes.dot || token.type === tokTypes.questionDot;
    if (!direct) continue;
    const api = names.get(code.slice(token.start, token.end));
    if (!api) continue;
    const head = /^\s*\(\s*/.exec(code.slice(token.end));
    if (!head) continue;
    const quote = token.end + head[0].length;
    const literal = /^(['"])([^'"\n]+)\1\s*\)/.exec(code.slice(quote));
    yield { api, line: token.loc!.start.line, path: literal?.[2], offset: quote + 1 };
  }
}

/** The paths of the assets the code reads, each with the line of its first read. */
export function assetReadLines(code: string): Map<string, number> {
  const lines = new Map<string, number>();
  for (const { path, line } of assetCalls(code))
    if (path && !lines.has(path)) lines.set(path, line);
  return lines;
}

/** The paths of the assets the code reads. */
export function assetReads(code: string): Set<string> {
  return new Set(assetReadLines(code).keys());
}

/** The code with each read of the asset at `from` reading the one at `to`. */
export function moveAssetReads(code: string, from: string, to: string): string {
  let out = '',
    copied = 0;
  for (const { path, offset } of assetCalls(code)) {
    if (path !== from) continue;
    out += code.slice(copied, offset) + to;
    copied = offset + path.length;
  }
  return out + code.slice(copied);
}
