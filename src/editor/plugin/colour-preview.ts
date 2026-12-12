// Follow the same palette references for the inspector's swatches and its preview.
import { COLOR_TOKENS, colorCycle, tokenVar, type ColorToken, type Look } from '../../work/ui.ts';

export function resolveColour(
  color: string | undefined,
  tokens: Partial<Record<ColorToken, string>>,
) {
  for (let i = 0; color && i < COLOR_TOKENS.length; i++) {
    const next = tokens[color as ColorToken];
    if (!next) break;
    color = next;
  }
  return color;
}

/** A single opaque fill can repeat the base swatch. Editing that swatch replaces both. */
export function backgroundLayers({ background: layers = [], tokens }: Look) {
  const [first] = layers;
  if (
    layers.length === 1 &&
    first?.kind === 'color' &&
    first.opacity === undefined &&
    first.blend === undefined &&
    (first.color === 'bg' || (first.color === tokens.bg && /^#[\da-f]{6}$/i.test(first.color)))
  )
    return [];
  return layers;
}

export interface ColourPreview {
  token: ColorToken;
  ink: string;
}

/** The swatch normalises CSS colours to hex. Pick a contrasting ink if the
 * work already uses the editor's selection colour or a nearby shade. */
export function previewInk(row: HTMLElement) {
  const swatch = row.querySelector<HTMLInputElement>('input[type=color]')?.value;
  const style = getComputedStyle(row);
  const selection = style.getPropertyValue('--selection').trim();
  const channel = (hex: string, start: number) => parseInt(hex.slice(start, start + 2), 16);
  if (swatch && [1, 3, 5].every(i => Math.abs(channel(selection, i) - channel(swatch, i)) < 64))
    return style.getPropertyValue('--text-on-ink').trim();
  return selection;
}

/** A palette reference is resolved where it is declared. Override its aliases too,
 * leaving each control's own declarations free to override the inherited colours. */
export function colourPreview(look: Look, { token, ink }: ColourPreview) {
  const vars: Record<string, string> = {};
  for (const t of COLOR_TOKENS) {
    if (colorCycle(look.tokens, token, t)) vars[tokenVar(t)] = ink;
  }
  return vars;
}
