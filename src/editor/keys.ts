// Who hears a key. A dialog open over the views (Settings) holds every key:
// it hears each one first, and nothing behind it does.
// Who gets Enter. Enter from anywhere outside a text field jumps to the AI
// prompt, but a view can claim it first: Enter on a selected text opens it for
// typing, on a canvas opens its code. The AI panel hears keys before
// everything else, so it offers Enter to the claims before jumping.
// A key pressed while an input method is composing (Japanese input) belongs
// to the input method, so den-kit's own fields leave it alone.
type Claim = (e: KeyboardEvent) => boolean;

/** An input method is composing: Esc cancels the conversion and Enter confirms it, so the key is not den-kit's. */
export const composing = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229;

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

// The dialog that holds the keys. It hears each key before any other listener,
// whenever that listener was added: this one is added as den-kit's page loads.
let holder: ((e: KeyboardEvent) => void) | null = null;
if (typeof window !== 'undefined')
  window.addEventListener(
    'keydown',
    e => {
      if (!holder) return;
      e.stopImmediatePropagation();
      holder(e);
    },
    true,
  );

/** Give every key to `handler`, a dialog open over the views, and to nothing behind it, until the release. */
export function holdKeys(handler: (e: KeyboardEvent) => void): () => void {
  holder = handler;
  return () => {
    if (holder === handler) holder = null;
  };
}

/** The start screen is open and has the keys: a listener that hears them before it leaves them alone. */
export const startScreenOpen = () => !!document.querySelector('[data-testid=start-screen]');

/** A code editor (a canvas's, a codebox's) is open over the views: they leave the keys alone until it closes. */
export const codeEditorOpen = () =>
  !!document.querySelector('[data-testid=canvas-editor], [data-testid=codebox-editor]');
