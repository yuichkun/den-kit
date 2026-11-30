// The usage records den-kit hands a host (analytics.ts), and the batch a host sends them in:
// one JSON POST for the records of one launch. batchProblem is the whole format: a host checks a
// batch with it before sending, and a receiver before keeping one. Nothing else may be in a
// batch, and a text value is one word, so a batch has no place for anything a person wrote.
// This file imports nothing, so a receiver can use it as it is.

export const USAGE_BATCH_VERSION = 1;
/** The most records in one batch, and the most bytes of its JSON. */
export const MAX_BATCH_RECORDS = 200;
export const MAX_BATCH_BYTES = 256 * 1024;
export const MAX_RECORD_PROPS = 32;

export type UsageValue = number | boolean | string;

/** One thing that happened, or, with `ms`, one that took time. */
export interface UsageRecord {
  /** Its number within the launch, counted from 0 in the order things began. */
  seq: number;
  /** What happened, such as `ai.request`. */
  name: string;
  /** When it happened or began (UTC). */
  at: string;
  /** How long it took, in milliseconds. */
  ms?: number;
  /** A random ID for the work it happened in. */
  work?: string;
  /** The `seq` of the record it is part of: a tool call's is its request. */
  parent?: number;
  /** What else is known about it: numbers, true or false, or one word each. */
  props: Record<string, UsageValue>;
}

/** The den-kit a launch ran in. */
export interface UsageApp {
  version: string;
  /** Such as macOS 26.2. */
  os: string;
  /** The CPU type, such as arm64. */
  arch: string;
  /** The host, such as desktop. */
  host: string;
}

export interface UsageBatch {
  v: typeof USAGE_BATCH_VERSION;
  /** The random ID of the install. */
  install: string;
  /** The random ID of the launch. */
  run: string;
  /** When the batch was sent (UTC). */
  sent_at: string;
  app: UsageApp;
  records: UsageRecord[];
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
export const RECORD_NAME = /^[a-z0-9._]{1,48}$/;
export const PROP_NAME = /^[a-z0-9_]{1,32}$/;
/** A text value: one word of letters, digits and . _ : - */
export const WORD = /^[A-Za-z0-9._:-]{1,48}$/;
const APP: Record<keyof UsageApp, RegExp> = {
  version: /^[A-Za-z0-9._+-]{1,32}$/,
  os: /^[A-Za-z0-9._-]+( [A-Za-z0-9._-]+){0,3}$/,
  arch: /^[A-Za-z0-9_-]{1,16}$/,
  host: /^[a-z0-9_-]{1,16}$/,
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const isTime = (value: unknown) =>
  typeof value === 'string' && TIME.test(value) && Number.isFinite(Date.parse(value));
const isCount = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;
const only = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).find(key => !keys.includes(key));

/** Why a value is not a usage record, or null when it is one. */
export function recordProblem(value: unknown): string | null {
  if (!isObject(value)) return 'a record is not an object';
  const extra = only(value, ['seq', 'name', 'at', 'ms', 'work', 'parent', 'props']);
  if (extra !== undefined) return `a record has "${extra.slice(0, 40)}"`;
  if (!isCount(value.seq)) return 'seq is not a whole number from 0';
  if (typeof value.name !== 'string' || !RECORD_NAME.test(value.name)) return 'name is not a name';
  if (!isTime(value.at)) return 'at is not a time';
  if (value.ms !== undefined && !isCount(value.ms)) return 'ms is not a whole number from 0';
  if (value.parent !== undefined && !isCount(value.parent))
    return 'parent is not a whole number from 0';
  if (value.work !== undefined && (typeof value.work !== 'string' || !UUID.test(value.work)))
    return 'work is not an ID';
  if (!isObject(value.props)) return 'props is not an object';
  const props = Object.entries(value.props);
  if (props.length > MAX_RECORD_PROPS) return 'props has too many values';
  for (const [key, held] of props) {
    if (!PROP_NAME.test(key)) return 'props has a key that is not a name';
    const fits =
      typeof held === 'boolean' ||
      (typeof held === 'number' && Number.isFinite(held)) ||
      (typeof held === 'string' && WORD.test(held));
    if (!fits) return `${key} is not a number, true or false, or one word`;
  }
  return null;
}

/** Why a value is not a batch of usage records, or null when it is one (its size in bytes is the sender's and the receiver's to check). */
export function batchProblem(value: unknown): string | null {
  if (!isObject(value)) return 'the batch is not an object';
  const extra = only(value, ['v', 'install', 'run', 'sent_at', 'app', 'records']);
  if (extra !== undefined) return `the batch has "${extra.slice(0, 40)}"`;
  if (value.v !== USAGE_BATCH_VERSION) return 'v is not a version this code reads';
  if (typeof value.install !== 'string' || !UUID.test(value.install)) return 'install is not an ID';
  if (typeof value.run !== 'string' || !UUID.test(value.run)) return 'run is not an ID';
  if (!isTime(value.sent_at)) return 'sent_at is not a time';
  const app = appProblem(value.app);
  if (app) return app;
  if (!Array.isArray(value.records)) return 'records is not a list';
  if (!value.records.length || value.records.length > MAX_BATCH_RECORDS)
    return `records does not hold 1 to ${MAX_BATCH_RECORDS} records`;
  for (const record of value.records) {
    const problem = recordProblem(record);
    if (problem) return problem;
  }
  return null;
}

/** Why a value does not say which den-kit a launch ran in, or null when it does. */
export function appProblem(value: unknown): string | null {
  if (!isObject(value)) return 'app is not an object';
  const keys = Object.keys(APP) as Array<keyof UsageApp>;
  const extra = only(value, keys);
  if (extra !== undefined) return `app has "${extra.slice(0, 40)}"`;
  for (const key of keys) {
    const held = value[key];
    if (typeof held !== 'string' || held.length > 48 || !APP[key].test(held))
      return `app.${key} is not as expected`;
  }
  return null;
}
