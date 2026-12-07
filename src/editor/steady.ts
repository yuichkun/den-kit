// Keeps what the patch view hands Vue Flow the same from one change of the work to the next
// wherever its content did not change. Vue Flow draws a module again when one of its fields is
// another object than before, and every cable again when it is given a new list of cables: so one
// change, such as a knob's value, draws only the module it changed.

/** Equal in content: the same value, or arrays and plain objects whose items are equal in content. */
export function sameContent(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, i) => sameContent(item, b[i]));
  }
  if (!plain(a) || !plain(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every(
    k => Object.hasOwn(b, k) && sameContent(a[k as keyof typeof a], b[k as keyof typeof b]),
  );
}

const plain = (v: object): v is Record<string, unknown> => {
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

/**
 * `after`, with each field (and each field of a field, down to `depth` levels) that is equal in
 * content to the same field of `before` replaced by that field: `before` itself when nothing changed.
 */
export function steady<T>(before: T | undefined, after: T, depth = 2): T {
  if (before === undefined || sameContent(before, after)) return before ?? after;
  if (depth <= 0 || typeof before !== 'object' || typeof after !== 'object') return after;
  if (!before || !after || Array.isArray(after) || !plain(before) || !plain(after)) return after;
  const kept: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(after)) kept[k] = steady(before[k], v, depth - 1);
  return kept as T;
}

/**
 * A list of items with ids, each kept as it was last time where its content is the same (see steady),
 * and the last list itself when no item changed.
 */
export function steadyList(depth = 2) {
  let last: unknown[] = [];
  let byId = new Map<string, unknown>();
  return <T extends { id: string }>(items: T[]): T[] => {
    const next = new Map<string, unknown>();
    let same = items.length === last.length;
    const kept = items.map((item, i) => {
      const k = steady(byId.get(item.id) as T | undefined, item, depth);
      next.set(item.id, k);
      if (k !== last[i]) same = false;
      return k;
    });
    byId = next;
    if (same) return last as T[];
    last = kept;
    return kept;
  };
}
