// The Consent (src/host/consent.ts) of a host whose page keeps the person's answer and sends
// what it allows: the desktop app and the browser editor. The answer is one record of the
// host's storage (answers.ts says what it holds and how it changes). Usage records wait in
// the host's storage and go to the host's account service (queue.ts, sender.ts), which is
// also asked for the signed-in person's answer, told the answer given here, and asked to
// delete what a device sent when the answer turns to no.
//
// An answer the person gives comes into force once the host's storage has it, and usage
// records go out only under an install ID that the storage has, so that a later no finds
// every ID there to have what it sent deleted.
//
// Nothing is read from the account service or sent to it before den-kit first asks for the
// state, starts a run or changes the answer, so a page that den-kit does not start in (a
// second window) leaves the record and the waiting records alone.
import type { Absent, Account, Storage } from '../src/host/index.ts';
import {
  DATA_KINDS,
  type Consent,
  type ConsentState,
  type DataChoice,
  type DataKind,
  type UsageRun,
} from '../src/host/consent.ts';
import { absent, part } from '../src/host/part.ts';
import { isUsageRecord, type UsageValue } from '../src/host/usage.ts';
import {
  CONSENT_KEY,
  accountHas,
  accountSays,
  allowsCrashes,
  allowsCrashesAtStartup,
  allowsUsageAtStartup,
  answered,
  attempting,
  inForce,
  interrupted,
  nothingKept,
  readAnswer,
  readKept,
  runBegins,
  signedIn,
  signedOut,
  stateOf,
  told,
  withoutScope,
  sameAnswer,
  type Answer,
  type Kept,
  type Lost,
} from './answers.ts';
import { usageValues } from './header.ts';
import { Sender } from './sender.ts';

export const WAIT = {
  /** How long den-kit's question waits for the answer of the signed-in person's account before it is asked. */
  accountMs: 3000,
  /** A request to the account service is given up when it has had no answer for this long. */
  requestMs: 15_000,
  /** Leave the host time to sign out even if a batch or consent request does not finish. */
  signOutMs: 60_000,
  /** After a request that failed, the next is made this much later: twice as long after each failure, up to the longest. */
  retryMs: 60_000,
  longestRetryMs: 30 * 60_000,
  /** Counts of records let go are written this long after the first that is not written. */
  countMs: 2000,
} as const;

export interface ConsentParts {
  storage: Pick<Storage, 'read' | 'write' | 'remove' | 'keys'>;
  /** The host's account. Its service receives usage data, so a host without one sends none. */
  account: Account | Absent;
  /**
   * Who receives the data, as den-kit's question names them, the email address the person writes to about
   * their data, and the address of the receiver's privacy policy. A release or deployment that lacks one of
   * them sends nothing.
   */
  receiver: string | null;
  contact: string | null;
  policy: string | null;
  /** The address of the list of everything this version sends, which the build gives the host (scripts/data-list.ts). */
  list: string;
  /** What one ID stands for in this host: this install of the app, or this browser. */
  scope: Consent['scope'];
  /**
   * Turns the host's crash reports on and off; null in a host that has none. It is called with the answer once
   * it is read, and with each change made in this page. A change made in another page of the host does not
   * reach it.
   */
  crashes: ((on: boolean) => void) | null;
  /** What a run says about den-kit and the device (header.ts). */
  header(): Record<string, UsageValue>;
  now?(): number;
  uuid?(): string;
  /** Runs `run` after `ms`; the result cancels it. */
  later?(run: () => void, ms: number): () => void;
}

export interface PageConsent {
  consent: Consent | Absent;
  /** The host's account for den-kit: the same, watched for the person signing in and out. */
  account: Account | Absent;
  /**
   * Tries to send the records that wait and keeps the rest in the host's storage, for at most `ms`. A host
   * that is asked before it closes calls it then.
   */
  flush(ms: number): Promise<void>;
  /**
   * For a page that goes away without its host being asked (a browser tab): what waits is sent as the page
   * goes. Call it once den-kit has started, so that what den-kit records as the page goes is already there.
   */
  followPage(page: Pick<EventTarget, 'addEventListener'>): void;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function pageConsent(parts: ConsentParts): PageConsent {
  const { storage, receiver, contact, policy } = parts;
  const base = part(parts.account);
  const kinds: DataKind[] =
    receiver && contact && policy
      ? DATA_KINDS.filter(kind => (kind === 'usage' ? !!base : !!parts.crashes))
      : [];
  if (!receiver || !contact || !policy || !kinds.length)
    return {
      consent: absent(),
      account: parts.account,
      flush: async () => undefined,
      followPage: () => undefined,
    };

  const now = parts.now ?? (() => Date.now());
  const uuid = parts.uuid ?? (() => crypto.randomUUID());
  const later =
    parts.later ??
    ((run: () => void, ms: number) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    });
  const env = { now, uuid };
  const sleep = (ms: number) => new Promise<void>(resolve => void later(resolve, ms));
  const timeout = () => AbortSignal.timeout(WAIT.requestMs);
  const offers = (kind: DataKind) => kinds.includes(kind);

  // On startup, on each sign-in observation and on a conflict, both the
  // device and the saved answer must agree until a fresh scoped read succeeds.
  let confirmed = false;
  const crashesOn = (of: Kept) =>
    offers('crashes') && (confirmed ? allowsCrashes(of) : allowsCrashesAtStartup(of));
  const usageOn = (of: Kept) =>
    offers('usage') && !!of.install && (confirmed || allowsUsageAtStartup(of));

  /** A local restriction is independent of any one account. Show it separately
   * only where this account allows more, or while applying the restriction. */
  function localRestrictions(of: Kept) {
    const account = of.account;
    if (!account || account.is === 'unknown') return;
    return of.heldOff?.filter(
      kind =>
        offers(kind) &&
        (account.answer[kind] || (account.is === 'unsent' && account.turnedOff?.includes(kind))),
    );
  }

  /** What den-kit is told: the state, without what this host does not send. */
  const visible = (of: Kept): ConsentState => {
    const state = stateOf(of);
    const localOff = localRestrictions(of);
    return state.is === 'asking'
      ? state
      : {
          ...state,
          ...(state.of === 'account' && localOff?.length && { localOff }),
          ...(state.of === 'account' && !confirmed && { checking: true as const }),
          ...(of.account?.is === 'unsent' && { pending: true as const }),
          usage: usageOn(of) ? state.usage : null,
          crashes: crashesOn(of),
          untold: state.untold.filter(kind => (kind === 'usage' ? usageOn(of) : crashesOn(of))),
        };
  };

  let kept: Kept = nothingKept();
  /** The install ID of the record as the storage has it. */
  let storedInstall: string | null = null;
  /** What den-kit was last told, to tell it only of what changes that. */
  let shown = '';
  const loaded: Promise<void> = storage.read(CONSENT_KEY).then(text => {
    kept = readKept(text);
    storedInstall = kept.install?.id ?? null;
    shown = JSON.stringify(visible(kept));
    parts.crashes?.(crashesOn(kept));
  });
  // Whoever asks for the state is told that the record could not be read.
  loaded.catch(() => undefined);

  const listeners = new Set<() => void>();
  let written: Promise<void> = Promise.resolve();
  /** The run records are taken of, and that run while it has no record yet: it is given again. */
  let current: string | null = null;
  let fresh: UsageRun | null = null;
  /** den-kit has asked for something: the account service may be asked from now on. */
  let started = false;
  /** The account's answer is to be read. */
  let unread = false;
  /** A reply for an earlier session is ignored. */
  let session = 0;
  /** A sign-in observation or a conflict invalidates any read already in flight. */
  let check = 0;
  /** Only the newest identity lookup can start a fresh account check. The
   * Settings deadline may pass without the host's lookup settling. */
  let identifying: symbol | null = null;
  /** Installs the receiver has deleted since den-kit opened. */
  const forgotten = new Set<string>();
  let clearing: Promise<void> = Promise.resolve();
  let syncing: Promise<void> | null = null;
  let tending: Promise<void> | null = null;
  let retry: (() => void) | null = null;
  let tries = 0;
  /** Records let go that are not in the record yet. */
  let uncounted: Partial<Lost> = {};
  let counting: (() => void) | null = null;

  /** Writes a record to the host's storage, after the ones written before it. */
  function write(record: Kept): Promise<void> {
    const text = JSON.stringify(record);
    written = written
      .catch(() => undefined)
      .then(() => storage.write(CONSENT_KEY, text))
      .then(() => {
        storedInstall = record.install?.id ?? null;
      });
    written.catch(() => undefined);
    return written;
  }

  /** The one place the kept record changes: it is written, and what follows from the change is done. */
  function change(next: Kept, checked = confirmed): Promise<void> {
    if (next === kept && checked === confirmed) return written;
    const before = kept;
    const reported = crashesOn(before);
    const recorded = usageOn(before);
    kept = next;
    confirmed = checked;
    if (before.install?.id !== next.install?.id || (recorded && !usageOn(next))) {
      // Records are of an install: with another one, or none, the run is over.
      current = null;
      fresh = null;
      sender?.end();
      // Without usage data nothing waits to be sent.
      if (!usageOn(next) && sender)
        clearing = clearing.then(() => sender.clear()).catch(() => undefined);
    }
    if (reported !== crashesOn(next)) parts.crashes?.(crashesOn(next));
    if (next !== before) void write(next);
    const state = JSON.stringify(visible(next));
    if (state !== shown) {
      shown = state;
      for (const listener of listeners) listener();
    }
    tend();
    return written;
  }

  /** Counts records let go. The record is written a moment later, so many in a row are one write. */
  function lose(what: keyof Lost, count: number) {
    if (count <= 0) return;
    uncounted[what] = (uncounted[what] ?? 0) + count;
    counting ??= later(tally, WAIT.countMs);
  }
  /** Puts the counts in the record. */
  function tally() {
    counting?.();
    counting = null;
    const { dropped = 0, invalid = 0, off = 0 } = uncounted;
    uncounted = {};
    if (dropped || invalid || off)
      void change({
        ...kept,
        lost: {
          dropped: kept.lost.dropped + dropped,
          invalid: kept.lost.invalid + invalid,
          off: kept.lost.off + off,
        },
      });
  }

  const sender: Sender | null =
    base &&
    new Sender({
      storage,
      now,
      uuid,
      later,
      fetch: (path, init) => base.fetch(path, init),
      // A flush or pagehide can race the asynchronous clearing of the queue.
      ours: install => usageOn(kept) && kept.used.includes(install),
      dropped: count => lose('dropped', count),
      refused: count => lose('invalid', count),
      stopped(off) {
        const same =
          off === '*' || kept.off === '*'
            ? off === kept.off
            : off.length === kept.off.length && off.every(name => kept.off.includes(name));
        if (same) return;
        void change({ ...kept, off: off === '*' ? '*' : [...off] });
        if (off === '*') {
          // The receiver takes nothing: the run is over, and nothing waits.
          current = null;
          fresh = null;
          sender?.end();
          void sender?.clear();
        } else lose('off', sender?.strip(off) ?? 0);
      },
      accountOff() {
        recheck();
        tend();
      },
    });

  function recheck(next = kept) {
    check++;
    unread = true;
    void change(next, false);
  }

  /** A signed-in response can refer to a different account on the same page. */
  function seenIn() {
    if (!kept.account) session++;
    recheck(signedIn(kept));
  }

  /** The person is seen to be signed out: there is no account whose answer is to be read. */
  function seenOut() {
    identifying = null;
    session++;
    unread = false;
    void change(signedOut(kept, env), false);
  }

  /** A session can change between any two requests, including a read and its write. */
  function received(answer: Answer | null, updatedAt: number | null, scope?: string, id?: string) {
    if (!scope) {
      unread = true;
      void change(withoutScope(signedIn(kept), answer, env), false);
      throw new Error('The account could not be confirmed.');
    }
    unread = false;
    // An account read from a service without this check cannot establish
    // ownership either. Only a first copy from the device can start unscoped.
    const prior = kept.account;
    const changed = kept.accountScope
      ? kept.accountScope !== scope
      : prior && prior.is !== 'unknown' && !prior.fromDevice;
    if (changed) session++;
    const here = signedIn(changed ? signedOut(kept, env) : kept);
    const next = accountSays(here, answer, env, updatedAt, id);
    void change(scope !== next.accountScope ? { ...next, accountScope: scope } : next, true);
  }

  /** A write only applies to the account and answer we read. */
  async function exchange(account: Account, given?: { answer: Answer; updatedAt: number | null }) {
    const asked = session;
    const checking = check;
    if (given && !kept.accountScope) throw new Error('The account could not be confirmed.');
    const writeId = given ? crypto.randomUUID() : undefined;
    if (writeId) void change(attempting(kept, writeId));
    const response = await account.fetch(
      '/v1/consent',
      given
        ? {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              consent: given.answer,
              if_updated_at: given.updatedAt,
              if_scope: kept.accountScope,
              write_id: writeId,
            }),
            signal: timeout(),
          }
        : { signal: timeout() },
    );
    const body: unknown = response.ok ? await response.json() : null;
    if (asked !== session || checking !== check) return 'stale';
    if (response.status === 401) return seenOut();
    if (given && response.status === 409) {
      recheck();
      return 'changed';
    }
    const consent = isObject(body) ? body.consent : undefined;
    const answer = readAnswer(consent);
    const updatedAt = isObject(consent) ? consent.updated_at : undefined;
    const header = response.headers.get('X-Consent-Scope');
    const scope = header && /^[a-f0-9]{64}$/.test(header) ? header : undefined;
    if (!given && consent === null) {
      received(null, null, scope);
      return;
    }
    if (
      !answer ||
      typeof updatedAt !== 'number' ||
      !Number.isSafeInteger(updatedAt) ||
      updatedAt < 0
    )
      throw new Error('The answer could not be read.');
    if (given) {
      if (!sameAnswer(given.answer, answer)) throw new Error('The answer could not be kept.');
      void change(accountHas(kept, answer, updatedAt));
    } else {
      const id =
        isObject(consent) && typeof consent.write_id === 'string' ? consent.write_id : undefined;
      received(answer, updatedAt, scope, id);
    }
  }

  /** A sign-out joins the same read and write as a retry, without waiting for unrelated deletions. */
  function sync(account: Account): Promise<void> {
    if (syncing) return syncing;
    const asked = session;
    syncing = (async () => {
      try {
        // Turning usage data off also deletes records. Let any batch on its way finish first.
        await clearing;
        if (identifying || asked !== session) return;
        if (!unread && kept.account?.is !== 'unsent') return;
        // A second device may have written between the read and the write. Read and merge
        // again immediately on a conflict. Repeated contention takes the usual retry delay.
        for (let attempt = 0; ; attempt++) {
          if ((await exchange(account)) === 'stale') return;
          if (identifying || asked !== session || kept.account?.is !== 'unsent') return;
          if (attempt === 2) throw new Error('The account answer keeps changing.');
          if ((await exchange(account, kept.account)) !== 'changed' || asked !== session) return;
        }
      } finally {
        syncing = null;
      }
    })();
    return syncing;
  }

  /** Has the receiver delete everything an install sent. */
  async function forget(account: Account, install: string) {
    const response = await account.fetch('/v1/usage/forget', {
      method: 'POST',
      body: JSON.stringify({ install }),
      signal: timeout(),
    });
    if (response.status !== 204) throw new Error('The records could not be deleted.');
    forgotten.add(install);
    // A request with records of this install that got no answer may reach the receiver yet: the receiver is
    // asked again the next time den-kit opens.
    if (!sender?.unsure.has(install))
      void change({ ...kept, forgetting: kept.forgetting.filter(id => id !== install) });
  }

  const toForget = () => kept.forgetting.filter(install => !forgotten.has(install));

  /** A second switch can change while the first is still being sent. Give the latest answer a turn too. */
  async function beforeSignOut(account: Account) {
    const asked = session;
    if (syncing) await syncing.catch(() => undefined);
    if (asked === session && kept.account?.is === 'unsent') await sync(account);
  }

  /**
   * Does what is owed to the account service: reading the account's answer, giving it the one given here, and
   * having deleted what the person asked to be. What fails is tried again later, and the next time den-kit opens.
   */
  function tend(now = false) {
    // What the person has just done is not kept waiting for a request that failed earlier.
    if (now) {
      retry?.();
      retry = null;
    }
    if (!base || !started || identifying || tending || retry) return;
    if (!unread && kept.account?.is !== 'unsent' && !toForget().length) return;
    tending = (async () => {
      try {
        await sync(base);
        await clearing;
        for (const install of toForget()) await forget(base, install);
        tries = 0;
      } catch {
        tries++;
        retry = later(
          () => {
            retry = null;
            tend();
          },
          Math.min(WAIT.longestRetryMs, WAIT.retryMs * 2 ** (tries - 1)),
        );
      } finally {
        tending = null;
      }
    })();
    // What came to be owed meanwhile.
    void tending.then(() => tend());
  }

  function start() {
    if (started) return;
    started = true;
    if (kept.account) unread = true;
    // Without usage data nothing waits: what could not be let go of before den-kit last closed is let go now.
    if (!kept.install && sender)
      clearing = clearing.then(() => sender.clear()).catch(() => undefined);
    tend();
    void firstLook();
  }

  let first: Promise<void> | null = null;
  /**
   * As den-kit starts: the person may be signed in without the record saying so (they signed in outside
   * den-kit), with an account that has answered the question elsewhere. den-kit's question waits for this.
   */
  const firstLook = () =>
    (first ??= (async () => {
      if (base && !kept.account && !identifying) {
        const asked = session;
        const checking = check;
        try {
          const { signedIn } = await base.state();
          // den-kit may have seen the person sign in or out meanwhile, which is newer.
          if (signedIn && asked === session && checking === check) seenIn();
        } catch {
          /* not known: the device's answer stays in force, and den-kit asks while there is none */
        }
      }
      tend();
      await tending;
    })());

  /** The person is seen to be signed in or out, by what the account service answered den-kit. */
  const seen = (lookup: symbol, isIn?: boolean) =>
    void loaded
      .then(() => {
        if (lookup !== identifying) return;
        start();
        identifying = null;
        if (isIn === false) return seenOut();
        if (isIn) seenIn();
        else if (kept.account) recheck();
        tend(true);
      })
      .catch(() => undefined);

  /** Resolve a local-only choice against the confirmed answer at the instant
   * saving starts. An account switch during storage follows the same guard as
   * a switch edit. Applying local restrictions can only remove permissions. */
  async function save(choice?: DataChoice, edited?: DataKind) {
    await loaded;
    start();
    let given: DataChoice;
    if (choice) {
      given = {
        usage: choice.usage && offers('usage'),
        crashes: choice.crashes && offers('crashes'),
      };
      if (edited) {
        // Settings shows what can be sent right now. A temporary pause on the
        // other switch is not an opt-out or a request to delete past records.
        const saved = inForce(kept)?.answer;
        for (const kind of DATA_KINDS) if (kind !== edited) given[kind] = saved?.[kind] ?? false;
      }
    } else {
      const localOff = localRestrictions(kept);
      if (!confirmed || !kept.accountScope || kept.account?.is !== 'read' || !localOff?.length)
        throw new Error('Check the current account before applying these choices.');
      given = { ...kept.account.answer };
      for (const kind of localOff) given[kind] = false;
    }
    // The same install ID in the record that is written first and in the one that comes into force.
    let install: string | null = null;
    const once = { now, uuid: () => (install ??= uuid()) };
    // The storage has the answer before anything follows from it. When the host cannot keep it, this
    // rejects and the answer before stays in force.
    const before = kept;
    const savingIn = session;
    const edit = choice ? (edited ?? 'answer') : 'apply';
    await write(answered(before, given, once, before, edit));
    void change(
      before.account && savingIn !== session
        ? interrupted(kept, given, once)
        : answered(kept, given, once, before, edit),
    );
    tend(true);
  }

  const consent: Consent = {
    kinds,
    receiver,
    contact,
    policy,
    list: parts.list,
    scope: parts.scope,
    async state() {
      await loaded;
      start();
      if (!inForce(kept)) await Promise.race([firstLook(), sleep(WAIT.accountMs)]);
      return visible(kept);
    },
    set: save,
    applyLocalOff: () => save(),
    async told() {
      await loaded;
      await change(told(kept));
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async run() {
      await loaded;
      start();
      if (!sender || !usageOn(kept)) return null;
      await sender.open();
      tally();
      await written.catch(() => undefined);
      const install = kept.install;
      const answer = inForce(kept)?.answer;
      if (!usageOn(kept) || !install || !answer || install.id !== storedInstall) return null;
      if (fresh?.install === install.id) return fresh;
      const id = uuid();
      const header = {
        install: install.id,
        run: id,
        app: usageValues({
          ...parts.header(),
          first_month: install.month,
          run_n: install.runs + 1,
          consent: answer.version,
        }),
      };
      // The receiver had stopped every record: whether it still does is asked with a batch of none.
      const off = kept.off === '*' ? await sender.ask(header) : kept.off;
      if (off === null || off === '*' || !usageOn(kept) || kept.install?.id !== install.id)
        return null;
      const run: UsageRun = {
        id,
        install: install.id,
        began: install.began,
        off: [...off],
        lost: kept.lost,
      };
      void change(runBegins(kept));
      sender.begin(header);
      current = id;
      fresh = run;
      return run;
    },
    record(run, record) {
      if (!sender || run !== current || !isUsageRecord(record)) return;
      fresh = null;
      if (kept.off === '*' || kept.off.includes(record.name)) lose('off', 1);
      else sender.take(record);
    },
  };

  const account: Account | Absent = base
    ? {
        async state() {
          const lookup = Symbol();
          identifying = lookup;
          check++;
          void change(kept, false);
          try {
            const state = await base.state();
            seen(lookup, state.signedIn);
            return state;
          } catch (error) {
            seen(lookup);
            throw error;
          }
        },
        signIn: returnTo => base.signIn(returnTo),
        async signOut() {
          // Include a change still being saved by Settings. A storage or service failure must not trap
          // the person in their account.
          await loaded.catch(() => undefined);
          await written.catch(() => undefined);
          if (kept.account?.is === 'unsent')
            await Promise.race([beforeSignOut(base), sleep(WAIT.signOutMs)]).catch(() => undefined);
          await base.signOut();
          seenOut();
          await written.catch(() => undefined);
        },
        fetch: (path, init) => base.fetch(path, init),
        shareUrl: id => base.shareUrl(id),
        openShare: id => base.openShare(id),
      }
    : parts.account;

  return {
    consent,
    account,
    async flush(ms) {
      const sent = async () => {
        await loaded;
        tally();
        await sender?.flush();
        // What the sender let go of as it sent is counted before den-kit closes.
        tally();
        await written;
      };
      await Promise.race([sent().catch(() => undefined), sleep(ms)]);
    },
    followPage(page) {
      if (!sender) return;
      page.addEventListener('pagehide', () => {
        sender.leave(true);
        // After the sender, so that what it lets go of as the page goes is counted too.
        tally();
      });
      page.addEventListener('pageshow', event => {
        if ((event as PageTransitionEvent).persisted) sender.leave(false);
      });
      // A hidden page may be closed without being told.
      page.addEventListener('visibilitychange', () => void sender.keep());
    },
  };
}
