// The list of usage records den-kit may make (src/editor/usage/events.ts): every name, key and
// word on it fits the format a batch is checked with, fitProps lets nothing else through, and
// docs/usage.md lists the same records and values.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vite-plus/test';
import {
  EVENTS,
  OP_COUNTS,
  OTHER,
  fitProps,
  inputWord,
  moduleWord,
  toolWord,
  type ValueKind,
} from '../../../src/editor/usage/events.ts';
import { KIT_TOOL_NAMES } from '../../../src/ai/llm-spec.ts';
import {
  MAX_RECORD_PROPS,
  PROP_NAME,
  RECORD_NAME,
  WORD,
  recordProblem,
} from '../../../src/host/usage-batch.ts';

const kinds = Object.entries(EVENTS) as Array<[string, Record<string, ValueKind>]>;

describe('the records den-kit may make', () => {
  it('have names, keys and words that fit the format of a batch', () => {
    for (const [name, values] of kinds) {
      expect(name, name).toMatch(RECORD_NAME);
      expect(Object.keys(values).length, name).toBeLessThanOrEqual(MAX_RECORD_PROPS);
      for (const [key, kind] of Object.entries(values)) {
        expect(key, `${name}.${key}`).toMatch(PROP_NAME);
        if (typeof kind === 'string') continue;
        expect(kind.length, `${name}.${key}`).toBeGreaterThan(0);
        for (const word of kind) expect(word, `${name}.${key}`).toMatch(WORD);
      }
    }
  });

  it('count every kind of operation in an edit', () => {
    const counts = Object.keys(EVENTS.edit).filter(key => key !== 'by');
    expect(Object.values(OP_COUNTS).toSorted()).toEqual(counts.toSorted());
    for (const key of counts) expect(EVENTS.edit[key as 'add_node']).toBe('count');
  });

  it('are the records docs/usage.md lists, with the same values', () => {
    const doc = readFileSync(new URL('../../../docs/usage.md', import.meta.url), 'utf8');
    const section = doc.slice(
      doc.indexOf('## Help improve den-kit'),
      doc.indexOf('## Basic workflow'),
    );
    const listed = new Map<string, string[]>();
    for (const row of section.split('\n').filter(line => line.startsWith('| `'))) {
      const cells = row.split('|').map(cell => cell.trim());
      const ticked = (cell: string) => [...cell.matchAll(/`([^`]+)`/g)].map(match => match[1]!);
      for (const name of ticked(cells[1]!)) listed.set(name, ticked(cells[3]!).toSorted());
    }
    expect([...listed.keys()].toSorted()).toEqual(Object.keys(EVENTS).toSorted());
    for (const [name, values] of kinds)
      expect(listed.get(name), name).toEqual(Object.keys(values).toSorted());
  });
});

describe('fitting the values of a record', () => {
  it('keeps flags, whole numbers and the words on a list, and leaves out what is not known', () => {
    expect(
      fitProps('ai.request', {
        status: 'applied',
        via: undefined,
        attached: 2,
        sketch: false,
        agents: 0,
        tools: 3.6,
      }),
    ).toEqual({ status: 'applied', attached: 2, sketch: false, agents: 0, tools: 4 });
    expect(fitProps('app.stop', {})).toEqual({});
  });

  it('refuses a record that is not on the list, and a value that is not what the record may hold', () => {
    expect(fitProps('ai.prompt', {})).toBeNull();
    expect(fitProps('toString', {})).toBeNull();
    expect(fitProps('ai.request', { text: 'make a bass' })).toBeNull();
    expect(fitProps('ai.request', { status: 'make a bass' })).toBeNull();
    expect(fitProps('ai.request', { sketch: 'yes' })).toBeNull();
    expect(fitProps('ai.request', { tools: '3' })).toBeNull();
    expect(fitProps('ai.request', { tools: -1 })).toBeNull();
    expect(fitProps('ai.request', { tools: Number.NaN })).toBeNull();
    expect(fitProps('value.set', { module: 'den.filter', input: 'My cutoff' })).toBeNull();
    expect(fitProps('work.start', { how: 'example', example: 'My song' })).toBeNull();
  });

  it('makes values a record may be sent with', () => {
    const props = fitProps('value.set', { what: 'value', module: 'den.filter', input: 'cutoff' });
    expect(props).toEqual({ what: 'value', module: 'den.filter', input: 'cutoff' });
    expect(
      recordProblem({ seq: 0, name: 'value.set', at: '2026-12-01T10:00:00.000Z', props }),
    ).toBeNull();
  });
});

describe('words for what a work holds', () => {
  it("names a module by its type only when it is in den-kit's catalog", () => {
    expect(moduleWord('den.filter')).toBe('den.filter');
    expect(moduleWord('my.module')).toBe(OTHER);
    expect(moduleWord(undefined)).toBe(OTHER);
    expect(fitProps('module.add', { module: moduleWord('my.module') })).toEqual({ module: OTHER });
  });

  it("names an input or a setting only when the catalog gives the module's type that name", () => {
    expect(inputWord('den.filter', 'cutoff')).toBe('cutoff');
    // A part's and a codebox's inputs are named by the person or the AI.
    expect(inputWord('kit.part', 'cutoff')).toBeUndefined();
    expect(inputWord('kit.codebox', 'cutoff')).toBeUndefined();
    expect(inputWord('den.filter', 'my secret')).toBeUndefined();
    expect(inputWord('my.module', 'cutoff')).toBeUndefined();
    expect(inputWord(undefined, 'cutoff')).toBeUndefined();
  });

  it("names a tool only when it is one of den-kit's", () => {
    for (const tool of KIT_TOOL_NAMES) expect(toolWord(tool)).toBe(tool);
    expect(toolWord('my_tool')).toBe(OTHER);
  });
});
