// Long listings for the AI, in pages. A tool's answer carries at most MAX_TEXT
// characters: a listing longer than that (kit_get_patch, kit_get_plugin on a big
// work) shows the entries that fit, then says which it left out and gives the call
// that reads them ("from"), so the AI never takes a part of the work for all of it.

/** How much text one tool answer carries. */
export const MAX_TEXT = 24000;

/** A line of a listing: shown on the first page only (no `list`), or an entry of a list, which the pages show in turn. */
export interface Row {
  text: string;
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

/**
 * The page of `rows` that starts at entry `from` (1: the first page, which also has the
 * lines that are not entries): as many entries as fit, and a last line that says what is
 * left and how to read it. Null when there is no such entry.
 */
export function page(rows: readonly Row[], from: number, options: Lists): string | null {
  const limit = options.limit ?? MAX_TEXT;
  const entries = rows.filter(r => r.list !== undefined);
  const total = entries.length;
  if (!Number.isInteger(from) || from < 1 || (from > total && from !== 1)) return null;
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
  /** The entries up to `count` (and on the first page the other lines), without the note. */
  const body = (count: number) => {
    const out =
      from === 1 ? [] : [`${options.continued} (entries ${from}–${end(count)} of ${total}):`];
    let n = 0;
    let last: string | undefined;
    for (const row of rows) {
      if (row.list === undefined) {
        if (from === 1) out.push(row.text);
        continue;
      }
      n++;
      if (n < from || n > end(count)) continue;
      if (from > 1 && row.list !== last) out.push(options.lists[row.list]?.title ?? row.list);
      last = row.list;
      out.push(row.text);
    }
    return out.join('\n');
  };
  const render = (count: number) => {
    const more = note(count);
    return more ? `${body(count)}\n${more}` : body(count);
  };
  const all = total - from + 1;
  if (render(all).length <= limit) return render(all);
  // The most entries that fit with the note (it hardly changes with the count).
  let lo = 0;
  let hi = all - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (render(mid).length <= limit) lo = mid;
    else hi = mid - 1;
  }
  if (lo > 0) return render(lo);
  // Not even one entry fits after the other lines: one entry, the text cut, so the pages still move on.
  const count = Math.min(1, all);
  const text = body(count);
  const more = note(count);
  const room = Math.max(0, limit - more.length - 40);
  return `${text.slice(0, room)}\n… (cut, ${text.length} chars)${more ? `\n${more}` : ''}`;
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
