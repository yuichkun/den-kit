// Who hears a key. A dialog open over the views holds every key
// except the shortcut that stops sound.
// Who gets Enter. Enter outside an editing field jumps to the AI
// prompt, but a view can claim it first: Enter on a selected text opens it for
// typing, on a canvas opens its code. The AI panel hears keys before
// everything else, so it offers Enter to the claims before jumping.
// A key pressed while an input method is composing (Japanese input) belongs
// to the input method, so den-kit's own fields leave it alone.
import { stopsSound } from '../screen/computer-keys.ts';

type Claim = (e: KeyboardEvent) => boolean;

/** Follow the layout's A–Z. Keep the physical key for other scripts and for symbols or dead keys from Option. */
export const shortcutCode = (e: KeyboardEvent) =>
  /^[a-z]$/i.test(e.key) ? `Key${e.key.toUpperCase()}` : e.code;

/** An input method is composing: Esc cancels the conversion and Enter confirms it, so the key is not den-kit's. */
export const composing = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229;

/** Asset and tab controls handle their own keys, including Enter and Escape in capture listeners. */
export const sidebarTools = (e: KeyboardEvent) =>
  e.target instanceof Element && !!e.target.closest('[data-sidebar-tools]');

const ARROWS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];

/** Tab and the arrows belong to the focused inspector control. */
export const inspectorNavigation = (e: KeyboardEvent) =>
  (e.key === 'Tab' || ARROWS.includes(e.key)) &&
  e.target instanceof Element &&
  !!e.target.closest('[data-testid=inspector], [data-testid=plugin-inspector]');

const claims = new Set<Claim>();

/** Take Enter when `claim` says so (it acts and returns true); returns the release. */
export function claimEnter(claim: Claim): () => void {
  claims.add(claim);
  return () => {
    claims.delete(claim);
  };
}

/** Offer Enter to the views; true when one of them took it. */
export function offerEnter(e: KeyboardEvent): boolean {
  for (const claim of claims) if (claim(e)) return true;
  return false;
}

// The dialogs that hold the keys: the last one is over the others and gets them. It hears each key
// before any other listener, whenever that listener was added: this one is added as den-kit's page loads.
const holders: ((e: KeyboardEvent) => void)[] = [];
if (typeof window !== 'undefined')
  window.addEventListener(
    'keydown',
    e => {
      const holder = holders.at(-1);
      if (!holder || stopsSound(e)) return;
      e.stopImmediatePropagation();
      holder(e);
    },
    true,
  );

/** Give the dialog its keys until the release; the dialog under it, if any, gets them back then. */
export function holdKeys(handler: (e: KeyboardEvent) => void): () => void {
  holders.push(handler);
  return () => {
    const at = holders.lastIndexOf(handler);
    if (at >= 0) holders.splice(at, 1);
  };
}

/** The start screen is open and has the keys: a listener that hears them before it leaves them alone. */
export const startScreenOpen = () => !!document.querySelector('[data-testid=start-screen]');

/** A modal dialog is open over the views and has the keys, the pen's included. */
export const dialogOpen = () => !!document.querySelector('[aria-modal=true]');

/** A code editor (a canvas's, a codebox's) is open over the views: they leave the keys alone until it closes. */
export const codeEditorOpen = () =>
  !!document.querySelector('[data-testid=canvas-editor], [data-testid=codebox-editor]');

// The keys the pen holds back. While the pen is in hand it only draws, as a click
// on the patch or the plugin only draws: the keys that edit them (or open what
// adds to them) reach neither view. Match letters with shortcutCode like the
// views, brackets either way and navigation by key so the keypad counts too.
// A modifier field: undefined means either way.
type Chord = { code?: string; key?: string; mod?: boolean; shift?: boolean; alt?: boolean };
const PEN_HOLDS: Chord[] = [
  ...['Backspace', 'Delete', 'Tab', ...ARROWS].map(key => ({ key, mod: false })),
  { key: ' ', shift: true }, // add a module / a control
  ...['KeyA', 'KeyC', 'KeyV', 'KeyD', 'KeyG'].map(code => ({ code, mod: true })),
  { code: 'BracketLeft', key: '[', mod: true },
  { code: 'BracketRight', key: ']', mod: true },
  ...['KeyL', 'KeyH'].map(code => ({ code, mod: true, shift: true })), // lock, hide
  { code: 'KeyH', mod: true, alt: true }, // distribute
  ...['KeyA', 'KeyD', 'KeyW', 'KeyS', 'KeyH', 'KeyV'].map(code => ({
    code,
    mod: false,
    alt: true,
  })), // align
];

/** The pen is in hand and holds `e` back from the views (see PEN_HOLDS). */
export function heldByPen(e: KeyboardEvent): boolean {
  const mod = e.metaKey || e.ctrlKey;
  const code = shortcutCode(e);
  return PEN_HOLDS.some(
    c =>
      ((c.code !== undefined && c.code === code) || (c.key !== undefined && c.key === e.key)) &&
      (c.mod === undefined || c.mod === mod) &&
      (c.shift === undefined || c.shift === e.shiftKey) &&
      (c.alt === undefined || c.alt === e.altKey),
  );
}
