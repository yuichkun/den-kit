// A part of a host that the host may lack (index.ts, Absent): making what stands in its place, and telling
// the two apart. Hosts use these; in src only availability.ts reads such a part.
import type { Absent, Says } from './index.ts';

/** In place of a part: what the host says about lacking it, or nothing. */
export function absent(says: Says | null = null): Absent {
  return { absent: says };
}

export function isAbsent(given: object): given is Absent {
  return 'absent' in given;
}

/** The part, or null where the host does not have it. */
export function part<T extends object>(given: T | Absent | undefined): T | null {
  return given && !isAbsent(given) ? given : null;
}
