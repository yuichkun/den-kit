// The form of a usage record, as den-kit hands it to a host's Consent (consent.ts) and as the
// host sends it on: what happened, when, how long it took, and a few values. A value is true or
// false, a whole number from 0, or one word. No value is text, so a record cannot carry a
// sentence, a name a person typed, or a path. docs/usage-data.md lists every record den-kit makes.

/** A flag; a count, a time in milliseconds, a size in bytes or the `seq` of another record; or a word. */
export type UsageValue = boolean | number | string;

export interface UsageRecord {
  /** Its number in the run, counting up from 0. A run's ID and a `seq` together name one record. */
  seq: number;
  /** When it happened, or began when it took time: milliseconds since 1970 by this device's clock. */
  at: number;
  /** How long it took, in milliseconds. */
  ms?: number;
  name: string;
  /** The random ID of the work it is about. Only usage records carry it: a work and its files do not. */
  work?: string;
  /** The `seq` of the record this one is part of. */
  parent?: number;
  props?: Record<string, UsageValue>;
}

export const USAGE_FORMAT = {
  name: /^[a-z0-9._]{1,48}$/,
  key: /^[a-z0-9_]{1,32}$/,
  word: /^[A-Za-z0-9._:+-]{1,48}$/,
  /** Values in one record, and in what a run says about the app and the device. */
  values: 32,
  /** Records sent together. */
  batch: 200,
  maxSeq: 2 ** 31 - 1,
} as const;

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Whether these are values a record, or a run's description of the app, may hold. */
export function areUsageValues(values: unknown): values is Record<string, UsageValue> {
  if (!isObject(values)) return false;
  const entries = Object.entries(values);
  return (
    entries.length <= USAGE_FORMAT.values &&
    entries.every(
      ([key, value]) =>
        USAGE_FORMAT.key.test(key) &&
        (typeof value === 'boolean' ||
          isCount(value) ||
          (typeof value === 'string' && USAGE_FORMAT.word.test(value))),
    )
  );
}

const RECORD_KEYS = new Set(['seq', 'at', 'ms', 'name', 'work', 'parent', 'props']);

/** Whether a value is a record in this form. A host sends nothing else, also from its own queue. */
export function isUsageRecord(value: unknown): value is UsageRecord {
  return (
    isObject(value) &&
    Object.keys(value).every(key => RECORD_KEYS.has(key)) &&
    isCount(value.seq) &&
    value.seq <= USAGE_FORMAT.maxSeq &&
    isCount(value.at) &&
    (value.ms === undefined || isCount(value.ms)) &&
    typeof value.name === 'string' &&
    USAGE_FORMAT.name.test(value.name) &&
    (value.work === undefined || (typeof value.work === 'string' && UUID.test(value.work))) &&
    (value.parent === undefined || (isCount(value.parent) && value.parent < value.seq)) &&
    (value.props === undefined || areUsageValues(value.props))
  );
}
