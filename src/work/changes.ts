// Who changed what, and when. Every part of the work an operation touches has a
// key ("node:osc1/value:freq", "element:title", "file:src/parts/reels.ts"), and
// the log keeps the revision and the author of each key's last change. An AI's
// operation on something a person changed after the AI read the work fails and
// says what changed (docs/principles.md, principle 3); undoing an AI request
// keeps what someone else changed after the request touched it.
import type { ResolvedOp } from './ops.ts';
import type { PatchNode, PortRef, PortSpec } from './schema.ts';

export type ChangeKey = string;
/** When an author last read the work: one revision for all of it, or one for each key. */
export type ReadAt = number | ((key: ChangeKey) => number);
export interface Change {
  revision: number;
  /** authorLabel() of whoever made it. */
  author: string;
  /** The transaction that made it. */
  tx: string;
  /** What the transaction was, in words. */
  label: string;
}

const input = ({ node, port }: PortRef) => `node:${node}/in:${port}`;
const output = ({ node, port }: PortRef) => `node:${node}/out:${port}`;

/** A published control occupies its input. A pad uses a knob independently of cables and other pads. */
function controlKeys({
  id,
  binding,
  xyBindings,
}: Pick<PatchNode, 'id' | 'binding' | 'xyBindings'>) {
  if (binding) return [input(binding)];
  // A linked pad cannot itself have cables on either axis.
  if (xyBindings)
    return [
      ...[xyBindings.x, xyBindings.y].map(node => `node:${node}/axis/${id}`),
      ...['x', 'y'].flatMap(port => [input({ node: id, port }), output({ node: id, port })]),
    ];
  return [];
}

type PortShape = PortSpec & { role?: string };

/** A label or default change leaves the same port available. */
export function changedPortIds(before: PortShape[], after: PortShape[]) {
  const missing = (a: PortShape[], b: PortShape[]) =>
    a
      .filter(p => !b.some(q => q.id === p.id && q.type === p.type && q.role === p.role))
      .map(p => p.id);
  return [...new Set([...missing(before, after), ...missing(after, before)])];
}

const inputKeys = (node: string, ids: string[]) =>
  ids.flatMap(port => [input({ node, port }), `node:${node}/value:${port}`]);

/** The parts of the work an operation changes. */
export function keysOf(op: ResolvedOp): ChangeKey[] {
  switch (op.op) {
    case 'addNode':
    case 'removeNode':
      return [`node:${op.node.id}`, ...controlKeys(op.node)];
    case 'addEdge':
    case 'removeEdge':
      return [`edge:${op.edge.id}`, output(op.edge.from), input(op.edge.to)];
    case 'setValue':
      return [`node:${op.node}/value:${op.port}`];
    case 'setConfig':
      return [`node:${op.node}/config:${op.key}`, ...inputKeys(op.node, op.changedInputs ?? [])];
    case 'setField': {
      // A part use derives its interface from the definition. Track only ports
      // that have changed shape, so its other parameters remain independent.
      const keys = op.field === 'iface' ? [] : [`node:${op.node}/${op.field}`];
      if (op.field === 'binding' || op.field === 'xyBindings')
        for (const value of [op.from, op.to])
          keys.push(...controlKeys({ id: op.node, [op.field]: value }));
      if (op.field === 'patchOnly')
        for (const field of ['axis', 'panel', 'binding', 'xyBindings'])
          keys.push(`node:${op.node}/${field}`);
      if (op.field === 'ports' || op.field === 'iface') {
        const from = op.from as PatchNode['ports' | 'iface'];
        const to = op.to as PatchNode['ports' | 'iface'];
        keys.push(...inputKeys(op.node, changedPortIds(from?.inputs ?? [], to?.inputs ?? [])));
        for (const port of changedPortIds(from?.outputs ?? [], to?.outputs ?? []))
          keys.push(output({ node: op.node, port }));
      }
      return [...new Set(keys)];
    }
    case 'setDoc':
      return [`doc/${op.field}`];
    case 'setSize':
      return ['doc/size'];
    case 'addElement':
    case 'removeElement':
      return [`element:${op.element.id}`];
    case 'setElement':
      return [`element:${op.id}/${op.field}`];
    case 'setUi':
      return [`ui/${op.field}`];
    case 'addPart':
    case 'removePart':
      return [`part:${op.part.id}`];
    case 'setPart':
      return [`part:${op.id}`];
    case 'setFile':
      return [`file:${op.path}`];
  }
}

/** The path of the file a key names; null when it names something else. */
export const fileOf = (key: ChangeKey) =>
  key.startsWith('file:') ? key.slice('file:'.length) : null;

/** Nodes and decorations share an ID space. Reusing a released ID depends on
 * the removal that freed it, even when the new owner is a different kind. */
const sameId = (node: string, element: string) =>
  node.startsWith('node:') &&
  element.startsWith('element:') &&
  !node.includes('/') &&
  node.slice(5) === element.slice(8);

/** The same thing, or one contains the other (a node and one of its values). */
export const overlaps = (a: ChangeKey, b: ChangeKey) =>
  a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`) || sameId(a, b) || sameId(b, a);

/** A key in words, for people and the AI. */
export function describeKey(key: ChangeKey): string {
  // A file's key is its whole path.
  const file = fileOf(key);
  if (file !== null) return `file ${file}`;
  const [head, ...rest] = key.split('/');
  const [kind, id] = head!.split(/:(.*)/s) as [string, string | undefined];
  const what =
    kind === 'node'
      ? `module ${id}`
      : kind === 'edge'
        ? `cable ${id}`
        : kind === 'element'
          ? `${id} on the plugin`
          : kind === 'part'
            ? `part ${id}`
            : kind === 'doc'
              ? `the work's ${rest.join('/') || 'name'}`
              : `the plugin's ${rest.join('/')}`;
  if (rest[0] === 'axis') return `${what} (XY pad${rest[1] ? ' ' + rest[1] : ''})`;
  const field = kind === 'doc' || kind === 'ui' ? '' : rest.join('/');
  return field ? `${what} (${field.replace(/^(value|config|in|out):/, '')})` : what;
}

/** One change of one key: an edit, or an undo or redo of one. */
interface Entry {
  change: Change;
  kind: 'edit' | 'undo' | 'redo';
  /** An edit or redo that was undone (and not redone) no longer stands. */
  undone?: boolean;
}
/** How many changes of one key are kept. */
const KEPT = 64;

export class ChangeLog {
  private readonly entries = new Map<ChangeKey, Entry[]>();

  /** The ops of an edit (or its undo, or its redo, of the edits of `txs`) changed their keys. */
  record(
    ops: readonly ResolvedOp[],
    change: Change,
    kind: Entry['kind'] = 'edit',
    txs: readonly string[] = [change.tx],
  ) {
    for (const op of ops)
      for (const key of keysOf(op)) {
        const list = this.entries.get(key) ?? [];
        if (kind !== 'edit')
          for (const e of list)
            if (e.kind !== 'undo' && txs.includes(e.change.tx)) e.undone = kind === 'undo';
        list.push({ change, kind });
        if (list.length > KEPT) list.splice(0, list.length - KEPT);
        this.entries.set(key, list);
      }
  }

  private around(key: ChangeKey): Array<[ChangeKey, Entry[]]> {
    const out: Array<[ChangeKey, Entry[]]> = [];
    for (const [k, list] of this.entries) if (overlaps(k, key)) out.push([k, list]);
    return out;
  }

  /**
   * What someone other than `author` changed after `revision` in what the ops
   * touch: what an author who read the work then has not seen. When `revision`
   * gives one per key, it is asked for `at`, what both the change and the ops touch:
   * the narrower of the two keys, as one holds the other (one value of a module the
   * ops remove, or the one value the ops set of a module someone added). An undo is
   * a change too: the AI is told when the person took its edit back.
   */
  unseen(
    ops: readonly ResolvedOp[],
    revision: ReadAt,
    author: string,
  ): Array<{ key: ChangeKey; change: Change; at: ChangeKey }> {
    const found = new Map<ChangeKey, { key: ChangeKey; change: Change; at: ChangeKey }>();
    for (const op of ops)
      for (const key of keysOf(op))
        for (const [k, list] of this.around(key)) {
          const last = list.at(-1);
          const at = k.length > key.length ? k : key;
          const read = typeof revision === 'number' ? revision : revision(at);
          if (last && last.change.revision > read && last.change.author !== author)
            found.set(k, { key: k, change: last.change, at });
        }
    return [...found.values()];
  }

  /**
   * Edits by someone other than `author` after `revision` that still stand
   * (not undone), apart from those of the transactions `own`: what undoing
   * `author`'s earlier change must leave as it is.
   */
  standing(
    ops: readonly ResolvedOp[],
    revision: number,
    author: string,
    own: readonly string[] = [],
  ): Array<{ key: ChangeKey; change: Change }> {
    const found = new Map<ChangeKey, Change>();
    for (const op of ops)
      for (const key of keysOf(op))
        for (const [k, list] of this.around(key))
          for (const e of list)
            if (
              e.kind !== 'undo' &&
              !e.undone &&
              e.change.revision > revision &&
              e.change.author !== author &&
              !own.includes(e.change.tx)
            )
              found.set(k, e.change);
    return [...found].map(([key, change]) => ({ key, change }));
  }

  clear() {
    this.entries.clear();
  }
}
