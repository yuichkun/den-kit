// Tab in den-kit's code editors (a codebox's, a canvas's, the Project tab's): the
// indent goes in as typed text, so the field keeps its caret where the indent ends
// and its own undo history (⌘Z takes the indent back, and what was typed before it).
const INDENT = '  ';

/** Indent at the caret of a code field, in place of what is selected, as typing would. */
export function indent(field: HTMLTextAreaElement) {
  field.focus();
  if (document.execCommand('insertText', false, INDENT)) return;
  // A browser that cannot type for us: the indent goes in place, without an undo step of its own.
  field.setRangeText(INDENT, field.selectionStart, field.selectionEnd, 'end');
  field.dispatchEvent(new Event('input', { bubbles: true }));
}
