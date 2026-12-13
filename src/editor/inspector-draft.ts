// Drafts for editable inspector fields.
import { watch } from 'vue';
/**
 * Text typed in a field, kept with the module or part it was typed for: a press on the
 * empty patch empties the selection before the field's change arrives, and the change saves it
 * there. Esc drops it, and the field shows what the work has again. So does a change of the
 * work to what the field shows (the AI's, an undo), which never leaves text the person no
 * longer sees to be saved over it.
 */
export function typed() {
  let draft: { for: string; text: string } | null = null;
  return {
    input(id: string, e: Event) {
      draft = { for: id, text: (e.target as HTMLInputElement | HTMLTextAreaElement).value };
    },
    take() {
      const d = draft;
      draft = null;
      return d;
    },
    drop(id: string) {
      if (draft?.for === id) draft = null;
    },
  };
}
/** Drops what was typed for a module or part when the work changes what its field shows (`shows`: its id and the text). */
export function dropWhenChanged(
  field: ReturnType<typeof typed>,
  shows: () => readonly [id: string | undefined, text: string | undefined],
) {
  watch(shows, ([id, text], [was, wasText]) => {
    // Another module or part in the field is not a change of the work: the text stays for the one it was typed for.
    if (id !== undefined && id === was && text !== wasText) field.drop(id);
  });
}
