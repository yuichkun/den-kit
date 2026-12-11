// Error text from a code part or canvas, as shown on the plugin and in its reports.
import { cutText } from '../work/text.ts';

export const SCREEN_ERROR_LIMIT = 1500;

export function missingPartError(part: string, parts: unknown, limit = SCREEN_ERROR_LIMIT): string {
  let message = `No part "${part}" (src/parts/${part}.ts).`;
  if (Array.isArray(parts) && parts.length) {
    message += ' Parts: ';
    for (let i = 0; i < parts.length && message.length < limit; i++) {
      if (i) message += ', ';
      const name: unknown = parts[i];
      if (typeof name === 'string') message += name.slice(0, limit);
    }
    message += '.';
  }
  return cutText(message, limit);
}

export function canvasError(message: unknown, line?: unknown, limit = SCREEN_ERROR_LIMIT) {
  return {
    error: cutText(typeof message === 'string' ? message : 'Canvas error.', limit),
    line: typeof line === 'number' && Number.isSafeInteger(line) && line > 0 ? line : undefined,
  };
}
