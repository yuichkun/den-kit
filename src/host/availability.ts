// What den-kit can do where it runs, in one table. A feature that is not there everywhere names what it needs
// (FEATURES), and each need says how it is met and what is said when it is not (NEEDS). Whoever offers a
// feature asks `availability` and gets what its needs give, or what to show in the feature's place; nothing
// else in src looks at whether a host has a part. A feature that needs nothing is not listed: it is always
// there.
import type { AI, AIAccess } from './ai.ts';
import type {
  Absent,
  Account,
  Fetch,
  Host,
  HostAudio,
  Lifecycle,
  Sandbox,
  Says,
  ScreenCapture,
} from './index.ts';
import type { PodFactory } from './workspace.ts';
import { absent, isAbsent, part } from './part.ts';

/** What the needs are checked against. There is no host in unit tests and stories. */
export interface Environment {
  readonly host: Host | null;
}

/** In place of what a need gives, with something said. */
interface Worded extends Absent {
  readonly absent: Says;
}

/** The part as the host gives it: where the host says nothing about lacking it, den-kit shows nothing. */
const asGiven = <T extends object>(given: T | Absent | undefined): T | Absent => given ?? absent();

/** The part, or what is said in its place: the host's words, and den-kit's own where there are none. */
function orSays<T extends object>(given: T | Absent | undefined, says: Says): T | Worded {
  if (!given) return { absent: says };
  return isAbsent(given) ? { absent: given.absent ?? says } : given;
}

const NEEDS = {
  ai: (env): AI | Absent => asGiven(env.host?.ai),
  aiAccess: (env): AIAccess | Absent => asGiven(part(env.host?.ai)?.access),
  screenCapture: (env): ScreenCapture | Worded =>
    orSays(part(env.host?.ai)?.screenCapture, {
      reason: 'den-kit cannot take pictures of its screen here.',
    }),
  account: (env): Account | Absent => asGiven(env.host?.account),
  workspace: (env): PodFactory | Worded =>
    orSays(env.host?.workspace, { reason: 'den-kit has no code tools here.' }),
  sandbox: (env): Sandbox | Worded =>
    orSays(env.host?.sandbox, { reason: 'this den-kit cannot keep code parts apart from it' }),
  fetch: (env): Fetch | Worded =>
    orSays(env.host?.fetch, { reason: 'den-kit cannot fetch files here.' }),
  hostAudio: (env): HostAudio | Absent => asGiven(env.host?.audio),
  lifecycle: (env): Lifecycle | Absent => asGiven(env.host?.lifecycle),
} satisfies Record<string, (env: Environment) => object>;

export type Need = keyof typeof NEEDS;

const FEATURES = {
  /** Making music with the AI. */
  ai: ['ai'],
  /** Connecting and choosing the ways the AI is reached. */
  aiConnections: ['aiAccess'],
  /** Letting the AI see den-kit as the person sees it. */
  screenForAI: ['screenCapture'],
  /** Signing in, and sharing a work with a link. */
  account: ['account'],
  /** Running the work's files as a web project: the Code view's tools, and what builds code parts. */
  codeTools: ['workspace'],
  /** Showing code parts live, apart from den-kit. */
  codeParts: ['sandbox'],
  /** Bringing a file in from a URL. */
  importFromUrl: ['fetch'],
  /** den-kit's sound inside the host's own audio. */
  soundInHost: ['hostAudio'],
  /** The app around den-kit: its updates, and what its menu asks of den-kit. */
  app: ['lifecycle'],
} as const satisfies Record<string, readonly Need[]>;

export type Feature = keyof typeof FEATURES;

type NeedOf<F extends Feature> = (typeof FEATURES)[F][number];
type Check<N extends Need> = ReturnType<(typeof NEEDS)[N]>;
/** The needs that can be unmet with nothing said. */
type Silent<N extends Need> = N extends Need
  ? null extends Extract<Check<N>, Absent>['absent']
    ? N
    : never
  : never;

/**
 * Whether a feature is there. Available comes with what each of its needs gives, under the need's name.
 * Unavailable is a feature den-kit shows as out of reach, with what to say. Absent is one den-kit shows
 * nothing of; only a feature with a need that can go unmet with nothing said can be absent.
 */
export type Availability<F extends Feature> =
  | ({ readonly is: 'available' } & { readonly [N in NeedOf<F>]: Exclude<Check<N>, Absent> })
  | { readonly is: 'unavailable'; readonly says: Says }
  | ([Silent<NeedOf<F>>] extends [never] ? never : { readonly is: 'absent' });

export function availability<F extends Feature>(feature: F, env: Environment): Availability<F> {
  const met: Record<string, unknown> = { is: 'available' };
  for (const need of FEATURES[feature] as readonly Need[]) {
    const check = NEEDS[need](env);
    if (isAbsent(check))
      return (
        check.absent ? { is: 'unavailable', says: check.absent } : { is: 'absent' }
      ) as Availability<F>;
    met[need] = check;
  }
  return met as Availability<F>;
}
