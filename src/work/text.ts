// Text people and the AI write into a work (names, labels, notes, descriptions):
// cut to a length without splitting a character, and made whole for the APIs
// that refuse half of one. Lengths count UTF-16 units, as text fields do, so a
// character outside the BMP, such as an emoji, takes two.

/** `text` cut to at most `max` units; a character the cut would split is left out whole. */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/** `text` with each half of a character that has lost its other half (a lone surrogate) as U+FFFD. */
export function wholeText(text: string): string {
  return text.replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    '�',
  );
}
