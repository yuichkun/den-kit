// How den-kit writes a key shortcut on its screens (docs/architecture.md, Interfaces: Keys).
// den-kit spells a shortcut in one way, such as 'mod+alt+E'; the host gives the names its
// computer's keyboard uses. The two ways of naming keys are here for hosts to pick from: a
// host picks one, and den-kit's modules use the one they are given, never asking which it is.

/**
 * A shortcut as den-kit spells it: modifiers, then the key, joined by `+`. `mod` is the key
 * shortcuts are held with (⌘ on a Mac, Ctrl elsewhere), as den-kit's key handlers take either;
 * `ctrl`, `alt` and `shift` are those keys. The key is a letter, a sign or a key's name
 * (Space, Enter, Delete).
 */
export type Shortcut = string;

export interface KeyNames {
  /** The shortcut as the person's keyboard names it: 'mod+alt+E' is ⌥⌘E on a Mac, Ctrl+Alt+E elsewhere. */
  name(shortcut: Shortcut): string;
}

type Modifier = 'mod' | 'ctrl' | 'alt' | 'shift';

/** The modifiers and key of a shortcut; the last part is the key, so 'mod++' is mod with +. */
function parts(shortcut: Shortcut): { modifiers: Set<Modifier>; key: string } {
  const split = shortcut.split('+');
  const key = split.pop() || (split.pop(), '+');
  const modifiers = new Set<Modifier>();
  for (const part of split) {
    if (part !== 'mod' && part !== 'ctrl' && part !== 'alt' && part !== 'shift')
      throw new Error(`Unknown modifier in shortcut ${shortcut}`);
    modifiers.add(part);
  }
  return { modifiers, key };
}

/** A Mac's names, in the order macOS menus write them: ⌃⌥⇧⌘ and the key, with nothing between. */
export const macKeys: KeyNames = {
  name(shortcut) {
    const { modifiers, key } = parts(shortcut);
    const signs = { ctrl: '⌃', alt: '⌥', shift: '⇧', mod: '⌘' } as const;
    const order: Modifier[] = ['ctrl', 'alt', 'shift', 'mod'];
    return (
      order
        .filter(m => modifiers.has(m))
        .map(m => signs[m])
        .join('') + key
    );
  },
};

/** Windows' and Linux's names: Ctrl, Alt and Shift, then the key, joined by +; `mod` is Ctrl. */
export const pcKeys: KeyNames = {
  name(shortcut) {
    const { modifiers, key } = parts(shortcut);
    const names: string[] = [];
    if (modifiers.has('mod') || modifiers.has('ctrl')) names.push('Ctrl');
    if (modifiers.has('alt')) names.push('Alt');
    if (modifiers.has('shift')) names.push('Shift');
    return [...names, key].join('+');
  },
};
