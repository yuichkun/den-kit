// What a code editor (codebox, canvas) types into before Apply, and how it stays honest
// about the work while it is open. A draft that nothing was typed into follows the work.
// When the work changes under typed code (the AI, an asset rename, an undo), the editor
// keeps the typing, says so, and applies over the change only when asked
// (principles.md, 3). Closing or replacing typed code that is not applied asks first.
import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';

/** A question the editor asks before code can be lost. */
export type DraftAsk = 'close' | 'template';

export function useCodeDraft<D>(o: {
  /** What the work holds, absent while the edited object is gone. */
  saved: () => D | undefined;
  /** The draft as typed. */
  draft: () => D;
  /** Show a draft in the editor. */
  load: (d: D) => void;
  /** A comparable form of a draft (two drafts that apply the same work are equal). */
  key: (d: D) => string;
  /** Close the editor. */
  close: () => void;
}) {
  const saved = computed(o.saved);
  const savedKey = computed(() => (saved.value === undefined ? undefined : o.key(saved.value)));
  const draftKey = computed(() => o.key(o.draft()));
  /** The work's draft the typing started from. */
  const base = ref(savedKey.value);
  const typed = computed(() => draftKey.value !== base.value);
  /** The work changed under typed code. */
  const changed = computed(() => savedKey.value !== base.value);
  /** Typed code that is not in the work. */
  const unapplied = computed(() => draftKey.value !== savedKey.value);
  const ask: Ref<DraftAsk | null> = ref(null);
  watch(savedKey, (now, before) => {
    if (now === undefined) {
      // Only a clean editor can leave with its target. Keep the base for undo and redo.
      if (before === draftKey.value) o.close();
      else if (ask.value === 'template') ask.value = null;
    } else if (now === draftKey.value || (before !== undefined && !typed.value)) {
      reload();
    }
  });

  /** The code stays available to copy, and can be applied again if its target returns. */
  function missingNotice(kind: 'codebox' | 'canvas') {
    return ask.value === 'close'
      ? {
          text: `Discard your changes to this ${kind}?`,
          focus: true,
          actions: [
            { id: 'keep', label: 'Keep editing', run: () => (ask.value = null) },
            { id: 'discard', label: 'Discard', run: o.close },
          ],
        }
      : {
          text: `This ${kind} is no longer in the current work. Copy your changes before closing.`,
          focus: false,
          actions: [],
        };
  }

  /** Show the work's code, dropping the typing. */
  function reload() {
    if (saved.value === undefined) return;
    if (savedKey.value !== draftKey.value) o.load(saved.value);
    base.value = savedKey.value;
  }
  /** Mark the draft as applied: call after the commit. */
  function applied() {
    base.value = savedKey.value;
  }
  function requestClose() {
    if (unapplied.value) ask.value = 'close';
    else o.close();
  }
  // Esc anywhere while the editor is open is the editor's: it never closes it past the question.
  function esc(e: KeyboardEvent) {
    if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    e.stopPropagation();
    if (ask.value) ask.value = null;
    else requestClose();
  }
  onMounted(() => window.addEventListener('keydown', esc, true));
  onBeforeUnmount(() => window.removeEventListener('keydown', esc, true));

  return { changed, unapplied, ask, reload, applied, requestClose, missingNotice };
}
