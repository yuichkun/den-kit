// The error every refused edit throws: a code for programs, a message for
// people and the AI, a hint for the AI (it may name ops and their fields), and
// the index of the failing intent.
export class OpError extends Error {
  readonly index: number;
  readonly code: string;
  readonly hint?: string;
  constructor(message: string, index: number, code: string, hint?: string) {
    super(message);
    this.name = 'OpError';
    this.index = index;
    this.code = code;
    this.hint = hint;
  }
}

export function fail(code: string, message: string, hint?: string): never {
  throw new OpError(message, -1, code, hint);
}

/** What a refused edit says to the person who made it by hand: the message, without the hint. */
export const refusalForPeople = (error: { message: string }): string => error.message;
