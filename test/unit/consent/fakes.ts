// What the consent tests stand in for a host with: storage in memory, a clock and timers that
// the test moves, IDs that count up, and an account service that answers as the test says.
import type { Account, Storage } from '../../../src/host/index.ts';
import type { UsageRecord } from '../../../src/host/usage.ts';

/** IDs in the form of a random one: the last digits count up from 1. */
export function ids() {
  let made = 0;
  return () => `00000000-0000-4000-8000-${String(++made).padStart(12, '0')}`;
}
export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export function memory(initial: Record<string, string> = {}) {
  const records = new Map(Object.entries(initial));
  const failing = new Set<'read' | 'write' | 'remove' | 'keys'>();
  const check = (op: 'read' | 'write' | 'remove' | 'keys') => {
    if (failing.has(op)) throw new Error(`The storage cannot ${op}.`);
  };
  const storage: Pick<Storage, 'read' | 'write' | 'remove' | 'keys'> = {
    async read(key) {
      check('read');
      return records.get(key) ?? null;
    },
    async write(key, value) {
      check('write');
      records.set(key, value);
    },
    async remove(key) {
      check('remove');
      records.delete(key);
    },
    async keys(prefix) {
      check('keys');
      return [...records.keys()].filter(key => key.startsWith(prefix));
    },
  };
  return { storage, records, failing };
}

/** A clock and timers the test moves. */
export function clock(start = Date.UTC(2026, 11, 19, 12)) {
  let time = start;
  let timers: { at: number; run: () => void }[] = [];
  return {
    now: () => time,
    later(run: () => void, ms: number) {
      const timer = { at: time + ms, run };
      timers.push(timer);
      return () => {
        timers = timers.filter(each => each !== timer);
      };
    },
    /** Moves the clock, running the timers that come due in order, and lets what they started settle. */
    async advance(ms: number) {
      const until = time + ms;
      for (;;) {
        const next = timers.filter(each => each.at <= until).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        timers = timers.filter(each => each !== next);
        time = Math.max(time, next.at);
        next.run();
        await settle();
      }
      time = until;
      await settle();
    },
    pending: () => timers.length,
  };
}

/** Lets promises that are already on their way run. */
export async function settle() {
  for (let i = 0; i < 50; i++) await Promise.resolve();
}

export const record = (seq: number, name = 'view.show', more: Partial<UsageRecord> = {}) =>
  ({ seq, at: 1_766_000_000_000 + seq, name, ...more }) satisfies UsageRecord;

export interface Sent {
  path: string;
  method: string;
  body: any;
  keepalive: boolean;
  type: string | null;
}

/** An account service that also receives usage records, as the tests set it in `state`. */
export function service() {
  const sent: Sent[] = [];
  const state = {
    signedIn: false,
    /** The account's answer, as the service gives it. */
    consent: null as null | { usage: boolean; crashes: boolean; version: number },
    updatedAt: 1,
    scope: 'a'.repeat(64),
    writeId: undefined as string | undefined,
    /** Record names the receiver has stopped. */
    off: [] as string[] | '*',
    /** What to answer a request with, in place of what a service that works answers (null: that). */
    answer: null as null | ((request: Sent) => Response | null | Promise<Response | null>),
    forgotten: [] as string[],
  };
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'X-Consent-Scope': state.scope, ...headers },
    });
  const account: Account = {
    async state() {
      return state.signedIn
        ? { signedIn: true, email: 'person@example.test', features: [] }
        : { signedIn: false, features: [] };
    },
    async signIn() {
      state.signedIn = true;
    },
    async signOut() {
      state.signedIn = false;
    },
    async fetch(path, init = {}) {
      init.signal?.throwIfAborted();
      const request: Sent = {
        path,
        method: init.method ?? 'GET',
        body: typeof init.body === 'string' ? JSON.parse(init.body) : null,
        keepalive: init.keepalive === true,
        type: new Headers(init.headers).get('content-type'),
      };
      sent.push(request);
      const given = await state.answer?.(request);
      if (given) return given;
      if (path === '/v1/usage/batch') {
        if (state.signedIn && state.consent && !state.consent.usage)
          return json(403, { error: 'usage_off' });
        const accepted = state.off === '*' ? 0 : request.body.records.length;
        return json(200, state.off.length ? { accepted, off: state.off } : { accepted });
      }
      if (path === '/v1/usage/forget') {
        state.forgotten.push(request.body.install);
        return new Response(null, { status: 204 });
      }
      if (path === '/v1/consent') {
        if (!state.signedIn) return json(401, { error: 'not_signed_in' });
        if (request.method === 'PUT') {
          if (
            request.body.if_scope !== state.scope ||
            request.body.if_updated_at !== (state.consent ? state.updatedAt : null)
          )
            return json(409, { error: 'consent_changed' });
          if (state.consent) state.updatedAt++;
          state.consent = request.body.consent;
          state.writeId = request.body.write_id;
        }
        return json(200, {
          consent: state.consent && {
            ...state.consent,
            updated_at: state.updatedAt,
            write_id: state.writeId,
          },
        });
      }
      return json(404, { error: 'not_found' });
    },
    shareUrl: share => `https://page.test/s/${share}`,
    async openShare() {},
  };
  const to = (path: string, method?: string) =>
    sent.filter(each => each.path === path && (!method || each.method === method));
  return { account, sent, state, json, to, batches: () => to('/v1/usage/batch') };
}
