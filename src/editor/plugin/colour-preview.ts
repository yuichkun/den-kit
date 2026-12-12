// Resolve palette references for the inspector’s colour swatches.
import { COLOR_TOKENS, type ColorToken } from '../../work/ui.ts';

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
