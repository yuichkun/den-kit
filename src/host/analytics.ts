// The Analytics interface (docs/architecture.md, Interfaces): what den-kit may send to improve itself,
// as the person chose. den-kit asks, makes the usage records (src/editor/usage) and hands each one
// over; the host keeps the choice and the install's random ID, keeps the records until they are
// sent, and decides where they go. What a record may hold is in usage-batch.ts; what the records
// mean for the person, and what is never sent, is in docs/usage.md (Help improve den-kit).
import type { UsageRecord } from './usage-batch.ts';

/** The kinds of data a person may let den-kit send, in the order den-kit asks about them. */
export const DATA_KINDS = ['usage', 'crashes'] as const;
export type DataKind = (typeof DATA_KINDS)[number];
/** The person's answer for each kind they were asked about; a kind they were not asked about is missing. */
export type DataChoice = Partial<Record<DataKind, boolean>>;

export interface Analytics {
  /** The kinds this host can send, in the order den-kit asks about them; never empty. */
  readonly kinds: readonly DataKind[];
  /** The email address where a person asks to see or delete the usage data sent with their ID; null without usage data. */
  readonly contact: string | null;
  choice(): Promise<DataChoice>;
  /**
   * Keeps the person's answers; sending follows them at once. Turning usage data off drops the
   * records waiting to be sent, asks the receiver to delete what was sent with the install's ID,
   * and lets go of the ID.
   */
  choose(choice: DataChoice): Promise<void>;
  /** The random ID sent with this install's usage data; null while the person does not allow usage data. */
  installId(): Promise<string | null>;
  /**
   * One usage record of the launch `run` (a random ID den-kit makes each time it starts); the
   * host keeps and sends it only while the person allows usage data. `open` marks the record of
   * something that has begun: the host holds it back, and sends it only when no record with the
   * same `seq` came after it before den-kit stopped. Settles once the host has taken the record.
   */
  record(run: string, record: UsageRecord, open?: boolean): Promise<void>;
  /** How many usage records the host let go of unsent, because it kept too many, since this was last asked. */
  dropped(): Promise<number>;
}
