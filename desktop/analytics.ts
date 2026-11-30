// The desktop app's Analytics (src/host/analytics.ts), in the main process. The
// person's answers and the install's random ID are kept in the app's data folder
// (analytics.json, written whole to a temporary file and renamed). The usage records
// that wait to be sent are kept beside it (desktop/usage/store.ts) and sent by
// desktop/usage/sender.ts. Usage data is offered only when the build names where
// records go and where a person asks about their data (resources/operator.json,
// set for releases); a build from source offers nothing.
//
// Turning usage data off removes every record that waits and lets go of the
// install's ID; when anything went out with that ID, the receiver is asked to
// forget it. Allowing usage data again makes a new ID.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_KINDS, type DataChoice, type DataKind } from '../src/host/analytics.ts';
import { UUID, recordProblem, type UsageApp, type UsageRecord } from '../src/host/usage-batch.ts';
import { UsageSender, type Post, type Timers } from './usage/sender.ts';
import { UsageStore } from './usage/store.ts';

interface Kept {
  choice: DataChoice;
  /** The install's random ID; null while the person does not allow usage data. */
  installId: string | null;
  /** A batch went out with the ID. */
  sent: boolean;
  /** IDs this install had, which the receiver is still to be asked to forget. */
  forgetting: string[];
  /** Records let go of unsent, because too many waited, since den-kit last asked. */
  dropped: number;
}
/** The most IDs kept to be forgotten (the oldest give way). */
const MAX_FORGETTING = 50;

export interface DesktopAnalyticsOptions {
  /** The app's data folder. */
  directory: string;
  /** The receiver's address (https), such as https://example.com/v1; null when this build sends no usage data. */
  usageUrl: string | null;
  /** The email address where a person asks to see or delete their usage data; usage data needs one. */
  contact: string | null;
  /** The app's version, the OS (macOS 26.2) and the CPU type (arm64), sent with each launch's records. */
  version: string;
  os: string;
  arch: string;
  /** Sends one request (desktop/usage/sender.ts). */
  post?: Post;
  now?: () => Date;
  timers?: Timers;
  /** The most records kept waiting. */
  maxStored?: number;
}

/** The OS as sent with usage records, such as macOS 26.2 or Windows 10.0.26100. */
export function osName(platform: string, version: string): string {
  const name =
    { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }[platform as 'darwin'] ?? platform;
  return `${name} ${version.replace(/\.0$/, '')}`;
}

/** Which den-kit a launch ran in, as its usage records say (src/host/usage-batch.ts): what does not fit there is cut away. */
export function usageApp(version: string, os: string, arch: string): UsageApp {
  const only = (text: string, other: RegExp, most: number) =>
    text.replace(other, '').slice(0, most);
  const words = os
    .split(/\s+/)
    .map(word => only(word, /[^A-Za-z0-9._-]/g, 48))
    .filter(Boolean)
    .slice(0, 4);
  return {
    version: only(version, /[^A-Za-z0-9._+-]/g, 32) || '0',
    os: words.join(' ').slice(0, 48).trim() || 'unknown',
    arch: only(arch, /[^A-Za-z0-9_-]/g, 16) || 'unknown',
    host: 'desktop',
  };
}

/**
 * Usage records go to an https address without a query or sign-in details, and a person must
 * have somewhere to ask about their data. The address comes back without a slash at its end.
 */
export function usageConfig(
  usageUrl: unknown,
  contact: unknown,
): { usageUrl: string; contact: string } | null {
  if (typeof usageUrl !== 'string' || typeof contact !== 'string') return null;
  let url: URL;
  try {
    url = new URL(usageUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.search || url.hash || url.username || url.password)
    return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact)
    ? { usageUrl: url.href.replace(/\/+$/, ''), contact }
    : null;
}

const isId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

function read(file: string): Kept {
  try {
    const kept = JSON.parse(readFileSync(file, 'utf8')) as Partial<Kept>;
    const choice: DataChoice = {};
    for (const kind of DATA_KINDS)
      if (typeof kept.choice?.[kind] === 'boolean') choice[kind] = kept.choice[kind];
    const installId = choice.usage === true && isId(kept.installId) ? kept.installId : null;
    return {
      choice,
      installId,
      sent: installId !== null && kept.sent === true,
      forgetting: Array.isArray(kept.forgetting)
        ? [...new Set(kept.forgetting.filter(isId))].slice(-MAX_FORGETTING)
        : [],
      dropped:
        typeof kept.dropped === 'number' && Number.isSafeInteger(kept.dropped) && kept.dropped > 0
          ? kept.dropped
          : 0,
    };
  } catch {
    return { choice: {}, installId: null, sent: false, forgetting: [], dropped: 0 };
  }
}

export class DesktopAnalytics {
  /** The kinds this build can send, in the order den-kit asks about them. */
  readonly kinds: DataKind[];
  readonly contact: string | null;
  private readonly options: DesktopAnalyticsOptions;
  private readonly file: string;
  /** The records that wait and what sends them; null when this build sends no usage data. */
  private readonly store: UsageStore | null = null;
  private readonly sender: UsageSender | null = null;
  private kept: Kept;

  constructor(options: DesktopAnalyticsOptions) {
    this.options = options;
    const usage = usageConfig(options.usageUrl, options.contact);
    this.contact = usage?.contact ?? null;
    this.kinds = DATA_KINDS.filter(kind => kind === 'usage' && !!usage);
    this.file = join(options.directory, 'analytics.json');
    this.kept = read(this.file);
    if (!usage) return;
    // Allowed usage data always has an ID to go out with.
    if (this.kept.choice.usage === true && !this.kept.installId)
      this.keep({ ...this.kept, installId: randomUUID(), sent: false });
    this.store = new UsageStore({
      directory: join(options.directory, 'usage'),
      app: usageApp(options.version, options.os, options.arch),
      install: () => (this.kept.choice.usage === true ? this.kept.installId : null),
      max: options.maxStored,
      dropped: records => this.keep({ ...this.kept, dropped: this.kept.dropped + records }),
    });
    this.sender = new UsageSender({
      url: usage.usageUrl,
      store: this.store,
      state: {
        install: () => (this.sendsUsage ? this.kept.installId : null),
        sending: () => {
          if (!this.kept.sent) this.keep({ ...this.kept, sent: true });
        },
        forgetting: () => this.kept.forgetting,
        forgotten: install =>
          this.keep({
            ...this.kept,
            forgetting: this.kept.forgetting.filter(id => id !== install),
          }),
      },
      post: options.post,
      now: options.now,
      timers: options.timers,
    });
    // What waited when usage data was turned off is not sent.
    if (!this.sendsUsage) this.store.clear();
  }

  private get sendsUsage() {
    return !!this.sender && this.kept.choice.usage === true && !!this.kept.installId;
  }

  /** What the page reads at start: the kinds and the contact; null when this build sends nothing. */
  runtime(): { kinds: DataKind[]; contact: string | null } | null {
    return this.kinds.length ? { kinds: [...this.kinds], contact: this.contact } : null;
  }

  choice(): DataChoice {
    return { ...this.kept.choice };
  }

  installId(): string | null {
    return this.kept.installId;
  }

  /** Keeps the person's answers for the kinds this build offers (others stay as they were). */
  choose(value: unknown) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('Invalid choice.');
    const answers = Object.entries(value);
    if (
      !answers.every(
        ([kind, on]) => this.kinds.includes(kind as DataKind) && typeof on === 'boolean',
      )
    )
      throw new Error('Invalid choice.');
    const sent = this.sendsUsage;
    const next: Kept = { ...this.kept, choice: { ...this.kept.choice, ...(value as DataChoice) } };
    if (next.choice.usage === true) next.installId ??= randomUUID();
    else if (next.installId) {
      // The receiver has nothing to forget of an ID that no batch went out with.
      if (next.sent) next.forgetting = [...next.forgetting, next.installId].slice(-MAX_FORGETTING);
      next.installId = null;
      next.sent = false;
    }
    this.write(next);
    this.kept = next;
    if (sent && !this.sendsUsage) {
      this.store?.clear();
      this.sender?.reset();
    }
  }

  /** One usage record of the launch `run`, kept to be sent while the person allows usage data; otherwise dropped. */
  record(run: unknown, record: unknown, open: unknown = false) {
    if (!isId(run) || recordProblem(record) !== null || typeof open !== 'boolean')
      throw new Error('Invalid record.');
    if (!this.sendsUsage) return;
    this.store!.add(run, record as UsageRecord, open);
    this.sender!.wake();
  }

  /** How many records were let go of unsent since this was last asked. */
  dropped(): number {
    const { dropped } = this.kept;
    if (dropped) this.keep({ ...this.kept, dropped: 0 });
    return dropped;
  }

  /** At launch: what waited since the last time goes out shortly. */
  start() {
    this.sender?.start();
  }

  /** Before quitting: one try to send what waits, given up after `timeoutMs` (what is left waits for the next launch). */
  async flush(timeoutMs: number) {
    await this.sender?.flush(timeoutMs);
  }

  dispose() {
    this.sender?.dispose();
  }

  /** Kept on disk when it can be, and in memory while den-kit runs anyway. */
  private keep(kept: Kept) {
    try {
      this.write(kept);
    } catch {
      /* the app's data folder refused the write */
    }
    this.kept = kept;
  }

  private write(kept: Kept) {
    mkdirSync(this.options.directory, { recursive: true, mode: 0o700 });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(kept), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }
}
