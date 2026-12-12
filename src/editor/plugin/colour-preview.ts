// Resolve palette references for the inspector’s colour swatches.
import { COLOR_TOKENS, type ColorToken, type Look } from '../../work/ui.ts';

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
