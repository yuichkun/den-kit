// The list of usage records (src/editor/usage/catalog.ts): every name, key and word is in the
// form a record may carry, a value that is not what its record may hold lets go of the record,
// and docs/usage-data.md lists the same records with the same values.
import { describe, expect, it } from 'vite-plus/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runFacts } from '../../../../consent/header.ts';
import {
  OP_COUNTS,
  OTHER,
  RECORDS,
  codeWord,
  fit,
  inputWord,
  moduleWord,
  toolWord,
  twoDigits,
  type ValueKind,
} from '../../../../src/editor/usage/catalog.ts';
import { USAGE_FORMAT } from '../../../../src/host/usage.ts';

const records: Record<string, Record<string, ValueKind>> = RECORDS;

describe('the list of usage records', () => {
  it('has only names, keys and words a record may carry', () => {
    for (const [name, kinds] of Object.entries(records)) {
      expect(name).toMatch(USAGE_FORMAT.name);
      expect(Object.keys(kinds).length).toBeLessThanOrEqual(USAGE_FORMAT.values);
      for (const [key, kind] of Object.entries(kinds)) {
        expect(key).toMatch(USAGE_FORMAT.key);
        if (typeof kind !== 'string')
          for (const word of kind) expect(word, `${name}.${key}`).toMatch(USAGE_FORMAT.word);
      }
    }
  });

  it('counts every kind of operation in an edit', () => {
    expect(new Set(Object.values(OP_COUNTS)).size).toBe(Object.keys(OP_COUNTS).length);
    expect(Object.keys(RECORDS.edit).sort()).toEqual(['by', ...Object.values(OP_COUNTS)].sort());
  });
});

describe('fit', () => {
  it('keeps flags, whole numbers and listed words, and leaves out what is undefined', () => {
    expect(
      fit('app.start', { first: true, startup_ms: 812.6, restore: 'ok', from: undefined }),
    ).toEqual({ first: true, startup_ms: 813, restore: 'ok' });
    expect(fit('app.stop', {})).toEqual({});
  });

  it('rounds sizes to their two leading digits', () => {
    expect(fit('work.export', { bytes: 123_456 })).toEqual({ bytes: 120_000 });
    expect(fit('ai.request', { tokens_in: 98_765, tokens_out: 42 })).toEqual({
      tokens_in: 99_000,
      tokens_out: 42,
    });
    expect([0, 7, 99, 100, 149, 151, 1049, 1051].map(twoDigits)).toEqual([
      0, 7, 99, 100, 150, 150, 1000, 1100,
    ]);
  });

  it('lets go of a record with a name, a key or a value that is not listed', () => {
    expect(fit('work.rename', {})).toBeNull();
    expect(fit('toString', {})).toBeNull();
    expect(fit('app.stop', { name: 3 })).toBeNull();
    expect(fit('app.start', { restore: 'maybe' })).toBeNull();
    expect(fit('app.start', { first: 'yes' })).toBeNull();
    expect(fit('app.start', { startup_ms: -1 })).toBeNull();
    expect(fit('app.start', { startup_ms: Number.NaN })).toBeNull();
    expect(fit('app.start', { startup_ms: '12' })).toBeNull();
    expect(fit('work.module', { type: 'My Module', n: 1 })).toBeNull();
  });

  it('takes no text: a code is one lowercase word, and a model an ID', () => {
    expect(fit('sound.compile', { issue: 'unknown-node' })).toEqual({ issue: 'unknown-node' });
    expect(fit('sound.compile', { issue: 'The node "lead" is unknown.' })).toBeNull();
    expect(fit('ai.request', { model: 'gpt-5.5:latest' })).toEqual({ model: 'gpt-5.5:latest' });
    expect(fit('ai.request', { model: 'my model' })).toBeNull();
    expect(fit('ai.request', { model: 'a'.repeat(49) })).toBeNull();
    expect(codeWord('rate-limit')).toBe('rate-limit');
    expect(codeWord('Rate limit')).toBeUndefined();
    expect(codeWord(undefined)).toBeUndefined();
  });

  it('names only what den-kit made: a module type, an input and a tool of its own lists', () => {
    expect(moduleWord('kit.mtof')).toBe('kit.mtof');
    expect(moduleWord('mine.lead')).toBe(OTHER);
    expect(moduleWord(undefined)).toBe(OTHER);
    expect(inputWord('kit.mtof', 'note')).toBe('note');
    expect(inputWord('kit.mtof', 'cutoff of my lead')).toBeUndefined();
    expect(inputWord('mine.lead', 'note')).toBeUndefined();
    expect(toolWord('kit_look')).toBe('kit_look');
    expect(toolWord('my_tool')).toBe(OTHER);
  });
});

describe('docs/usage-data.md', () => {
  const text = readFileSync(
    fileURLToPath(new URL('../../../../docs/usage-data.md', import.meta.url)),
    'utf8',
  );
  /** The cells of the table rows whose first cell is one name in backticks. */
  const rows = text
    .split('\n')
    .filter(line => /^\| `[^`]+` +\|/.test(line))
    .map(line =>
      line
        .slice(1, line.lastIndexOf('|'))
        .split('|')
        .map(cell => cell.trim()),
    );
  const named = (cell: string) => cell.slice(1, -1);
  /** The names in backticks before a cell item's colon: `a`, `b`: what they mean. */
  const keysOf = (cell: string) =>
    cell
      .split('<br>')
      .flatMap(item => [...item.slice(0, item.indexOf(':')).matchAll(/`([^`]+)`/g)])
      .map(match => match[1]!);

  it('lists every record with every value it may hold, and no other', () => {
    const listed = Object.fromEntries(
      rows.filter(cells => cells.length === 3).map(cells => [named(cells[0]!), keysOf(cells[2]!)]),
    );
    expect(Object.keys(listed).sort()).toEqual(Object.keys(records).sort());
    for (const [name, kinds] of Object.entries(records))
      expect(listed[name]!.toSorted(), name).toEqual(Object.keys(kinds).sort());
  });

  it('lists what each run says and what each record says', () => {
    const listed = rows.filter(cells => cells.length === 2).map(cells => named(cells[0]!));
    const header = Object.keys(
      runFacts(
        'desktop',
        '1.0.0',
        {
          os: 'mac',
          os_version: '15.1',
          arch: 'arm64',
          memory_gb: 16,
          engine: 'chromium',
          engine_version: 140,
        },
        { language: 'en-US', timezoneOffset: -480, cores: 8 },
      ),
    );
    expect(listed.sort()).toEqual(
      [
        ...header,
        // What the host adds about the install (consent/page.ts).
        'first_month',
        'run_n',
        'consent',
        // A record's own fields (src/host/usage.ts).
        'seq',
        'at',
        'ms',
        'name',
        'work',
        'parent',
        'props',
      ].sort(),
    );
  });
});
