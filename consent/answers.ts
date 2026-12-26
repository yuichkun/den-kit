// What a device keeps about the person's answer to den-kit's question about data
// (src/host/consent.ts), and how it changes: with an answer given here, with a sign-in and
// the answer the person's account has, and with a sign-out. No function here reads or
// writes anything: page.ts keeps the record in the host's storage and talks to the account
// service, and the desktop app's main process reads the record to know whether crash
// reports are on.
//
// The answer in force is the account's while the person is signed in and the account has
// one, and the device's own otherwise. Usage data is sent under a random install ID that
// exists only while the answer in force allows usage data. The ID is made anew each time
// that starts, and at a sign-out, so that what a device sends after it is not linked to the
// account.
import {
  CONSENT_VERSION,
  DATA_KINDS,
  type ConsentState,
  type DataChoice,
  type DataKind,
  type UsageBegan,
} from '../src/host/consent.ts';
import { UUID } from '../src/host/usage.ts';

/** The record of the host's storage that holds a Kept. */
export const CONSENT_KEY = 'den-kit:consent';

/** An answer, and the version of the question it answers. */
export interface Answer extends DataChoice {
  version: number;
}

/** What a device knows of the signed-in person's answer at the account service. */
export type OfAccount =
  /** Not read yet, or the account has no answer to the question den-kit asks now. */
  | { is: 'unknown' }
  /** As the service has it, or an edit of that answer still to send. Only the service dates an answer. */
  | ({
      answer: Answer;
      updatedAt: number | null;
      /** The service had no answer and this device supplied its own. */
      fromDevice?: true;
    } & (
      | { is: 'read' }
      | {
          is: 'unsent';
          /** A Settings edit is a patch. Absent for a complete answer. */
          edited?: DataKind[];
          /** Switches the person turned off, even if another device has already done so. */
          turnedOff?: DataKind[];
          attempt?: { id: string; answer: Answer; superseded?: true };
        }
    ));

/** The install whose records a device sends. */
export interface Install {
  id: string;
  /** How it came to send usage data, until its first run has said so. */
  began: UsageBegan | null;
  /** The month it began in, such as 2026-12 (UTC), and how many runs it has had. */
  month: string;
  runs: number;
}

/** Records let go unsent: too many or too old ones waited, the receiver refused them, or it had stopped their names. */
export interface Lost {
  dropped: number;
  invalid: number;
  off: number;
}

export interface Kept {
  /** The answer given on this device. */
  device: Answer | null;
  /** While the person is signed in, as last seen: their account's answer. Null while they are signed out. */
  account: OfAccount | null;
  /** The service's opaque comparison value for this account on this device. */
  accountScope?: string;
  /** Local opt-outs from a pending answer whose account could not be identified.
   * Only the person's own edit can lift one. No account response can do so. */
  heldOff?: DataKind[];
  /** The install usage data is sent as. Set while the answer in force allows usage data, and only then. */
  install: Install | null;
  /** Every install ID this device has sent records as and has not asked to have deleted. */
  used: string[];
  /** Install IDs whose records the receiver is still to delete. */
  forgetting: string[];
  /** What the account's answer turned on here that the person has not been told of. */
  untold: DataKind[];
  /** The person has not yet seen that the account could not confirm a change. */
  unconfirmed: boolean;
  /** The record names the receiver has stopped; `*` when it has stopped all. */
  off: string[] | '*';
  /** Records let go unsent since the last run began. */
  lost: Lost;
}

export interface Env {
  uuid(): string;
  now(): number;
}

export const nothingKept = (): Kept => ({
  device: null,
  account: null,
  install: null,
  used: [],
  forgetting: [],
  untold: [],
  unconfirmed: false,
  off: [],
  lost: { dropped: 0, invalid: 0, off: 0 },
});

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const ids = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((id): id is string => typeof id === 'string' && UUID.test(id))
    : [];
const BEGAN: readonly string[] = ['first', 'settings', 'account', 'signout'];

/** An answer as it was written here or as the account service gives it, or null when it is not one. */
export function readAnswer(value: unknown): Answer | null {
  return isObject(value) &&
    typeof value.usage === 'boolean' &&
    typeof value.crashes === 'boolean' &&
    isCount(value.version) &&
    value.version >= 1
    ? { usage: value.usage, crashes: value.crashes, version: value.version }
    : null;
}

function readOfAccount(value: unknown): OfAccount | null {
  if (!isObject(value)) return null;
  const answer = readAnswer(value.answer);
  if (!answer || (value.is !== 'read' && value.is !== 'unsent')) return { is: 'unknown' };
  const account: OfAccount = {
    is: value.is,
    answer,
    updatedAt: isCount(value.updatedAt) ? value.updatedAt : null,
    ...(value.fromDevice === true && { fromDevice: true }),
  };
  if (account.is === 'unsent' && isObject(value.attempt)) {
    const id = value.attempt.id;
    const sent = readAnswer(value.attempt.answer);
    if (typeof id === 'string' && UUID.test(id) && sent)
      account.attempt = {
        id,
        answer: sent,
        ...(value.attempt.superseded === true && { superseded: true }),
      };
  }
  if (account.is === 'unsent' && Array.isArray(value.turnedOff)) {
    const kinds = value.turnedOff;
    const turnedOff = DATA_KINDS.filter(kind => !answer[kind] && kinds.includes(kind));
    if (turnedOff.length) account.turnedOff = turnedOff;
  }
  if (account.is === 'unsent' && Array.isArray(value.edited)) {
    const kinds = value.edited;
    const edited = DATA_KINDS.filter(kind => kinds.includes(kind));
    if (edited.length) account.edited = edited;
  }
  return account;
}

function readInstall(value: unknown): Install | null {
  if (!isObject(value) || typeof value.id !== 'string' || !UUID.test(value.id)) return null;
  return {
    id: value.id,
    began:
      typeof value.began === 'string' && BEGAN.includes(value.began)
        ? (value.began as UsageBegan)
        : null,
    month: typeof value.month === 'string' && /^\d{4}-\d{2}$/.test(value.month) ? value.month : '',
    runs: isCount(value.runs) ? value.runs : 0,
  };
}

/**
 * A kept record as it was written. One that cannot be read, or that does not hold together, counts as no
 * answer: den-kit asks again, and sends nothing until then.
 */
export function readKept(text: string | null): Kept {
  let data: unknown;
  try {
    data = text === null ? null : JSON.parse(text);
  } catch {
    data = null;
  }
  if (!isObject(data)) return nothingKept();
  const lost = isObject(data.lost) ? data.lost : {};
  const untold: unknown = data.untold;
  const kept: Kept = {
    device: readAnswer(data.device),
    account: readOfAccount(data.account),
    install: readInstall(data.install),
    used: ids(data.used),
    forgetting: ids(data.forgetting),
    untold: DATA_KINDS.filter(kind => Array.isArray(untold) && untold.includes(kind)),
    unconfirmed: data.unconfirmed === true,
    off:
      data.off === '*'
        ? '*'
        : Array.isArray(data.off)
          ? data.off.filter((name): name is string => typeof name === 'string')
          : [],
    lost: {
      dropped: isCount(lost.dropped) ? lost.dropped : 0,
      invalid: isCount(lost.invalid) ? lost.invalid : 0,
      off: isCount(lost.off) ? lost.off : 0,
    },
  };
  if (
    kept.account &&
    typeof data.accountScope === 'string' &&
    /^[a-f0-9]{64}$/.test(data.accountScope)
  )
    kept.accountScope = data.accountScope;
  const held = data.heldOff;
  if (Array.isArray(held)) kept.heldOff = DATA_KINDS.filter(kind => held.includes(kind));
  // A saved account no can outlive the session, even if the device still holds an earlier yes.
  if (kept.account && kept.account.is !== 'unknown' && usable(kept.account.answer))
    kept.device = keepOff(kept.device, kept.account.answer);
  const usage = inForce(kept)?.answer.usage ?? false;
  return usage === !!kept.install
    ? kept
    : { ...kept, device: null, account: kept.account && { is: 'unknown' }, install: null };
}

/** An answer to the question den-kit asks now, or to a later one, which covers it. */
const usable = (answer: Answer | null): answer is Answer =>
  !!answer && answer.version >= CONSENT_VERSION;

/** Keep only what both answers allow. */
function both(one: Answer, other: Answer): Answer {
  return { ...one, usage: one.usage && other.usage, crashes: one.crashes && other.crashes };
}

/** A no on the account also turns that kind off on the device. A yes never turns it on there. */
const keepOff = (device: Answer | null, answer: Answer) =>
  usable(device) ? both(device, answer) : device;

export const sameAnswer = (one: Answer, other: Answer) =>
  one.usage === other.usage && one.crashes === other.crashes && one.version === other.version;

/** The answer in force, and whose it is; null while the person has not answered. */
export function inForce(kept: Kept): { of: 'device' | 'account'; answer: Answer } | null {
  if (kept.account && kept.account.is !== 'unknown' && usable(kept.account.answer)) {
    const answer = { ...kept.account.answer };
    for (const kind of kept.heldOff ?? []) answer[kind] = false;
    return { of: 'account', answer };
  }
  return usable(kept.device) ? { of: 'device', answer: kept.device } : null;
}

/** Whether the answer in force allows crash reports. A host that starts them before den-kit's page opens reads it too. */
export const allowsCrashes = (kept: Kept): boolean => inForce(kept)?.answer.crashes === true;

/** Until the account has been checked in this session, a stored account answer
 * can restrict what the device allows, but cannot grant permission on its own. */
export const allowsCrashesAtStartup = (kept: Kept): boolean =>
  usable(kept.device) && kept.device.crashes && allowsCrashes(kept);

export const allowsUsageAtStartup = (kept: Kept): boolean =>
  usable(kept.device) && kept.device.usage && inForce(kept)?.answer.usage === true;

/** What den-kit is told (src/host/consent.ts, ConsentState). */
export function stateOf(kept: Kept): ConsentState {
  const force = inForce(kept);
  const notice = kept.unconfirmed ? { unconfirmed: true } : {};
  if (!force) return { is: 'asking', ...notice };
  return {
    is: 'answered',
    ...notice,
    of: force.of,
    usage: force.answer.usage && kept.install ? { install: kept.install.id } : null,
    crashes: force.answer.crashes,
    untold: kept.untold,
  };
}

/** Gives usage data an install while the answer in force allows it, and none while it does not. */
function settle(kept: Kept, how: UsageBegan, env: Env): Kept {
  const usage = inForce(kept)?.answer.usage ?? false;
  if (usage === !!kept.install) return kept;
  if (!usage) return { ...kept, install: null };
  const install: Install = {
    id: env.uuid(),
    began: how,
    month: new Date(env.now()).toISOString().slice(0, 7),
    runs: 0,
  };
  return { ...kept, install, used: [...kept.used, install.id] };
}

/** Everything this device sent is to be deleted. */
const forgetSent = (kept: Kept): Kept =>
  kept.used.length
    ? { ...kept, forgetting: [...new Set([...kept.forgetting, ...kept.used])], used: [] }
    : kept;

/**
 * The person answers den-kit's question, or changes the answer in Settings. Signed in, it becomes their
 * account's answer; a change in Settings then leaves the device's own answer as it is, except that what the
 * person turns off is off there too. Turning usage data off has everything this device sent deleted.
 */
export function answered(
  kept: Kept,
  choice: DataChoice,
  env: Env,
  before = kept,
  edit: DataKind | 'answer' | 'apply' | 'reconcile' = 'answer',
): Kept {
  const basis = before.account;
  const previous = inForce(before);
  let given: Answer = { usage: choice.usage, crashes: choice.crashes, version: CONSENT_VERSION };
  // The account can be read and the session end within one save. Its no survives on
  // the device even when the account itself is gone. Preserve any such new no.
  if (before.device && kept.device)
    for (const kind of DATA_KINDS)
      if (before.device[kind] && !kept.device[kind]) given[kind] = false;
  // A sign-in or read can finish while the choice is being saved. Honor a newly learned no.
  // The initial copy of the device answer is ours. accountHas also keeps our exact answer
  // object. A different device can give the same values, but not that same object.
  const current = kept.account;
  const local = current && current.is !== 'unknown' && current.fromDevice;
  if (
    current &&
    current.is !== 'unknown' &&
    !local &&
    (!basis ||
      basis.is === 'unknown' ||
      (basis.updatedAt !== current.updatedAt && basis.answer !== current.answer))
  )
    given = both(given, current.answer);
  // A choice made against the account can only turn things off on this device, even if
  // the session ended before the save finished. Never copy an account yes to the device.
  const device = previous?.of === 'account' ? keepOff(kept.device, given) : { ...given };
  // A Settings edit identifies only the switches the person chose. Keep that
  // distinction through a delayed first read, consecutive edits and a restart.
  // An account permission learned during a save must never enter the device answer.
  const changed = DATA_KINDS.filter(kind =>
    edit === 'apply'
      ? before.heldOff?.includes(kind) && basis?.is === 'read' && basis.answer[kind]
      : edit === 'answer' || edit === 'reconcile' || edit === kind,
  );
  const edited = DATA_KINDS.filter(
    kind =>
      changed.includes(kind) ||
      (current?.is === 'unsent' && (!current.edited || current.edited.includes(kind))),
  );
  if (current && current.is !== 'unknown')
    for (const kind of DATA_KINDS) if (!changed.includes(kind)) given[kind] = current.answer[kind];
  const heldOff = kept.heldOff?.filter(
    kind => !given[kind] || (edit !== 'answer' && edit !== kind),
  );
  // Editing the other switch does not apply a local-only restriction to the
  // account. In particular that must not delete usage data on other devices.
  if (edit !== 'apply' && basis && basis.is !== 'unknown' && current && current.is !== 'unknown')
    for (const kind of heldOff ?? [])
      if (basis.answer[kind] && current.answer[kind]) given[kind] = true;
  const turnedOff = DATA_KINDS.filter(
    kind =>
      !choice[kind] &&
      !given[kind] &&
      (previous?.answer[kind] ||
        (edit === 'apply' &&
          basis?.is === 'read' &&
          basis.answer[kind] &&
          before.heldOff?.includes(kind)) ||
        (current?.is === 'unsent' && current.turnedOff?.includes(kind))),
  );
  const next = settle(
    {
      ...kept,
      device,
      heldOff: heldOff?.length ? heldOff : undefined,
      account: kept.account && {
        is: 'unsent',
        answer: given,
        updatedAt: kept.account.is === 'unknown' ? null : kept.account.updatedAt,
        ...((previous?.of !== 'account' || (!kept.accountScope && local)) && { fromDevice: true }),
        ...(edited.length < DATA_KINDS.length && { edited }),
        ...(turnedOff.length && { turnedOff }),
        ...(current?.is === 'unsent' &&
          current.attempt && {
            attempt: { ...current.attempt, superseded: true },
          }),
      },
      untold: kept.untold.filter(kind => given[kind] && !changed.includes(kind)),
      // The session may have expired while the host saved this change.
      unconfirmed: kept.unconfirmed || (!!basis && !current),
    },
    previous ? 'settings' : 'first',
    env,
  );
  return given.usage ? next : forgetSent(next);
}

/** The person has seen the notices about their data settings. */
export function told(kept: Kept): Kept {
  return kept.untold.length || kept.unconfirmed
    ? { ...kept, untold: [], unconfirmed: false }
    : kept;
}

/** The person is seen to be signed in. Their account's answer is not known yet, so the device's stays in force. */
export function signedIn(kept: Kept): Kept {
  return kept.account ? kept : { ...kept, account: { is: 'unknown' } };
}

/**
 * What the account service has as the signed-in person's answer (null: none). One that answers the question
 * den-kit asks now is in force from now on; without one, the device's answer becomes the account's. An
 * account's answer that allows no usage data is the person's no: everything this device sent is deleted, what
 * it sent under its own yes before the sign-in included.
 */
export function accountSays(
  kept: Kept,
  answer: Answer | null,
  env: Env,
  updatedAt: number | null = null,
  writeId?: string,
): Kept {
  if (!kept.account) return kept;
  let is: 'read' | 'unsent' = 'read';
  let unconfirmed = kept.unconfirmed;
  if (kept.account.is === 'unsent') {
    // A successful write can lose its reply. Only its own ID and answer confirm that write.
    const { attempt } = kept.account;
    if (
      attempt &&
      writeId === attempt.id &&
      updatedAt !== null &&
      usable(answer) &&
      sameAnswer(attempt.answer, answer)
    )
      return accountHas(kept, answer, updatedAt);
    // Only replay the edit unchanged if the service still has the answer it was made against.
    if (updatedAt !== null && kept.account.updatedAt === updatedAt) return kept;
    if (!usable(answer)) return { ...kept, account: { ...kept.account, updatedAt } };
    const pending = kept.account.answer;
    const merged = both(pending, answer);
    // Until the first account read, an untouched switch only describes this
    // device. The service remains authoritative for that switch.
    if (kept.account.edited)
      for (const kind of DATA_KINDS)
        if (!kept.account.edited.includes(kind)) merged[kind] = answer[kind];
    if (attempt && DATA_KINDS.some(kind => !attempt.answer[kind] && pending[kind] && !merged[kind]))
      unconfirmed = true;
    // An explicit no advances the revision even when it matches the service. A yes
    // queued against that older revision must not undo the person's later choice.
    if (kept.account.turnedOff?.length || !sameAnswer(merged, answer)) {
      is = 'unsent';
      answer = merged;
    }
  }
  if (!usable(answer))
    return {
      ...kept,
      account: usable(kept.device)
        ? { is: 'unsent', answer: kept.device, updatedAt, fromDevice: true }
        : { is: 'unknown' },
    };
  if (
    kept.account.is === 'read' &&
    updatedAt !== null &&
    kept.account.updatedAt === updatedAt &&
    sameAnswer(kept.account.answer, answer)
  )
    return kept;
  const before = inForce(kept)?.answer;
  const device = keepOff(kept.device, answer);
  const account: OfAccount = { is, answer, updatedAt };
  if (account.is === 'unsent' && kept.account.is === 'unsent' && kept.account.turnedOff)
    account.turnedOff = kept.account.turnedOff;
  if (account.is === 'unsent' && kept.account.is === 'unsent' && kept.account.edited)
    account.edited = kept.account.edited;
  const next = settle({ ...kept, device, account }, 'account', env);
  const active = inForce(next)?.answer;
  const followed: Kept = {
    ...next,
    unconfirmed,
    untold: DATA_KINDS.filter(
      kind => active?.[kind] && (kept.untold.includes(kind) || !before?.[kind]),
    ),
  };
  return active?.usage ? followed : forgetSent(followed);
}

/** A service without an account check can relay a no. It cannot grant a new
 * permission, confirm a write or change which account an edit belongs to. */
export function withoutScope(kept: Kept, answer: Answer | null, env: Env): Kept {
  if (!usable(answer)) return kept;
  const current = kept.account;
  const account =
    current && current.is !== 'unknown'
      ? { ...current, answer: both(current.answer, answer) }
      : current;
  const device = keepOff(kept.device, answer);
  const unconfirmed =
    kept.unconfirmed ||
    (current?.is === 'unsent' && DATA_KINDS.some(kind => current.answer[kind] && !answer[kind]));
  const next = settle({ ...kept, account, device, unconfirmed }, 'account', env);
  return answer.usage ? next : forgetSent(next);
}

/** Keep the last write until the service confirms it, even when an edit supersedes it offline. */
export function attempting(kept: Kept, id: string): Kept {
  const account = kept.account;
  if (account?.is !== 'unsent') return kept;
  return { ...kept, account: { ...account, attempt: { id, answer: account.answer } } };
}

/** The account service has the answer that was given here. */
export function accountHas(kept: Kept, answer: Answer, updatedAt: number): Kept {
  if (kept.account?.is !== 'unsent') return kept;
  // An edit made while this request was on its way builds on our own write.
  // Even a return to the same choice needs its own revision.
  const is =
    !kept.account.attempt?.superseded && sameAnswer(kept.account.answer, answer)
      ? 'read'
      : 'unsent';
  const account: OfAccount = {
    is,
    answer: kept.account.answer,
    updatedAt,
    ...(kept.account.fromDevice && { fromDevice: true }),
    ...(is === 'unsent' && kept.account.turnedOff && { turnedOff: kept.account.turnedOff }),
    ...(is === 'unsent' && kept.account.edited && { edited: kept.account.edited }),
  };
  return { ...kept, account };
}

/**
 * The person is seen to be signed out. The device's own answer is in force again, and usage data goes on under
 * a new install ID, so that what is sent from now on is not linked to the account.
 */
export function signedOut(kept: Kept, env: Env): Kept {
  if (!kept.account) return kept;
  const { account } = kept;
  const unconfirmed = kept.unconfirmed || account.is === 'unsent';
  // An undelivered no from an unidentified account remains a local restriction.
  // Never send another account the old answer or rely on its permissions.
  const heldOff =
    account.is === 'unsent' && !kept.accountScope && !account.fromDevice
      ? DATA_KINDS.filter(kind => !account.answer[kind] || kept.heldOff?.includes(kind))
      : kept.heldOff;
  return settle(
    {
      ...kept,
      account: null,
      accountScope: undefined,
      heldOff,
      untold: [],
      unconfirmed,
      install: null,
    },
    'signout',
    env,
  );
}

/** A save outlived the session in which the choice was made. Keep any new no on
 * this device, but never send that session's permissions to another account. */
export function interrupted(kept: Kept, choice: DataChoice, env: Env): Kept {
  const device = keepOff(kept.device, { ...choice, version: CONSENT_VERSION });
  const next = { ...kept, device, unconfirmed: true };
  const current = kept.account;
  if (
    device &&
    current &&
    current.is !== 'unknown' &&
    current.fromDevice &&
    !sameAnswer(current.answer, device)
  )
    return answered(next, both(device, current.answer), env, next, 'reconcile');
  const saved = settle(next, 'settings', env);
  return inForce(saved)?.answer.usage ? saved : forgetSent(saved);
}

/** A run of the install begins: it says how the install began and what was lost, and neither is said again. */
export function runBegins(kept: Kept): Kept {
  if (!kept.install) return kept;
  return {
    ...kept,
    install: { ...kept.install, began: null, runs: kept.install.runs + 1 },
    lost: { dropped: 0, invalid: 0, off: 0 },
  };
}
