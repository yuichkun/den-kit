// What a code editor types into before Keep or Apply, and how it stays honest
// about the work while it is open. A draft that nothing was typed into follows the work.
// When the work changes under typed code (the AI, an asset rename, an undo), the editor
// keeps the typing, says so, and applies over the change only when asked
// (principles.md, 3). Closing or replacing typed code that is not applied asks first.
import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';

/** A question the editor asks before code can be lost. */
export type DraftAsk = 'close' | 'template';

interface CodeDraft<D> {
  /** The draft the work holds now, as the editor would show it. */
  saved: () => D;
  /** The draft as typed. */
  draft: () => D;
  /** Show a draft in the editor. */
  load: (d: D) => void;
  /** A comparable form of a draft (two drafts that apply the same work are equal). */
  key: (d: D) => string | undefined;
}

export function useCodeChanges<D>(o: CodeDraft<D>) {
  const savedKey = computed(() => o.key(o.saved()));
  const draftKey = computed(() => o.key(o.draft()));
  /** The work's draft the typing started from. */
  const base = ref(savedKey.value);
  watch([savedKey, draftKey], ([saved, draft], [before]) => {
    // Either side can catch up with the other. Follow an edit only if the editor
    // still shows the version it replaced.
    if (draft === saved) applied();
    else if (draft === before) reload();
  });
  /** The work changed under typed code. */
  const changed = computed(() => savedKey.value !== base.value);
  /** Typed code that is not in the work. */
  const unapplied = computed(() => draftKey.value !== savedKey.value);

  /** Show the work's code, dropping the typing. */
  function reload() {
    o.load(o.saved());
    base.value = savedKey.value;
  }
  /** Mark the draft as applied: call after the commit. */
  function applied() {
    base.value = savedKey.value;
  }
  return { changed, unapplied, reload, applied };
}

/** Only editors in dialogs take Escape and ask about closing. */
export function useCodeDraft<D>(o: CodeDraft<D> & { close: () => void }) {
  const changes = useCodeChanges(o);
  const ask: Ref<DraftAsk | null> = ref(null);
  function requestClose() {
    if (changes.unapplied.value) ask.value = 'close';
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

  return { ...changes, ask, requestClose };
}
