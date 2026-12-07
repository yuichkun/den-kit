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

/** The start screen is open and has the keys: a listener that hears them before it leaves them alone. */
export const startScreenOpen = () => !!document.querySelector('[data-testid=start-screen]');

/** A code editor (a canvas's, a codebox's) is open over the views: they leave the keys alone until it closes. */
export const codeEditorOpen = () =>
  !!document.querySelector('[data-testid=canvas-editor], [data-testid=codebox-editor]');
