// Drafts for editable inspector fields.
import { computed, ref, watch, type ObjectDirective } from 'vue';
import { composing } from './keys.ts';

type Field = HTMLInputElement | HTMLTextAreaElement;
type Saved = readonly [owner: string, value: unknown];
const saved = new WeakMap<Field, { owner: string; text: string }>();

/**
 * Leave typing to the browser (including a partial number such as "1e"). Only a change
 * of owner or of the value the work shows replaces it. Esc restores that value before
 * App blurs the field. A change event for the restored value has nothing to save.
 */
function show(field: Field, [owner, value]: Saved) {
  field.value = String(value ?? '');
  saved.set(field, { owner, text: field.value });
}
export const vDraft: ObjectDirective<Field, Saved> = {
  beforeMount(field, { value }) {
    show(field, value);
    field.addEventListener('keydown', e => {
      if (e instanceof KeyboardEvent && e.key === 'Escape' && !composing(e))
        field.value = saved.get(field)!.text;
    });
    field.addEventListener(
      'change',
      e => {
        if (field.value === saved.get(field)!.text) e.stopImmediatePropagation();
      },
      true,
    );
  },
  updated(field, { value, oldValue }) {
    if (value[0] !== oldValue?.[0] || value[1] !== oldValue?.[1]) show(field, value);
  },
};

/** A press on the empty patch can clear the selection before change arrives. */
export function typed(e: Event) {
  const field = e.target as Field;
  return { for: saved.get(field)!.owner, text: field.value };
}

/** Fields with a live preview (colour, highlighted code) or step keys need a reactive draft. */
export function draftText(shown: () => string, owner: () => string | undefined = () => undefined) {
  const text = ref(shown());
  const changed = computed(() => text.value !== shown());
  watch([shown, owner], ([value]) => {
    text.value = value;
  });
  function cancel(e: KeyboardEvent) {
    if (composing(e)) return;
    text.value = shown();
    (e.target as Field).value = text.value;
  }
  return { text, cancel, changed };
}
