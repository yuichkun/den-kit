// What a code editor (codebox, canvas) types into before Apply, and how it stays honest
// about the work while it is open. A draft that nothing was typed into follows the work.
// When the work changes under typed code (the AI, an asset rename, an undo), the editor
// keeps the typing, says so, and applies over the change only when asked
// (principles.md, 3). Closing or replacing typed code that is not applied asks first.
import {
  computed,
  inject,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
  type InjectionKey,
  type Ref,
} from 'vue';

/** The code editors open in this instance of the editor (start.ts). */
export const CODE_DRAFTS: InjectionKey<Set<Ref<boolean>>> = Symbol('code-drafts');

export function useDraftGuard(dirty: Ref<boolean>) {
  const drafts = inject(CODE_DRAFTS, null);
  if (!drafts) return;
  drafts.add(dirty);
  onBeforeUnmount(() => drafts.delete(dirty));
}

/** A question the editor asks before code can be lost. */
export type DraftAsk = 'close' | 'template';

export function useCodeDraft<D>(o: {
  /** The draft the work holds now, as the editor would show it. */
  saved: () => D;
  /** The draft as typed. */
  draft: () => D;
  /** Show a draft in the editor. */
  load: (d: D) => void;
  /** A comparable form of a draft (two drafts that apply the same work are equal). */
  key: (d: D) => string;
  /** Close the editor. */
  close: () => void;
}) {
  const savedKey = computed(() => o.key(o.saved()));
  const draftKey = computed(() => o.key(o.draft()));
  /** The work's draft the typing started from. */
  const base = ref(savedKey.value);
  const typed = computed(() => draftKey.value !== base.value);
  watch(savedKey, now => {
    if (now === draftKey.value || !typed.value) {
      if (now !== draftKey.value) o.load(o.saved());
      base.value = now;
    }
  });
  /** The work changed under typed code. */
  const changed = computed(() => savedKey.value !== base.value);
  /** Typed code that is not in the work. */
  const unapplied = computed(() => draftKey.value !== savedKey.value);
  useDraftGuard(unapplied);
  const ask: Ref<DraftAsk | null> = ref(null);

  /** Show the work's code, dropping the typing. */
  function reload() {
    o.load(o.saved());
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

  return { changed, unapplied, ask, reload, applied, requestClose };
}
