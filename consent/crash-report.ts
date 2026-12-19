// What a crash report holds, the same in every host that sends them (desktop/crash-reports.ts,
// web/crash-reports.ts). Sentry's SDK takes the errors nobody caught; this file says which of its
// parts are kept, what it collects beyond the error (nothing), what is taken out of each report
// before it goes, and how a host keeps anything from going while the person does not allow crash
// reports. docs/usage-data.md tells people what a report holds.
import type { BrowserOptions, Event } from '@sentry/browser';

/** What Sentry collects beyond the error itself: nothing. */
export const DATA_COLLECTION = {
  userInfo: false, // no user, and no IP address taken from where a report came from
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 0,
} satisfies NonNullable<BrowserOptions['dataCollection']>;

/**
 * The parts of Sentry's SDK kept in a page: the errors nobody caught, with their causes, and each only
 * once. What records what the person did before, the page's address, the language, the time zone and
 * each visit stays out, and so does what would wrap the page's own timers and listeners.
 */
export const PAGE_INTEGRATIONS: ReadonlySet<string> = new Set([
  'EventFilters',
  'GlobalHandlers',
  'LinkedErrors',
  'Dedupe',
]);

/** How Sentry's SDK sends what it made. */
export type Transport = ReturnType<NonNullable<BrowserOptions['transport']>>;

/** A transport that sends only while `allowed()`; what it does not send is dropped, not kept. */
export function gate<O>(
  make: (options: O) => Transport,
  allowed: () => boolean,
): (options: O) => Transport {
  return options => {
    const transport = make(options);
    return {
      send: envelope => (allowed() ? transport.send(envelope) : Promise.resolve({})),
      flush: timeout => transport.flush(timeout),
    };
  };
}

/** The release a report names, and the one a build uploads its source maps for (scripts/sentry-sourcemaps.ts). */
export const crashRelease = (version: string) => `den-kit@${version}`;

/** A text to take out of every report, and what stands in its place. */
export type Redaction = readonly [text: string, replacement: string];

/** The most of an error's message that a report keeps: a longer one may quote what the person made. */
export const MESSAGE_LIMIT = 500;

function redact(value: unknown, redactions: readonly Redaction[]): unknown {
  if (typeof value === 'string')
    return redactions.reduce((text, [from, to]) => text.split(from).join(to), value);
  if (Array.isArray(value)) return value.map(item => redact(item, redactions));
  if (value && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    for (const key of Object.keys(object)) object[key] = redact(object[key], redactions);
  }
  return value;
}

const cut = (text: string) =>
  text.length > MESSAGE_LIMIT ? text.slice(0, MESSAGE_LIMIT) + '…' : text;

/** A report without what reading it does not need, with each redaction made in every text and long messages cut. */
export function scrub<E extends Event>(event: E, redactions: readonly Redaction[]): E {
  delete event.server_name;
  delete event.user;
  delete event.request;
  delete event.breadcrumbs;
  delete event.extra;
  delete event.contexts?.culture;
  delete event.contexts?.device?.boot_time;
  // A text of a few characters, such as the root folder, is neither a key nor a person's folder, and
  // taking it out would garble the report.
  redact(
    event,
    redactions.filter(([from]) => from.length >= 4),
  );
  if (typeof event.message === 'string') event.message = cut(event.message);
  for (const error of event.exception?.values ?? [])
    if (typeof error.value === 'string') error.value = cut(error.value);
  return event;
}
