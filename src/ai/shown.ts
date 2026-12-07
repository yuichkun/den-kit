// What a tool's text showed the AI of the work. A tool that reads the work marks
// where in its text each part of the work is shown in full, by change key
// (src/work/changes.ts); when the text is too long and cut, only the parts shown
// before the cut count as read. The AI's later edits are checked against when it
// last read each part they touch (src/ai/llm-workspace.ts).
import type { ChangeKey } from '../work/changes.ts';

/** Where a tool's text has shown something whole: everything up to `end` is needed. */
export interface Mark {
  end: number;
  covers(key: ChangeKey): boolean;
}
/** A line of a tool's text, and what it shows whole (with the lines before it). */
export interface Line {
  text: string;
  covers?: (key: ChangeKey) => boolean;
}

/** How much of a tool's text the model gets. */
export const MAX_TEXT = 24000;

/** Lines as one text, with a mark at the end of each line that shows something. */
export function joinLines(lines: readonly Line[]): { full: string; marks: Mark[] } {
  const marks: Mark[] = [];
  let full = '';
  lines.forEach((line, i) => {
    full += (i ? '\n' : '') + line.text;
    if (line.covers) marks.push({ end: full.length, covers: line.covers });
  });
  return { full, marks };
}

/** The text the model gets (cut when it is too long), and what of the work it shows whole. */
export function shown(
  full: string,
  marks: readonly Mark[],
  limit = MAX_TEXT,
): { text: string; covers(key: ChangeKey): boolean } {
  const cut = full.length > limit;
  const kept = cut ? limit - 30 : full.length;
  const whole = marks.filter(m => m.end <= kept);
  return {
    text: cut ? `${full.slice(0, kept)}\n… (cut, ${full.length} chars)` : full,
    covers: key => whole.some(m => m.covers(key)),
  };
}

/** The key, or one inside it ("node:osc1" covers "node:osc1/value:freq"). */
export const within = (key: ChangeKey, of: ChangeKey) => key === of || key.startsWith(`${of}/`);
/** What a key names inside its head ("value:freq" for "node:osc1/value:freq"; "" for "node:osc1"). */
export const fieldOf = (key: ChangeKey) => key.split('/').slice(1).join('/');
