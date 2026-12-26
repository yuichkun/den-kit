// What a host's Consent does (docs/architecture.md, "Interfaces"): it keeps the person's answer
// about what den-kit may send, sends what the answer allows and nothing else, and has what was
// sent deleted when the answer turns to no. den-kit asks the question and shows the answer
// (src/editor/data-consent.ts) and makes the usage records (src/editor/usage/); the host keeps
// the answer, and keeps and sends the records. docs/usage-data.md says what is sent and when.
import type { UsageRecord } from './usage.ts';

/** What den-kit sends only when the person allows it: records of how it is used, and reports of its crashes. */
export const DATA_KINDS = ['usage', 'crashes'] as const;
export type DataKind = (typeof DATA_KINDS)[number];
export type DataChoice = Record<DataKind, boolean>;

/**
 * The version of the question den-kit asks (src/editor/data-consent.ts). It goes up when the question comes to
 * cover data it did not name before; a host asks again a person whose answer is to an earlier version.
 */
export const CONSENT_VERSION = 1;

/** The account could not confirm a change. Tell the person even if they need to answer again. */
export type ConsentState = { unconfirmed?: boolean } & ConsentAnswer;

type ConsentAnswer =
  /** The person has not answered this question: den-kit asks, and until then nothing is recorded or sent. */
  | { is: 'asking' }
  | {
      is: 'answered';
      /**
       * Whose answer the switches start from. A local restriction or a check still
       * in progress can leave the device sending less than the account allows.
       */
      of: 'device' | 'account';
      /** Opt-outs held only on this device, awaiting a choice about the current account. */
      localOff?: readonly DataKind[];
      /** The account's answer has not been confirmed for the current session. */
      checking?: true;
      /** An edit awaiting confirmation from the service. */
      pending?: true;
      /**
       * Usage data is on: the random ID that the records from this device carry, which the person quotes to
       * ask for their data. Null when it is off.
       */
      usage: { install: string } | null;
      crashes: boolean;
      /**
       * What this device started to send because the account's answer allows it when the device's own did
       * not, and the person has not been told of yet: den-kit tells them, then calls `told`.
       */
      untold: readonly DataKind[];
    };

/** How an install came to send usage data: the person's yes to the question or in Settings, the account's answer, or the device's own yes after a sign-out. */
export type UsageBegan = 'first' | 'settings' | 'account' | 'signout';

/** A run of usage records: from when den-kit starts to make them until it stops. */
export interface UsageRun {
  /** The run's random ID. */
  id: string;
  /** The ID of `usage` that its records are sent under. */
  install: string;
  /** How its install came to send usage data, for the first run of the install; null for the later ones. */
  began: UsageBegan | null;
  /** Record names the receiver has stopped: den-kit does not make them. */
  off: readonly string[];
  /**
   * Records of this install the host let go of unsent since the run before: too many or too old ones waited,
   * the receiver refused them, or the receiver had stopped their names.
   */
  lost: { dropped: number; invalid: number; off: number };
}

export interface Consent {
  /** What this host can send. Never empty: a host that can send nothing has no Consent. */
  readonly kinds: readonly DataKind[];
  /** Who receives usage data, as den-kit's question names them. */
  readonly receiver: string;
  /** Where the person writes to ask about their data: an email address. */
  readonly contact: string;
  /** The address of the receiver's privacy policy, which den-kit's question and Settings link to. */
  readonly policy: string;
  /** The address of the list of everything the running version sends (docs/usage-data.md), which they link to as well. */
  readonly list: string;
  /** What one ID of `usage` stands for, as den-kit's question says it: this install of the app, or this browser. */
  readonly scope: 'install' | 'browser';
  state(): Promise<ConsentState>;
  /**
   * The person's answer, to den-kit's question or changed in Settings. While they are signed in it becomes
   * their account's answer. Turning usage data off deletes what waits on this device and has what was sent
   * deleted; turning it on again starts with a new ID. It rejects when the host cannot keep the answer: the
   * answer before stays in force. Settings supplies the switch that was edited because the
   * other switch can be temporarily off while the host is checking the account.
   */
  set(choice: DataChoice, edited?: DataKind): Promise<void>;
  /** Apply local opt-outs to the confirmed account, without enabling any kind. */
  applyLocalOff?(): Promise<void>;
  /** The person has seen the notices about an unconfirmed change or what the account turned on. */
  told(): Promise<void>;
  /** The state changed: by `set` or `told`, by signing in or out, or because the account's answer changed elsewhere. */
  onChange(listener: () => void): () => void;
  /**
   * Starts a run of usage records. Null while usage data is off, while the host could not keep the ID of
   * `usage`, and while the receiver has stopped every record. A run ends when the next one starts, when the ID
   * of `usage` changes, or with the page. A run that has no record yet is given again instead of a new one.
   */
  run(): Promise<UsageRun | null>;
  /** Takes a record of the run that `run` started last. Any other record is let go. */
  record(run: string, record: UsageRecord): void;
}
