// `vp run web:ai-codes -- <count>`: makes access codes for the web host's AI
// (web/ai-server.ts) and prints each once, as the link its holder opens. The
// access file (KIT_WEB_AI_ACCESS, default .web-ai/access.json) gets only their
// hashes, each under a number that also labels its link: deleting that line takes
// the access away. A new file starts closed, with limits to set before it opens.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeHash, parseAccess } from './ai-gate.ts';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** A code of 80 random bits, in groups that are easy to read aloud. */
export function newCode(): string {
  const text = [...randomBytes(16)].map(b => ALPHABET[b & 31]).join('');
  return text.match(/.{4}/g)!.join('-');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const path = resolve(process.env.KIT_WEB_AI_ACCESS ?? join(root, '.web-ai', 'access.json'));
  const origin = new URL(process.env.KIT_WEB_ORIGIN ?? 'http://127.0.0.1:5190').origin;
  const count = Number(process.argv[2] ?? 1);
  if (!Number.isInteger(count) || count < 1 || count > 1000) {
    console.error('Usage: vp run web:ai-codes -- <count>');
    process.exit(1);
  }
  const file = existsSync(path)
    ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>)
    : {
        open: false,
        closes: null,
        limits: { requests: 60, tokens: 6_000_000, totalTokens: 200_000_000, turns: 16 },
        codes: {},
      };
  const codes = (file.codes ??= {}) as Record<string, string>;
  let number = Object.keys(codes).length;
  for (let i = 0; i < count; i++) {
    const code = newCode();
    const label = String(++number).padStart(3, '0');
    codes[codeHash(code)] = label;
    console.log(`${label}  ${origin}/#code=${code}`);
  }
  parseAccess(JSON.stringify(file));
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
  console.error(
    `\n${count} code(s) added to ${path}. The AI is ${file.open === true ? 'open' : 'closed: set "open" to true to open it'}.`,
  );
}
