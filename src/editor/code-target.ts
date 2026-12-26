// Find the object that owns a code draft across changes to the work.
import { computed, watch } from 'vue';
import type { Transaction } from '../work/history.ts';
import type { ResolvedOp } from '../work/ops.ts';
import type { PatchDocument } from '../work/schema.ts';
import { useSession } from './context.ts';

/** An id can be reused, even in the same work. Undo and redo keep the original add operation. */
export function useCodeTarget<T>(id: string, find: (doc: PatchDocument) => T | undefined) {
  const { doc, history } = useSession();
  const work = doc.value.id;
  const target = computed(() => (doc.value.id === work ? find(doc.value) : undefined));
  // An AI request can move to the top of Undo without moving the revision of its add.
  // Redo gives its operations one revision, so the last matching add wins a tie.
  type Addition = { op: ResolvedOp; revision: number } | undefined;
  function latest(add: Addition, step: Transaction): Addition {
    for (let i = 0; i < step.ops.length; i++) {
      const op = step.ops[i]!;
      if (op.op !== 'addNode' && op.op !== 'addElement') continue;
      if ((op.op === 'addNode' ? op.node.id : op.element.id) !== id) continue;
      const revision = step.stamps?.[i] ?? step.baseRevision + 1;
      if (!add || revision >= add.revision) add = { op, revision };
    }
    return add;
  }

  // The oldest step can fall off a full history. Its add still counts until another replaces it.
  let oldest = history.entries()[0];
  let earlier: Addition;
  watch(
    doc,
    () => {
      const steps = history.entries();
      if (
        oldest &&
        oldest !== steps[0] &&
        steps.length === history.limit &&
        !steps.includes(oldest)
      )
        earlier = latest(earlier, oldest);
      oldest = steps[0];
    },
    { flush: 'sync' },
  );

  const addition = () => history.entries().reduce<Addition>(latest, earlier)?.op;
  const original = addition();
  return computed(() => (target.value && addition() === original ? target.value : undefined));
}
