// `v-labelled` on a row of a panel ties the row's label to its fields:
// `<div v-labelled class="row"><label>Name</label><input /></div>`. The row's first <label> that
// holds no field of its own names every field in the row (input, select, textarea) that has no
// name yet, so assistive technology reads each field by its label. A field with its own
// `aria-label`, or inside a <label> of its own, keeps that name. Fields a child component adds or
// swaps later are named too.
import type { Directive } from 'vue';

const FIELDS = 'input:not([type=hidden]), select, textarea';
let next = 0;
const watching = new WeakMap<HTMLElement, MutationObserver>();

function tie(row: HTMLElement) {
  const label =
    row.querySelector<HTMLLabelElement>(':scope > .help-label > label') ??
    [...row.children].find(
      (el): el is HTMLLabelElement => el instanceof HTMLLabelElement && !el.querySelector(FIELDS),
    );
  if (!label) return;
  if (!label.id) label.id = `dk-label-${++next}`;
  for (const field of row.querySelectorAll<HTMLElement>(FIELDS)) {
    if (field.hasAttribute('aria-label') || field.closest('label')) continue;
    if (field.getAttribute('aria-labelledby') !== label.id)
      field.setAttribute('aria-labelledby', label.id);
  }
}

export const vLabelled: Directive<HTMLElement> = {
  mounted(row) {
    tie(row);
    const observer = new MutationObserver(() => tie(row));
    observer.observe(row, { childList: true, subtree: true });
    watching.set(row, observer);
  },
  updated: tie,
  unmounted(row) {
    watching.get(row)?.disconnect();
    watching.delete(row);
  },
};
