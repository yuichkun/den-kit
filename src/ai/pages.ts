// Long listings for the AI, in pages. A tool's answer carries at most MAX_TEXT
// characters: a listing longer than that (kit_get_patch, kit_get_plugin on a big
// work) shows the entries that fit, then says which it left out and gives the call
// that reads them ("from"), so the AI never takes a part of the work for all of it.
// A page counts as read only what it shows (src/ai/shown.ts).
import type { ChangeKey } from '../work/changes.ts';
import { MAX_TEXT, type Line } from './shown.ts';

export { MAX_TEXT };

/** A line of a listing: shown on the first page only (no `list`), or an entry of a list, which the pages show in turn. */
export interface Row extends Line {
  /** The list it is an entry of. */
  list?: string;
}

export interface Lists {
  /** Each list: what its entries are (for the note, "modules"), and its title on a later page. */
  lists: Record<string, { noun: string; title: string }>;
  /** The first line of a later page, before "(entries …)". */
  continued: string;
  /** The call that reads the listing from an entry on. */
  call: (from: number) => string;
  limit?: number;
}

/** A page of a listing: its text, what of the work it shows whole, and which entries of each list it shows. */
export interface Page {
  text: string;
  covers(key: ChangeKey): boolean;
  /** For each list, how many entries it has and which of them (0 the first) this page shows whole. */
  lists: Record<string, { total: number; shown: number[] }>;
}

/**
 * The first page of `rows` (no `from`), which also has the lines that are not entries, or
 * the page of entries alone that starts at entry `from`: as many entries as fit, and a last
 * line that says what is left and how to read it. Null when there is no such entry.
 */
export function pageOf(
  rows: readonly Row[],
  start: number | undefined,
  options: Lists,
): Page | null {
  const limit = options.limit ?? MAX_TEXT;
  const entries = rows.filter(r => r.list !== undefined);
  const total = entries.length;
  const first = start === undefined;
  const from = start ?? 1;
  if (!Number.isInteger(from) || from < 1 || (from > total && !first)) return null;
  const end = (count: number) => Math.min(total, from - 1 + count);
  const note = (count: number) => {
    const left = entries.slice(end(count));
    if (!left.length) return '';
    const by = new Map<string, number>();
    for (const r of left) by.set(r.list!, (by.get(r.list!) ?? 0) + 1);
    const of = [...by].map(([list, n]) => {
      const all = entries.filter(r => r.list === list).length;
      return `${n} of ${all} ${options.lists[list]?.noun ?? list}`;
    });
    return `… Not shown (no room): ${of.join(', ')}. Read them with ${options.call(end(count) + 1)}.`;
  };
  /** The entries up to `count` (and on the first page the other lines), without the note: the text, and each row with where it ends in it. */
  const body = (count: number) => {
    const out = first ? [] : [`${options.continued} (entries ${from}–${end(count)} of ${total}):`];
    let length = out.length ? out[0]!.length : 0;
    const shown: Array<{ row: Row; end: number }> = [];
    const push = (text: string, row?: Row) => {
      length += (out.length ? 1 : 0) + text.length;
      out.push(text);
      if (row) shown.push({ row, end: length });
    };
    let n = 0;
    let last: string | undefined;
    for (const row of rows) {
      if (row.list === undefined) {
        if (first) push(row.text, row);
        continue;
      }
      n++;
      if (n < from || n > end(count)) continue;
      if (from > 1 && row.list !== last) push(options.lists[row.list]?.title ?? row.list);
      last = row.list;
      push(row.text, row);
    }
    return { text: out.join('\n'), shown };
  };
  const render = (count: number) => {
    const more = note(count);
    const text = body(count).text;
    return more ? `${text}\n${more}` : text;
  };
  /** The page that shows `kept` (rows, each whole) as `text`. */
  const made = (text: string, kept: readonly Row[]): Page => {
    const lists: Page['lists'] = {};
    for (const list of Object.keys(options.lists)) lists[list] = { total: 0, shown: [] };
    const at = new Map<Row, number>();
    for (const row of entries) {
      const l = (lists[row.list!] ??= { total: 0, shown: [] });
      at.set(row, l.total++);
    }
    for (const row of kept) if (row.list !== undefined) lists[row.list]!.shown.push(at.get(row)!);
    return { text, covers: key => kept.some(row => row.covers?.(key)), lists };
  };
  const whole = (count: number) =>
    made(
      render(count),
      body(count).shown.map(s => s.row),
    );
  const all = total - from + 1;
  if (render(all).length <= limit) return whole(all);
  // The most entries that fit with the note (it hardly changes with the count).
  let lo = 0;
  let hi = all - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (render(mid).length <= limit) lo = mid;
    else hi = mid - 1;
  }
  if (lo > 0) return whole(lo);
  // Not even one entry fits after the other lines. When the first entry fits a page of its own, the first page shows the
  // other lines alone and sends the reader to that page ("from" 1), so that no entry that fits a page is cut and passed.
  if (first && total) {
    const alone = pageOf(rows, 1, options)!;
    const { text, shown } = body(0);
    const more = note(0);
    if (alone.lists[entries[0]!.list!]!.shown.includes(0) && text.length + 1 + more.length <= limit)
      return made(
        `${text}\n${more}`,
        shown.map(s => s.row),
      );
  }
  // Otherwise one entry, the text cut, so the pages still move on.
  const count = Math.min(1, all);
  const { text, shown } = body(count);
  const more = note(count);
  const room = Math.max(0, limit - more.length - 40);
  return made(
    `${text.slice(0, room)}\n… (cut, ${text.length} chars)${more ? `\n${more}` : ''}`,
    shown.filter(s => s.end <= room).map(s => s.row),
  );
}

/** The text of that page (pageOf). */
export function page(
  rows: readonly Row[],
  from: number | undefined,
  options: Lists,
): string | null {
  return pageOf(rows, from, options)?.text ?? null;
}

/** A value as JSON on one line, spaced to read ({"id": "osc1", "count": 6}); undefined fields are left out. */
export function oneLine(value: unknown): string {
  if (Array.isArray(value))
    return `[${value.map(v => (v === undefined ? 'null' : oneLine(v))).join(', ')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${JSON.stringify(k)}: ${oneLine(v)}`)
      .join(', ')}}`;
  return JSON.stringify(value) ?? 'null';
}
