// Who may use the web host's AI, and how much: the rules of web/ai-server.ts,
// apart from its sockets. The AI's provider is paid by whoever runs the server,
// so every request is made under an access code the server knows, counts against
// that code's limits and the limit for everyone together, and can be refused at
// any time by changing the access file:
//
//   { "open": true, "closes": "2026-01-01T12:00:00Z",
//     "limits": { "requests": 60, "tokens": 6000000, "totalTokens": 200000000, "turns": 16 },
//     "codes": { "<sha256 of a code, hex>": "a label for whoever holds it" } }
//
// `requests` and `tokens` are for one code, `totalTokens` for all of them, and
// `turns` is how many requests run at once on the server. The file holds hashes,
// so reading it gives nobody a code. Tokens are counted as the agent runtime
// reports them; what a request uses while its page is away is counted when the
// page returns, and not at all if it never does.
import { createHash } from 'node:crypto';

export interface Limits {
  requests: number;
  tokens: number;
  totalTokens: number;
  turns: number;
}
export interface Access {
  open: boolean;
  /** When the AI closes by itself (ms since the epoch), or null. */
  closes: number | null;
  limits: Limits;
  /** Hash of each code → its label. */
  codes: Map<string, string>;
}
/** What the gate has counted, as it is saved between starts of the server. */
export interface GateState {
  tokens: number;
  people: Record<string, { requests: number; tokens: number; threads: string[] }>;
}
/** Why a request is refused, as web/ai.ts words it. */
export type Refusal = 'closed' | 'limit' | 'busy';

export const codeHash = (code: string) =>
  createHash('sha256').update(code.trim().toUpperCase()).digest('hex');

const MAX_THREADS = 400;
const count = (value: unknown, name: string) => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Error(`The access file needs limits.${name} as a whole number.`);
  return value;
};

/** The access file's contents; throws when anything that limits use is missing. */
export function parseAccess(text: string): Access {
  const data = JSON.parse(text) as Record<string, unknown>;
  const limits = (data.limits ?? {}) as Record<string, unknown>;
  const codes = new Map<string, string>();
  for (const [hash, label] of Object.entries((data.codes ?? {}) as Record<string, unknown>)) {
    if (!/^[0-9a-f]{64}$/.test(hash))
      throw new Error('The access file lists codes by their SHA-256 hash.');
    codes.set(hash, String(label));
  }
  const closes = data.closes == null ? null : Date.parse(String(data.closes));
  if (closes !== null && Number.isNaN(closes))
    throw new Error('The access file needs closes as a date, or none.');
  return {
    open: data.open === true,
    closes,
    limits: {
      requests: count(limits.requests, 'requests'),
      tokens: count(limits.tokens, 'tokens'),
      totalTokens: count(limits.totalTokens, 'totalTokens'),
      turns: count(limits.turns, 'turns'),
    },
    codes,
  };
}

interface Person {
  requests: number;
  tokens: number;
  threads: Set<string>;
  running: Set<string>;
  /** Tokens last seen for each conversation a running request uses. */
  seen: Map<string, number>;
}

export class Gate {
  private people = new Map<string, Person>();
  private tokens: number;
  private access: Access;
  /** Called after anything that should be saved has changed. */
  onChange: (() => void) | null = null;

  constructor(access: Access, state?: GateState) {
    this.access = access;
    this.tokens = state?.tokens ?? 0;
    for (const [id, p] of Object.entries(state?.people ?? {}))
      this.people.set(id, {
        requests: p.requests,
        tokens: p.tokens,
        threads: new Set(p.threads),
        running: new Set(),
        seen: new Map(),
      });
  }
  setAccess(access: Access) {
    this.access = access;
  }
  get limits() {
    return this.access.limits;
  }
  /** The person a code belongs to (a name that does not reveal the code), or null. */
  admit(code: string): { id: string; label: string } | null {
    const hash = codeHash(code);
    const label = this.access.codes.get(hash);
    return label === undefined ? null : { id: hash.slice(0, 16), label };
  }
  /** The person's code is still in the access file. */
  admitted(id: string) {
    for (const hash of this.access.codes.keys()) if (hash.startsWith(id)) return true;
    return false;
  }
  isOpen(now = Date.now()) {
    return this.access.open && (this.access.closes === null || now < this.access.closes);
  }
  private person(id: string) {
    let p = this.people.get(id);
    if (!p)
      this.people.set(
        id,
        (p = { requests: 0, tokens: 0, threads: new Set(), running: new Set(), seen: new Map() }),
      );
    return p;
  }
  private spent(p: Person) {
    return (
      p.requests >= this.limits.requests ||
      p.tokens >= this.limits.tokens ||
      this.tokens >= this.limits.totalTokens
    );
  }
  /** A request begins: null, or why it may not. `key` names it among the person's requests. */
  begin(id: string, key: string, now = Date.now()): Refusal | null {
    if (!this.isOpen(now)) return 'closed';
    const p = this.person(id);
    if (this.spent(p)) return 'limit';
    let turns = 0;
    for (const other of this.people.values()) turns += other.running.size;
    if (p.running.size || turns >= this.limits.turns) return 'busy';
    p.running.add(key);
    p.requests++;
    this.onChange?.();
    return null;
  }
  /** A request the server still runs for a page that came back. */
  resume(id: string, key: string) {
    this.person(id).running.add(key);
  }
  end(id: string, key: string) {
    const p = this.person(id);
    p.running.delete(key);
    for (const seen of p.seen.keys()) if (seen.startsWith(`${key}\n`)) p.seen.delete(seen);
  }
  /**
   * The runtime's token count for one conversation of a request (`agent`: a sub-agent's): `total` for the
   * whole conversation, `last` for its latest model call. False when the person, or everyone, is now
   * over a limit and the request must stop.
   */
  usage(id: string, key: string, agent: string, total: number, last: number): boolean {
    const p = this.person(id);
    const at = `${key}\n${agent}`;
    const before = p.seen.get(at);
    // The conversation may be older than the request: its first count here adds only the latest call.
    const added = Math.max(0, before === undefined ? last : total - before);
    p.seen.set(at, Math.max(total, before ?? 0));
    p.tokens += added;
    this.tokens += added;
    if (added) this.onChange?.();
    // The count of requests decides only whether one may begin.
    return p.tokens < this.limits.tokens && this.tokens < this.limits.totalTokens;
  }
  own(id: string, thread: string) {
    const p = this.person(id);
    if (p.threads.has(thread)) return;
    if (p.threads.size >= MAX_THREADS) p.threads.delete(p.threads.values().next().value!);
    p.threads.add(thread);
    this.onChange?.();
  }
  owns(id: string, thread: string) {
    return this.people.get(id)?.threads.has(thread) ?? false;
  }
  /** How much of their share a person has used, 0–100. */
  usedPercent(id: string) {
    const p = this.people.get(id);
    if (!p) return 0;
    const share = (used: number, limit: number) => (limit ? used / limit : 1);
    return Math.min(
      100,
      Math.round(
        100 *
          Math.max(
            share(p.requests, this.limits.requests),
            share(p.tokens, this.limits.tokens),
            share(this.tokens, this.limits.totalTokens),
          ),
      ),
    );
  }
  state(): GateState {
    const people: GateState['people'] = {};
    for (const [id, p] of this.people)
      people[id] = { requests: p.requests, tokens: p.tokens, threads: [...p.threads] };
    return { tokens: this.tokens, people };
  }
}
