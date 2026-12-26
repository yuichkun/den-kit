// Find the object that owns a code draft across changes to the work.
import { computed, watch } from 'vue';
import type { Transaction } from '../work/history.ts';
import type { PatchDocument } from '../work/schema.ts';
import { useSession } from './context.ts';

/** An id can be reused, even in the same work. Undo and redo keep the original add operation. */
export function useCodeTarget<T>(id: string, find: (doc: PatchDocument) => T | undefined) {
  const { doc, history } = useSession();
  const work = doc.value.id;
  const target = computed(() => (doc.value.id === work ? find(doc.value) : undefined));
  const added = (step: Transaction) =>
    step.ops.findLast(op =>
      op.op === 'addNode' ? op.node.id === id : op.op === 'addElement' && op.element.id === id,
    );

  // The oldest step can fall off a full history. Its add still counts until another replaces it.
  let oldest = history.entries()[0];
  let earlier: ReturnType<typeof added>;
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
        earlier = added(oldest) ?? earlier;
      oldest = steps[0];
    },
    { flush: 'sync' },
  );

  function addition() {
    const steps = history.entries();
    for (let i = steps.length - 1; i >= 0; i--) {
      const op = added(steps[i]!);
      if (op) return op;
    }
    return earlier;
  }
  const original = addition();
  return computed(() => (target.value && addition() === original ? target.value : undefined));
}
