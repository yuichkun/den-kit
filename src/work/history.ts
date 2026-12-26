// Undo and redo over author-attributed transactions, and the one way to change a
// work: commit(). A step of the history can hold many operations. A drag is one
// step: consecutive transactions with the same gesture id merge while each comes
// within mergeWindowMs of the last and none changes the structure, also when an AI
// request's step that changed none of what the drag changes landed in between
// (the drag's step then moves to the top). An AI request is one step, its sub-agents included: its transactions share a group
// and merge into one entry, which moves to the top as the request goes on, so an
// edit the person makes meanwhile stays a step of its own below it. Steps stay in
// order when moving a group could use a module slot twice or remove a part
// definition or port that another step still uses. Undo
// restores exactly the state each operation replaced, except where someone
// else changed the same thing later: that later change is kept and reported,
// and the operation it kept joins the later step, so undoing every step always
// gives back the work as it was before them.
import { checkBindings, controlFamily } from './bindings.ts';
import type { Catalog } from './catalog.ts';
import { WORK_LIMITS } from './files.ts';
import {
  ChangeLog,
  describeKey,
  keysOf,
  overlaps,
  type Change,
  type ChangeKey,
  type ReadAt,
} from './changes.ts';
import {
  applyIntents,
  applyResolvedOps,
  invert,
  isStructural,
  OpError,
  type Intent,
  type ResolvedOp,
} from './ops.ts';
import { randomId, type PatchDocument } from './schema.ts';

export type Author =
  | { kind: 'human' }
  /** `call`: the tool call the change came from, as the runtime names it, when only one of the agent's calls ran. */
  | { kind: 'ai-llm'; take: string; trace?: string; call?: string }
  /** A code part or a canvas on the plugin (its element) moved a control: by itself, or as the person played it. */
  | { kind: 'part'; element: string }
  | { kind: 'system'; reason: string };

export interface Transaction {
  id: string;
  author: Author;
  label: string;
  ops: ResolvedOp[];
  /** The revision each of `ops` landed at (a request's steps land over time). */
  stamps?: number[];
  at: number;
  gesture?: string;
  /** Steps of one request (an LLM turn and its sub-agents): they undo together. */
  group?: string;
  baseRevision: number;
  /** The whole patch was replaced (a load, a new start): nothing before it is about this patch. */
  replaced?: boolean;
  /** The transactions this step is made of, when several merged into it (a request's, a drag's). */
  merged?: string[];
  /** Operations of another step that an undo left in place and that joined this one: not its author's own. */
  carried?: ResolvedOp[];
  /** Layer order before this step after an interleaved request was split. */
  carriedOrder?: string[];
}

/** The transactions a step is made of. */
const txIds = (tx: Transaction) => tx.merged ?? [tx.id];

export const authorLabel = (a: Author) =>
  a.kind === 'human'
    ? 'you'
    : a.kind === 'ai-llm'
      ? `llm:${a.take}`
      : a.kind === 'part'
        ? `part:${a.element}`
        : `system:${a.reason}`;

const sameAuthor = (a: Author, b: Author) => authorLabel(a) === authorLabel(b);
const PERSON: Author = { kind: 'human' };

/** What an undo did: the work after it, and the later changes by someone else that it kept. */
export interface Undone {
  doc: PatchDocument;
  tx: Transaction;
  kept: Array<{ key: ChangeKey; change: Change }>;
}

export class History {
  private undoStack: Transaction[] = [];
  private redoStack: Transaction[] = [];
  /** Who last changed each part of the work, and when. */
  readonly changes = new ChangeLog();
  readonly limit: number;
  readonly mergeWindowMs: number;
  constructor(limit = 500, mergeWindowMs = 1500) {
    this.limit = limit;
    this.mergeWindowMs = mergeWindowMs;
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }
  get size() {
    return this.undoStack.length;
  }
  peek(): Transaction | undefined {
    return this.undoStack.at(-1);
  }
  entries(): readonly Transaction[] {
    return this.undoStack;
  }
  /** The steps undone that redo brings back, the next one last. */
  redoEntries(): readonly Transaction[] {
    return this.redoStack;
  }

  /** A replacement is an undo step even if two different works have identical contents. */
  record(tx: Transaction, revision = tx.baseRevision + 1, nodesBefore?: PatchDocument['nodes']) {
    if (!tx.ops.length && !tx.replaced) return;
    this.redoStack = [];
    this.changes.record(tx.ops, {
      revision,
      author: authorLabel(tx.author),
      tx: tx.id,
      label: tx.label,
    });
    const stamps = tx.ops.map(() => revision);
    if (tx.group) {
      const at = this.undoStack.findLastIndex(
        t => t.group === tx.group && sameAuthor(t.author, tx.author),
      );
      if (at >= 0 && this.canMoveGroup(at, nodesBefore)) {
        const entry = this.undoStack[at]!;
        entry.stamps = [...stampsOf(entry), ...stamps];
        entry.ops = [...entry.ops, ...tx.ops];
        entry.merged = [...txIds(entry), tx.id];
        entry.at = tx.at;
        entry.label = tx.label;
        if (at !== this.undoStack.length - 1) {
          this.undoStack.splice(at, 1);
          this.undoStack.push(entry);
        }
        return;
      }
    }
    // The drag's step so far: the top one, or one with only other authors' requests above it that
    // change none of what the drag changes (undone in either order, they then give the same work).
    let at = tx.gesture
      ? this.undoStack.findLastIndex(
          t => t.gesture === tx.gesture || !t.group || sameAuthor(t.author, tx.author),
        )
      : -1;
    if (at >= 0 && at < this.undoStack.length - 1) {
      const drag = [...this.undoStack[at]!.ops, ...tx.ops].flatMap(keysOf);
      const crossed = this.undoStack
        .slice(at + 1)
        .some(t => t.ops.some(o => keysOf(o).some(k => drag.some(d => overlaps(k, d)))));
      if (crossed) at = -1;
    }
    const last = at >= 0 ? this.undoStack[at] : undefined;
    if (
      last &&
      last.gesture === tx.gesture &&
      sameAuthor(last.author, tx.author) &&
      tx.at - last.at <= this.mergeWindowMs &&
      !tx.replaced &&
      !last.replaced &&
      !tx.ops.some(isStructural) &&
      !last.ops.some(isStructural)
    ) {
      const merged = mergeValueOps([...last.ops, ...tx.ops], [...stampsOf(last), ...stamps]);
      last.ops = merged.ops;
      last.stamps = merged.stamps;
      last.at = tx.at;
      last.merged = [...txIds(last), tx.id];
      if (at !== this.undoStack.length - 1) {
        this.undoStack.splice(at, 1);
        this.undoStack.push(last);
      }
      return;
    }
    this.undoStack.push({ ...tx, ops: [...tx.ops], stamps });
    if (this.undoStack.length > this.limit)
      this.undoStack.splice(0, this.undoStack.length - this.limit);
  }

  private canMoveGroup(at: number, nodesBefore?: PatchDocument['nodes']): boolean {
    if (at === this.undoStack.length - 1) return true;
    const ops = this.undoStack[at]!.ops;
    // A part's ports are rebuilt from the definition and its internal wiring.
    // Keep those edits before any use of a changed port, including new uses.
    const parts = new Set<string>();
    const keys: ChangeKey[] = [];
    for (const op of ops) {
      if (op.op === 'addPart') parts.add(op.part.id);
      if (op.op === 'setPart' && isStructural(op)) parts.add(op.id);
      if (op.op === 'setField' && op.field === 'iface') {
        const changed = keysOf(op);
        keys.push(...changed);
        const part = nodesBefore?.[op.node]?.part;
        if (part && changed.length) parts.add(part);
      }
    }
    if (parts.size || keys.length) {
      const crossed = this.undoStack.slice(at + 1).flatMap(step => step.ops);
      for (const id of parts) keys.push(`part:${id}`);
      for (const op of [...ops, ...crossed]) {
        if (op.op === 'addNode') {
          const { id, part, inside } = op.node;
          if ((part && parts.has(part)) || (inside && parts.has(inside))) keys.push(`node:${id}`);
        }
        if (
          op.op === 'setField' &&
          (op.field === 'part' || op.field === 'inside') &&
          typeof op.to === 'string' &&
          parts.has(op.to)
        )
          keys.push(`node:${op.node}`);
      }
      // A manual edit can use the changed port indirectly through a control,
      // a cable or an XY pad added in this request. Follow those references
      // until none of the remaining operations share a key with them.
      const links = ops.map(keysOf);
      const affected = new Set(keys);
      for (const key of affected) {
        for (let i = links.length - 1; i >= 0; i--) {
          if (!links[i]!.some(k => overlaps(key, k))) continue;
          for (const k of links[i]!) affected.add(k);
          links.splice(i, 1);
        }
      }
      const dependencies = [...affected];
      if (crossed.some(op => keysOf(op).some(k => dependencies.some(key => overlaps(k, key)))))
        return false;
    }
    // A reordered undo may restore a removed module while a later addition still occupies its slot.
    if (!ops.some(op => op.op === 'removeNode')) return true;
    const absent = new Set<string>();
    const present = nodesBefore ?? {};
    for (const step of this.undoStack.slice(at))
      for (const op of step.ops)
        if (op.op === 'removeNode' && !Object.hasOwn(present, op.node.id)) absent.add(op.node.id);
    if (!absent.size) return true;
    return !!nodesBefore && Object.keys(nodesBefore).length + absent.size <= WORK_LIMITS.modules;
  }

  /**
   * Undo the last step. What someone else changed after the step changed it
   * stays as they left it (`kept`). When later changes depend on the step, it
   * cannot be undone yet: `error` says so and nothing changes.
   */
  undo(
    doc: PatchDocument,
    options: {
      author?: Author;
      catalog?: Catalog;
      check?: (doc: PatchDocument) => string | null;
    } = {},
  ): Undone | { error: string } | null {
    const tx = this.undoStack.at(-1);
    if (!tx) return null;
    const author = authorLabel(tx.author);
    const stamps = stampsOf(tx);
    const kept = new Map<ChangeKey, Change>();
    // The earliest step that needs each operation also takes its prerequisites.
    // Plan this before applying anything, so a refused undo changes no history.
    const left = new Map<number, number>();
    // Pair connections and disconnections by operation index. Cable IDs can be reused.
    // A temporary cable can disappear with its source if both ends are undone.
    const pairs: Array<{ add: number; remove: number; host: number }> = [];
    const keep = (i: number, host: number) => {
      if (left.has(i) && left.get(i)! <= host) return;
      left.set(i, host);
      const pair = (add: number, remove: number) => pairs.push({ add, remove, host });
      for (const j of prerequisites(tx.ops, stamps, i, pair)) keep(j, host);
      // Keep a new module where it was when the person used it, and a
      // control wired to what it drove then. Later edits can still go.
      const op = tx.ops[i]!;
      if (op.op === 'addNode' && host >= 0) {
        const until = stampsOf(this.undoStack[host]!).find(stamp => stamp > stamps[i]!)!;
        for (let j = i + 1; j < tx.ops.length && stamps[j]! < until; j++) {
          const edit = tx.ops[j]!;
          if (edit.op === 'setField' && edit.field === 'pos' && edit.node === op.node.id)
            keep(j, host);
          if (
            (edit.op === 'addEdge' || edit.op === 'removeEdge') &&
            edit.edge.from.node === op.node.id &&
            controlFamily(op.node.type)
          )
            keep(j, host);
        }
      }
    };
    for (let i = tx.ops.length - 1; i >= 0; i--) {
      const op = tx.ops[i]!;
      // The step's own operations (a carried one's included) never hold each other back.
      const later = this.changes.standing([op], stamps[i]!, author, txIds(tx));
      if (!later.length) continue;
      for (const { key, change } of later) kept.set(key, change);
      const keys = keysOf(op);
      const host = this.undoStack.findIndex(
        t =>
          t !== tx &&
          t.ops.some(
            (o, j) =>
              stampsOf(t)[j]! > stamps[i]! && keysOf(o).some(k => keys.some(c => overlaps(k, c))),
          ),
      );
      keep(i, host);
    }
    for (const { add, remove, host } of pairs) {
      const to = left.get(remove);
      // Keeping a disconnect requires its connection. Conversely, once both
      // the connection and the edit dropping its port are kept, the cable
      // must be gone, even if a later step also needs its ID free.
      if (to !== undefined) keep(add, to);
      const from = left.get(add);
      if (from !== undefined) keep(remove, Math.max(from, host));
    }
    const undone = tx.ops.filter((_, i) => !left.has(i));
    const inverse = undone.map(invert).reverse();
    let next: PatchDocument;
    try {
      next = applyResolvedOps(doc, inverse, options.catalog);
      if (options.catalog) checkBindings(next, options.catalog);
    } catch {
      return { error: dependsOn(tx) };
    }
    const orders = left.size
      ? splitOrders(this.undoStack, tx, left)
      : new Map<Transaction, string[]>();
    const orderBefore = orders.get(tx) ?? tx.carriedOrder;
    if (orderBefore) {
      const visible = new Set(next.ui.order);
      next.ui.order = [...orderBefore.filter(id => visible.delete(id)), ...visible];
    }
    const problem = options.check?.(next);
    if (problem) return { error: dependsOn(tx) };
    // The stack order and a control in it can join different steps. Each
    // step must restore its own order or redo puts the control on top.
    if (left.size || tx.carried?.length || orderBefore) {
      const order = doc.ui.order;
      const last = undone.findLast(op => op.op === 'setUi' && op.field === 'order');
      const replay = last?.op === 'setUi' ? (last.to as string[]) : next.ui.order;
      if (order.length !== replay.length || order.some((id, i) => id !== replay[i])) {
        const restore: ResolvedOp = { op: 'setUi', field: 'order', from: next.ui.order, to: order };
        undone.push(restore);
        inverse.unshift(invert(restore));
      }
    }
    this.undoStack.pop();
    for (const [step, order] of orders) if (step !== tx) step.carriedOrder ??= order;
    tx.ops.forEach((op, i) => {
      const host = left.get(i);
      if (host !== undefined && host >= 0)
        this.carry(this.undoStack[host]!, op, stamps[i]!, txIds(tx));
    });
    const redo = {
      ...tx,
      ops: undone,
      stamps: undone.map(() => next.revision),
      carriedOrder: orderBefore,
    };
    this.redoStack.push(redo);
    this.changes.record(
      inverse,
      {
        revision: next.revision,
        author: authorLabel(options.author ?? PERSON),
        tx: tx.id,
        label: `Undo: ${tx.label}`,
      },
      'undo',
      txIds(tx),
    );
    return { doc: next, tx: redo, kept: [...kept].map(([key, change]) => ({ key, change })) };
  }

  /**
   * An operation an undo left in place because later steps changed the same
   * thing joins the earliest of those steps, so that undoing it takes the
   * operation back too and undoing everything gives back the work before both.
   */
  private carry(host: Transaction, op: ResolvedOp, stamp: number, from: readonly string[]) {
    const ops = [...host.ops, op];
    const all = [...stampsOf(host), stamp];
    const order = ops.map((_, i) => i).sort((a, b) => all[a]! - all[b]!);
    host.ops = order.map(i => ops[i]!);
    host.stamps = order.map(i => all[i]!);
    host.merged = [...new Set([...txIds(host), ...from])];
    host.carried = [...(host.carried ?? []), op];
  }

  redo(
    doc: PatchDocument,
    options: { author?: Author; catalog?: Catalog } | Author = {},
  ): { doc: PatchDocument; tx: Transaction } | null {
    const tx = this.redoStack.at(-1);
    if (!tx) return null;
    const { author = PERSON, catalog } = 'kind' in options ? { author: options } : options;
    const next = applyResolvedOps(doc, tx.ops, catalog);
    this.redoStack.pop();
    this.undoStack.push({ ...tx, stamps: tx.ops.map(() => next.revision) });
    this.changes.record(
      tx.ops,
      {
        revision: next.revision,
        author: authorLabel(author),
        tx: tx.id,
        label: `Redo: ${tx.label}`,
      },
      'redo',
      txIds(tx),
    );
    return { doc: next, tx };
  }

  clear() {
    this.undoStack = [];
    this.redoStack = [];
    this.changes.clear();
  }
}

/** Replay the stack edits in time order, remembering the layers before each
 * change of order. Keep absent layers in the sequence until replay determines
 * which controls are visible. A later undo can bring several of them back. */
function splitOrders(stack: Transaction[], tx: Transaction, left: Map<number, number>) {
  const before = new Map<Transaction, string[]>();
  const first = tx.ops.findIndex(op => op.op === 'setUi' && op.field === 'order');
  const start = tx.ops[first];
  if (start?.op !== 'setUi') return before;
  const revisions = stampsOf(tx);
  const since = revisions[first]!;
  const timeline = stack
    .flatMap(step => {
      const stamps = stampsOf(step);
      return step.ops.flatMap((op, i) => {
        const stamp = stamps[i]!;
        if (stamp < since || op.op !== 'setUi' || op.field !== 'order') return [];
        const owner = step === tx ? stack[left.get(i) ?? -1] : step;
        return [{ to: op.to as string[], stamp, owner }];
      });
    })
    .sort((a, b) => a.stamp - b.stamp);
  let order = tx.carriedOrder ?? (start.from as string[]);
  for (const { to, owner } of timeline) {
    if (owner && !before.has(owner)) before.set(owner, order);
    // A control can survive even when its order edit belongs to the undone step.
    order = [...new Set([...order, ...to])];
    if (owner) {
      const present = new Set(to);
      let i = 0;
      order = order.map(id => (present.has(id) ? to[i++]! : id));
    }
  }
  before.set(tx, order);
  // Undoing a carried removal can bring a layer back without an order edit.
  // Its slot is the one left after undoing the next step that changes the order.
  const restores = new Set<number>();
  for (const [i, host] of left) {
    if (revisions[i]! < since) continue;
    const op = tx.ops[i]!;
    if (
      (op.op === 'removeNode' && op.node.panel) ||
      (op.op === 'setField' && op.field === 'panel' && !op.to) ||
      op.op === 'removeElement'
    )
      restores.add(host);
  }
  for (let i = stack.length - 2; i >= 0; i--) {
    const step = stack[i]!;
    order = before.get(step) ?? order;
    if (restores.has(i)) before.set(step, order);
  }
  return before;
}

/** Which operations in the same request a kept operation needs, even within one commit. */
function prerequisites(
  ops: ResolvedOp[],
  stamps: number[],
  i: number,
  pair: (add: number, remove: number) => void,
): number[] {
  const op = ops[i]!;
  const needed: number[] = [];
  // The same ID can pass between a control and a decoration. Restoring
  // its previous owner has to wait until the replacement is undone.
  if (op.op === 'addNode' || op.op === 'addElement') {
    const id = op.op === 'addNode' ? op.node.id : op.element.id;
    const freed = ops.findLastIndex(
      (edit, j) =>
        j < i &&
        ((edit.op === 'removeNode' && edit.node.id === id) ||
          (edit.op === 'removeElement' && edit.element.id === id)),
    );
    if (freed >= 0) {
      needed.push(freed);
      // A new layer using the old ID enters on top, in its own slot.
      const placement = ops[i - 1];
      if (
        placement?.op === 'setUi' &&
        placement.field === 'order' &&
        (placement.to as string[]).at(-1) === id
      )
        needed.push(i - 1);
    }
  }
  // Glide and spread replace the settings for all inputs together.
  if (op.op === 'setField' && (op.field === 'stepped' || op.field === 'spread')) {
    const prior = ops.findLastIndex(
      (edit, j) =>
        j < i && edit.op === 'setField' && edit.node === op.node && edit.field === op.field,
    );
    return prior < 0 ? [] : [prior];
  }
  if (
    op.op === 'addNode' ||
    op.op === 'removeNode' ||
    op.op === 'removeElement' ||
    op.op === 'addEdge' ||
    (op.op === 'setField' && (op.field === 'xyBindings' || op.field === 'binding'))
  ) {
    // A removal needs earlier edits to the object, including any detached
    // cables, bindings or axes. An addition needs the ports after its own key.
    const keys = keysOf(op);
    const references =
      op.op === 'removeNode' || op.op === 'removeElement' ? [keys[0]!] : keys.slice(1);
    if (!references.length) return needed;
    for (let j = 0; j < i; j++) {
      const prior = ops[j]!;
      if (op.op === 'addEdge' && (prior.op === 'addEdge' || prior.op === 'removeEdge')) {
        // A new cable can reuse a freed id or input. Sharing an output alone is independent.
        if (
          prior.edge.id === op.edge.id ||
          (prior.edge.to.node === op.edge.to.node && prior.edge.to.port === op.edge.to.port)
        )
          needed.push(j);
        continue;
      }
      if (keysOf(prior).some(k => references.some(r => overlaps(k, r)))) needed.push(j);
    }
  }
  if (
    (op.op === 'setField' && op.field === 'ports') ||
    (op.op === 'setConfig' && op.changedInputs)
  ) {
    // Restoring an earlier cable or published control needs its old port.
    // Keep those removals with the declaration, even across request steps.
    const [field, ...ports] = keysOf(op);
    const writes = op.op === 'setField' ? [field, `node:${op.node}/code`] : [field];
    const created = new Map<string, number>();
    ops.forEach((other, j) => {
      if (j === i || (j > i && stamps[i] !== stamps[j])) return;
      if (other.op === 'addEdge' && stamps[i] !== stamps[j]) {
        created.set(other.edge.id, j);
        return;
      }
      if (other.op === 'removeEdge') {
        const add = created.get(other.edge.id);
        created.delete(other.edge.id);
        if (add !== undefined) {
          if (keysOf(other).some(k => ports.includes(k))) pair(add, j);
          return;
        }
      }
      const keys = keysOf(other);
      // Renaming or dropping an input also moves its glide and spread.
      if (
        other.op === 'setField' &&
        other.node === op.node &&
        (other.field === 'stepped' || other.field === 'spread')
      ) {
        const ids = (value: unknown): string[] =>
          Array.isArray(value) ? value : Object.keys(value ?? {});
        for (const port of [...ids(other.from), ...ids(other.to)])
          keys.push(`node:${op.node}/value:${port}`);
      }
      if (
        (j < i && keys.some(k => writes.includes(k))) ||
        (other.op !== 'addNode' && keys.some(k => ports.includes(k)))
      )
        needed.push(j);
    });
  }
  return needed;
}

const stampsOf = (tx: Transaction) => tx.stamps ?? tx.ops.map(() => tx.baseRevision + 1);
const dependsOn = (tx: Transaction) =>
  `“${tx.label}” cannot be undone yet: later changes depend on it. Undo those first.`;

/** What an operation sets that a drag sets again and again (a value, a field, an element field, the look…); null for any other operation. */
export function repeatedTarget(op: ResolvedOp): string | null {
  return op.op === 'setValue'
    ? `v:${op.node}:${op.port}`
    : op.op === 'setField'
      ? `f:${op.node}:${op.field}`
      : op.op === 'setElement'
        ? `e:${op.id}:${op.field}`
        : op.op === 'setUi'
          ? `u:${op.field}`
          : op.op === 'setSize'
            ? 's'
            : null;
}

/** Collapse repeated edits of the same target to first.from → last.to. */
function mergeValueOps(
  ops: ResolvedOp[],
  stamps: number[],
): { ops: ResolvedOp[]; stamps: number[] } {
  const out: ResolvedOp[] = [];
  const outStamps: number[] = [];
  const index = new Map<string, number>();
  ops.forEach((op, i) => {
    const key = repeatedTarget(op);
    if (key && index.has(key)) {
      const at = index.get(key)!;
      out[at] = { ...(out[at] as typeof op), to: (op as { to: unknown }).to } as ResolvedOp;
      outStamps[at] = stamps[i]!;
    } else {
      if (key) index.set(key, out.length);
      out.push(op);
      outStamps.push(stamps[i]!);
    }
  });
  return { ops: out, stamps: outStamps };
}

export interface CommitOptions {
  author?: Author;
  label?: string;
  /** One drag or press: its transactions undo together. */
  gesture?: string;
  /** Steps of one request (see History). */
  group?: string;
  /** Refuse when the work is not at this revision. */
  expectRevision?: number;
  /**
   * The revision of the work the author last read (or one for each part an
   * operation changes). What someone else changed after it cannot be changed by
   * this commit: it fails and says what changed.
   */
  seen?: ReadAt;
  /** How the author reads again what it has not seen of what changed after `seen`: the keys `seen` was asked for (default: read the work again). */
  reread?: (keys: ChangeKey[]) => string;
}
export type CommitResult =
  | {
      ok: true;
      doc: PatchDocument;
      ops: ResolvedOp[];
      created: string[];
      /** The recorded transaction; null when nothing changed. */
      tx: Transaction | null;
    }
  | { ok: false; error: OpError };

/** Change the work: apply the intents as one transaction, check it, and record it. */
export function commit(
  history: History,
  doc: PatchDocument,
  intents: Intent[],
  catalog: Catalog,
  options: CommitOptions = {},
): CommitResult {
  if (options.expectRevision !== undefined && doc.revision !== options.expectRevision)
    return {
      ok: false,
      error: new OpError(
        `The patch changed (revision ${doc.revision}, expected ${options.expectRevision}).`,
        0,
        'stale',
      ),
    };
  let result;
  try {
    result = applyIntents(doc, intents, catalog);
  } catch (error) {
    if (error instanceof OpError) return { ok: false, error };
    throw error;
  }
  if (!result.ops.length) return { ok: true, doc, ops: [], created: result.created, tx: null };
  const author = options.author ?? PERSON;
  if (options.seen !== undefined) {
    const unseen = history.changes.unseen(result.ops, options.seen, authorLabel(author));
    if (unseen.length)
      return {
        ok: false,
        error: new OpError(
          `${unseen
            .slice(0, 6)
            .map(
              ({ key, change }) =>
                `${describeKey(key)} was changed by ${change.author === 'you' ? 'the person' : change.author} (“${change.label}”)`,
            )
            .join('; ')} after you read the work. Nothing was applied.`,
          0,
          'conflict',
          // How to read again what was judged unread, each once.
          options.reread?.([...new Set(unseen.slice(0, 6).map(u => u.at))]) ??
            'Read the work again to see the change, then decide what to do.',
        ),
      };
  }
  const tx: Transaction = {
    id: randomId('tx'),
    author,
    label: options.label ?? describeIntents(intents),
    ops: result.ops,
    at: Date.now(),
    gesture: options.gesture,
    group: options.group,
    baseRevision: doc.revision,
  };
  history.record(tx, result.doc.revision, doc.nodes);
  return { ok: true, doc: result.doc, ops: result.ops, created: result.created, tx };
}

export function describeIntents(intents: Intent[]): string {
  if (intents.length === 1) {
    const i = intents[0]!;
    switch (i.op) {
      case 'setValue':
        return `Set ${i.node}.${i.port}`;
      case 'connect':
        return `Connect ${i.from.node} → ${i.to.node}`;
      case 'addNode':
        return `Add ${i.node.type.split('.').pop()}`;
      case 'removeNode':
        return `Delete ${i.id}`;
      case 'makePart':
        return 'Make a part';
      case 'unpackPart':
        return 'Unpack a part';
      case 'detachPart':
        return 'Own copy of a part';
      case 'addParam':
        return `Show ${i.node}.${i.port} on the part`;
      case 'removeParam':
        return `Hide ${i.id} from the part`;
      case 'updatePart':
        return i.name !== undefined ? 'Rename a part' : 'Describe a part';
      default:
        return i.op;
    }
  }
  return `${intents.length} edits`;
}
