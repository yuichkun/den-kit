// Find the object that owns a code draft across changes to the work.
import { computed } from 'vue';
import type { PatchDocument } from '../work/schema.ts';
import { useSession } from './context.ts';

/** An id can be reused, even in the same work. Undo and redo keep the original add operation. */
export function useCodeTarget<T>(id: string, find: (doc: PatchDocument) => T | undefined) {
  const { doc, history } = useSession();
  const work = doc.value.id;
  const target = computed(() => (doc.value.id === work ? find(doc.value) : undefined));
  function addition() {
    const steps = history.entries();
    for (let i = steps.length - 1; i >= 0; i--) {
      const added = steps[i]!.ops.findLast(op =>
        op.op === 'addNode' ? op.node.id === id : op.op === 'addElement' && op.element.id === id,
      );
      if (added) return added;
    }
  }
  const original = addition();
  return computed(() => {
    if (!target.value) return;
    const current = addition();
    if (current === original) return target.value;
    // The original add may have aged out of history without being undone.
    if (!current && original && !history.redoEntries().some(tx => tx.ops.includes(original)))
      return target.value;
  });
}
