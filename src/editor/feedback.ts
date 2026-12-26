// The feedback a person sends to the people who make den-kit (docs/usage.md, "Send feedback"):
// the draft they write, what goes with it, and where the form is. The AI reads and writes the same
// draft through its tool (src/ai/llm-spec.ts, kit_feedback_draft); only the person sends it, from
// the form. Everything that goes is shown in the form first: the files with a check mark, and the
// diagnostics as they are sent (docs/usage-data.md, "Feedback").
import { computed, ref, shallowRef, watch } from 'vue';
import type { AIWay } from '../host/ai.ts';
import type { Account, ConversationLine, PagePicture, Picture } from '../host/index.ts';
import { listAssets } from '../work/asset-list.ts';
import { mayReadAssetsInCode, workAssetUses } from '../work/asset-uses.ts';
import { withDeadline } from '../work/deadline.ts';
import { isContent, isText } from '../work/files.ts';
import { serializeDocument } from '../work/persistence.ts';
import type { PatchDocument } from '../work/schema.ts';
import type { AssetMeta } from '../work/ui.ts';
import { writeWorkFile } from '../work/work-file.ts';
import { diagnosticsOf } from './feedback-diagnostics.ts';
import { FEEDBACK_LIMITS, FeedbackError, sendFeedback } from './feedback-send.ts';
import type { KitSession } from './session.ts';

/** Which of the work's assets go with it: the ones it uses, all, none, or the ones the person picked. */
export type AssetChoice =
  | { is: 'used' | 'all' | 'none' }
  | { is: 'some'; paths: ReadonlySet<string> };

/** What the form was opened with. */
interface Shown {
  /** The page as it was before the form covered it; null where the host takes no picture. */
  screenshot: Picture | null;
  /** The person opened the form, so it takes the keyboard. The AI's writing leaves the keyboard where it is. */
  byPerson: boolean;
}
/** What the form does while it shows. */
type Step =
  | { is: 'writing' }
  /** `text` says how far it is; `stop` ends it without sending. */
  | { is: 'sending'; text: string; stop(): void }
  /** It was not sent: what happened, and whether signing in is what the person can do. */
  | { is: 'failed'; text: string; signedOut: boolean };
/** Where the form is. */
export type FeedbackState =
  | { is: 'closed' }
  /** The picture of the page is being taken, before the form covers it. */
  | { is: 'opening' }
  | (Shown & Step);

/** A row of the form that the person can leave out. */
export type Row = 'screenshot' | 'work' | 'chat';

/** The assets that go with the work unasked hold at most this much together. */
export const DEFAULT_ASSET_BYTES = 10 * 1024 * 1024;
/** The names of the files a feedback is sent with. */
export const FILE_NAMES = {
  screenshot: 'screenshot.jpg',
  work: 'work.denkit',
  chat: 'ai-chat.json',
  added: 'files/',
} as const;

const DRAFT_KEY = 'den-kit:feedback-draft';
/** The most a picture of the page measures on its long side, in pixels. */
const PICTURE_SIDE = 2400;

/**
 * The work's assets that the person can send or leave out: the files they added, text ones
 * included. The ones shipped with den-kit are not theirs, and a work only names them.
 */
export function sendableAssets(doc: PatchDocument): AssetMeta[] {
  return listAssets(doc.files).filter(asset => !asset.url);
}

/** The paths of the sendable assets the work uses. */
export function usedAssets(doc: PatchDocument): Set<string> {
  const sendable = new Set(sendableAssets(doc).map(asset => asset.id));
  return new Set([...workAssetUses(doc).keys()].filter(path => sendable.has(path)));
}

/** The sizes together. Contents that two files share count once, as a work file carries them. */
const sum = (sizes: Iterable<number>) => [...sizes].reduce((total, bytes) => total + bytes, 0);
const bytesOf = (assets: readonly AssetMeta[], paths: ReadonlySet<string>) =>
  sum(
    new Map(
      assets
        .filter(asset => paths.has(asset.id))
        .map(asset => [asset.hash ?? asset.id, asset.bytes]),
    ).values(),
  );

/**
 * The assets that go with the work until the person chooses: what the work needs, when that is
 * small enough to send without asking. A work with code of its own may read any asset, so it
 * needs them all.
 */
export function defaultChoice(doc: PatchDocument): AssetChoice {
  const assets = sendableAssets(doc);
  const needs: AssetChoice = { is: mayReadAssetsInCode(doc) ? 'all' : 'used' };
  return bytesOf(assets, chosenAssets(doc, needs)) <= DEFAULT_ASSET_BYTES ? needs : { is: 'none' };
}

/** The paths of the assets a choice sends, among the ones the work has now. */
export function chosenAssets(doc: PatchDocument, choice: AssetChoice): Set<string> {
  const all = sendableAssets(doc).map(asset => asset.id);
  if (choice.is === 'some') {
    const { paths } = choice;
    return new Set(all.filter(path => paths.has(path)));
  }
  if (choice.is === 'all') return new Set(all);
  return choice.is === 'none' ? new Set() : usedAssets(doc);
}

/**
 * The work as it is sent: without the assets the person left out. A work file carries every
 * file of the record it is written from, so the record itself leaves them out.
 */
export function workToSend(doc: PatchDocument, assets: ReadonlySet<string>): PatchDocument {
  const left = new Set(
    sendableAssets(doc)
      .map(asset => asset.id)
      .filter(path => !assets.has(path)),
  );
  return {
    ...doc,
    files: Object.fromEntries(Object.entries(doc.files).filter(([path]) => !left.has(path))),
  };
}

/** About how large the work file is with those assets: its record and the contents it carries. */
export function workBytes(doc: PatchDocument, assets: ReadonlySet<string>): number {
  const { files } = workToSend(doc, assets);
  // The record's text files are counted one by one below: they can hold megabytes, and the
  // rest of the record is small enough to write out whenever the work changes.
  let bytes = serializeDocument({ ...doc, files: {} }).length;
  const contents = new Map<string, number>();
  for (const file of Object.values(files)) {
    if (isText(file)) bytes += file.text.length;
    else if (isContent(file) && file.hash) contents.set(file.hash, file.bytes);
  }
  return bytes + sum(contents.values());
}

/** The names the added files are sent under: a name that comes twice gets a number. */
export function addedNames(files: readonly File[]): string[] {
  const taken = new Set<string>();
  return files.map(file => {
    const dot = file.name.lastIndexOf('.');
    const [stem, extension] =
      dot > 0 ? [file.name.slice(0, dot), file.name.slice(dot)] : [file.name, ''];
    let name = file.name || 'file';
    for (let n = 2; taken.has(name); n++) name = `${stem} ${n}${extension}`;
    taken.add(name);
    return name;
  });
}

export class Feedback {
  readonly state = shallowRef<FeedbackState>({ is: 'closed' });
  /** The draft. It stays when the form closes, and on this device until it is sent. */
  readonly text = ref('');
  /** The rows the person took the check mark off. */
  readonly without = shallowRef<ReadonlySet<Row>>(new Set());
  /** The assets that go with the work; null until the person chooses. */
  readonly choice = shallowRef<AssetChoice | null>(null);
  /** The files the person added. */
  readonly files = shallowRef<readonly File[]>([]);
  /** The open work's conversation with the AI, as the runtime keeps it; empty when there is none. */
  readonly chat = shallowRef<readonly ConversationLine[]>([]);
  /** The way the AI is reached, as the host names its kind; undefined where the host does not say. */
  private readonly aiKind = shallowRef<AIWay['kind']>();
  /** The plugin screen as it was drawn for a work (null: it could not be drawn, or is being drawn). */
  private readonly drawn = shallowRef<{ of: PatchDocument; png: Uint8Array | null } | null>(null);

  /**
   * Keeps the draft on this device now. It is kept a moment after every change; the form asks for
   * it at once before the page can be left, as a sign-in in a browser leaves it.
   */
  readonly keep: () => void;

  private readonly session: KitSession;
  private readonly account: Account;
  private readonly picture: PagePicture | null;
  private draftKnown: boolean;

  constructor(session: KitSession, account: Account, picture: PagePicture | null) {
    this.session = session;
    this.account = account;
    this.picture = picture;
    const storage = session.host?.storage;
    this.draftKnown = !storage;
    // What was written before the page was left, as a sign-in in a browser leaves it.
    void storage
      ?.read(DRAFT_KEY)
      .then(kept => {
        if (kept && !this.text.value) this.text.value = kept;
        this.draftKnown = true;
      })
      .catch(() => {});
    let waiting: ReturnType<typeof setTimeout> | undefined;
    this.keep = () => {
      clearTimeout(waiting);
      const text = this.text.value;
      void (text ? storage?.write(DRAFT_KEY, text) : storage?.remove(DRAFT_KEY))
        ?.then(() => {
          this.draftKnown = true;
        })
        .catch(() => {});
    };
    watch(this.text, () => {
      clearTimeout(waiting);
      waiting = setTimeout(this.keep, 400);
    });
    // The assets the person picked one by one are the open work's.
    watch(
      () => session.doc.value.id,
      () => {
        this.choice.value = null;
        this.chat.value = [];
      },
    );
    // The conversation is read while the form shows: when it opens, and again when the work or
    // what was said changes, so that the row counts what goes.
    watch(
      () => {
        if (!this.shown.value) return null;
        const said = session.requests?.history.value.findLast(
          request => request.status !== 'working' && request.status !== 'thinking',
        );
        return `${session.doc.value.id} ${session.conversation.value} ${said?.id}`;
      },
      (showing, _, onCleanup) => {
        if (!showing) return;
        // A read that another one follows, as when the runtime moves the work to another
        // conversation, is of what the form no longer shows.
        let current = true;
        onCleanup(() => {
          current = false;
        });
        void this.readChat(() => current);
      },
    );
  }

  /** What the form was opened with; null while it does not show. */
  readonly shown = computed<Shown | null>(() => {
    const state = this.state.value;
    return state.is === 'closed' || state.is === 'opening'
      ? null
      : { screenshot: state.screenshot, byPerson: state.byPerson };
  });
  /** The page as it was when the form opened; null where the host takes no picture. */
  readonly screenshot = computed(() => this.shown.value?.screenshot ?? null);
  /** A picture of the open work's plugin screen, for the work's row; null until it is drawn. */
  readonly workPicture = computed(() => {
    const drawn = this.drawn.value;
    return drawn?.of.id === this.session.doc.value.id ? drawn.png : null;
  });

  /** The assets a work file can carry, the ones the work uses first. */
  readonly assets = computed(() => {
    const used = this.used.value;
    return sendableAssets(this.session.doc.value).sort(
      (a, b) => Number(used.has(b.id)) - Number(used.has(a.id)) || a.id.localeCompare(b.id),
    );
  });
  readonly used = computed(() => usedAssets(this.session.doc.value));
  /** The work has code of its own, which may read any asset: den-kit cannot tell which it uses. */
  readonly codeReads = computed(() => mayReadAssetsInCode(this.session.doc.value));
  /** The choice in effect: the person's, or the one den-kit makes until they choose. */
  readonly choosing = computed<AssetChoice>(
    () => this.choice.value ?? defaultChoice(this.session.doc.value),
  );
  readonly chosen = computed(() => chosenAssets(this.session.doc.value, this.choosing.value));
  readonly chosenBytes = computed(() => bytesOf(this.assets.value, this.chosen.value));
  readonly workBytes = computed(() => workBytes(this.session.doc.value, this.chosen.value));
  /** The parts of the work that the work file carries, as the form names them. */
  readonly parts = computed(() => {
    const doc = this.session.doc.value;
    const code = Object.entries(doc.files).some(
      ([path, file]) => !path.startsWith('assets/') && isText(file),
    );
    return code ? ['Sound', 'UI', 'Code'] : ['Sound', 'UI'];
  });
  /** The requests the person made in the conversation. */
  readonly requests = computed(() => this.chat.value.filter(line => line.who === 'person').length);
  readonly chatBytes = computed(() => (this.chat.value.length ? this.chatFile().byteLength : 0));
  readonly addedNames = computed(() => addedNames(this.files.value));

  /** Whether a row goes with the feedback: it is there, and the person left its check mark. */
  attached(row: Row): boolean {
    if (this.without.value.has(row)) return false;
    if (row === 'screenshot') return this.screenshot.value !== null;
    if (row === 'chat') return this.chat.value.length > 0;
    return true;
  }
  /** Everything that goes, in bytes. */
  readonly totalBytes = computed(
    () =>
      (this.attached('screenshot') ? this.screenshot.value!.data.byteLength : 0) +
      (this.attached('work') ? this.workBytes.value : 0) +
      (this.attached('chat') ? this.chatBytes.value : 0) +
      this.files.value.reduce((sum, file) => sum + file.size, 0),
  );
  /** Why the feedback cannot be sent as it is, in the form's words; empty when it can. */
  readonly problem = computed(() => {
    if (this.attached('work') && this.workBytes.value > FEEDBACK_LIMITS.fileBytes)
      return 'The work is larger than 100 MB. Attach fewer assets.';
    if (this.files.value.some(file => file.size > FEEDBACK_LIMITS.fileBytes))
      return 'A file is larger than 100 MB. Remove it to send.';
    if (this.totalBytes.value > FEEDBACK_LIMITS.totalBytes)
      return 'This is more than 300 MB. Attach less to send.';
    if (this.text.value.length > FEEDBACK_LIMITS.textLength)
      return `Shorten your text to ${FEEDBACK_LIMITS.textLength.toLocaleString('en')} characters.`;
    return '';
  });
  readonly canSend = computed(
    () =>
      !this.problem.value &&
      this.text.value.trim() !== '' &&
      (this.state.value.is === 'writing' || this.state.value.is === 'failed'),
  );

  /** What den-kit says about itself and the device, as the form shows it and as it is sent. */
  readonly diagnostics = computed(() => {
    const s = this.session;
    const ai = s.bridge?.state.value;
    const runtime = ai?.connection === 'online' ? ai.runtime : null;
    const compile = s.compile.value;
    const ctx = s.engine.ctx;
    return diagnosticsOf({
      build: s.host?.build,
      about: s.host?.about,
      page: {
        language: navigator.language,
        cores: navigator.hardwareConcurrency,
        window: [window.innerWidth, window.innerHeight],
      },
      sound: {
        state: ctx?.state ?? 'none',
        rate: ctx?.sampleRate,
        latency: ctx ? (ctx.baseLatency || 0) + (ctx.outputLatency || 0) : undefined,
        midiInputs: s.midiInputs.value,
        stopped: s.soundStopped.value,
      },
      ai: ai
        ? {
            kind: this.aiKind.value,
            model: runtime?.state === 'ok' ? runtime.model : undefined,
            state: runtime ? runtime.state : ai.connection,
          }
        : null,
      state: {
        view: s.seeing.value.view,
        compile: compile.is,
        compileError: compile.is === 'error' ? compile.message : undefined,
        issues: s.issues.value.map(issue => issue.message),
        codeTools: s.pod?.status.value.is,
      },
    });
  });

  /**
   * Opens the form. The picture of the page is taken first, so that the form is not in it. The
   * form opened by the AI's writing leaves the keyboard where it is.
   */
  async open(by: 'person' | 'ai' = 'person'): Promise<void> {
    if (this.state.value.is !== 'closed') return;
    const opening = { is: 'opening' } as const;
    this.state.value = opening;
    const { picture } = this;
    const screenshot = picture
      ? await withDeadline(3000, () => picture.take(PICTURE_SIDE)).catch(() => null)
      : null;
    // Closed again while the picture was taken.
    if (this.state.value !== opening) return;
    this.state.value = { is: 'writing', screenshot, byPerson: by === 'person' };
    void this.readAI();
    void this.drawWork();
  }

  /** Moves the form that shows to another step. */
  private step(step: Step): void {
    const shown = this.shown.value;
    if (shown) this.state.value = { ...shown, ...step };
  }

  /** Draws the plugin screen for the work's row. It takes seconds, so the picture is kept until the work changes. */
  private async drawWork(): Promise<void> {
    const doc = this.session.doc.value;
    if (this.drawn.value?.of === doc) return;
    // The picture of the same work as it was stays until the new one is drawn.
    const before = this.drawn.value?.of.id === doc.id ? this.drawn.value.png : null;
    this.drawn.value = { of: doc, png: before };
    const look = await this.session.look({ picture: true, maxBytes: 400_000 }).catch(() => null);
    if (this.drawn.value?.of === doc) this.drawn.value = { of: doc, png: look?.png ?? before };
  }

  /** Closes the form. The draft and what the person chose stay. Sending, if it runs, stops. */
  close(): void {
    const state = this.state.value;
    if (state.is === 'sending') state.stop();
    this.state.value = { is: 'closed' };
  }

  /** The person signed in: what was not sent for want of it can be sent. */
  signedIn(): void {
    const state = this.state.value;
    if (state.is === 'failed' && state.signedOut) this.step({ is: 'writing' });
  }

  /** Stops sending. The form stays as it was before. */
  cancel(): void {
    const state = this.state.value;
    if (state.is !== 'sending') return;
    state.stop();
    this.step({ is: 'writing' });
  }

  /** Puts a check mark on a row or takes it off. */
  toggle(row: Row, on: boolean): void {
    const without = new Set(this.without.value);
    if (on) without.delete(row);
    else without.add(row);
    this.without.value = without;
  }

  /** Puts a check mark on one asset or takes it off: from then on the person's own set goes. */
  pick(path: string, on: boolean): void {
    const paths = new Set(this.chosen.value);
    if (on) paths.add(path);
    else paths.delete(path);
    this.choice.value = { is: 'some', paths };
  }

  add(files: readonly File[]): void {
    this.files.value = [...this.files.value, ...files];
  }
  remove(index: number): void {
    this.files.value = this.files.value.filter((_, i) => i !== index);
  }

  /** The AI can edit only a loaded draft that the person is not sending. */
  read(): string | null {
    return this.draftKnown && this.state.value.is !== 'sending' ? this.text.value : null;
  }
  /** The AI writes the draft: the form opens with it, so that the person reads it and sends it themselves. */
  write(text: string): void {
    this.text.value = text.slice(0, FEEDBACK_LIMITS.textLength);
    void this.open('ai');
  }

  private chatFile(): Uint8Array {
    return new TextEncoder().encode(JSON.stringify({ messages: this.chat.value }, null, 2) + '\n');
  }

  /** Reads the open work's conversation, and keeps it while `current` says the read still counts. */
  private async readChat(current: () => boolean): Promise<void> {
    const { bridge, conversation } = this.session;
    const thread = conversation.value;
    const lines =
      bridge && thread
        ? await withDeadline(30_000, () => bridge.conversation(thread)).catch(() => null)
        : null;
    if (current()) this.chat.value = lines ?? [];
  }

  private async readAI(): Promise<void> {
    const connections = this.session.feature('aiConnections');
    if (connections.is !== 'available') return;
    const info = await withDeadline(10_000, () => connections.aiAccess.info()).catch(() => null);
    this.aiKind.value = info?.ways.find(way => way.id === info.using)?.kind;
  }

  /**
   * Sends what the form shows as the person pressed Send: the work, the conversation and the
   * diagnostics are taken at once, so that they belong together even when the person goes on
   * working while the files are prepared. It closes the form when it is sent, and says why when
   * it is not.
   */
  async send(): Promise<void> {
    if (!this.canSend.value) return;
    const controller = new AbortController();
    const { signal } = controller;
    const stop = () => controller.abort();
    const text = this.text.value;
    const screenshot = this.attached('screenshot') ? this.screenshot.value : null;
    const work = this.attached('work')
      ? workToSend(this.session.doc.value, this.chosen.value)
      : null;
    const chat = this.attached('chat') ? this.chatFile() : null;
    const names = this.addedNames.value;
    const added = this.files.value.map((file, index) => [names[index]!, file] as const);
    const diagnostics = this.diagnostics.value;
    this.step({ is: 'sending', text: 'Preparing…', stop });
    try {
      const files: Array<[string, Uint8Array]> = [];
      if (screenshot) files.push([FILE_NAMES.screenshot, screenshot.data]);
      if (work) {
        const written = await writeWorkFile(work, hash =>
          this.session.assets.bytes(hash).catch(() => null),
        );
        signal.throwIfAborted();
        if (written.bytes.byteLength > FEEDBACK_LIMITS.fileBytes)
          throw new FeedbackError(413, 'The work is larger than 100 MB. Attach fewer assets.');
        files.push([FILE_NAMES.work, written.bytes]);
      }
      if (chat) files.push([FILE_NAMES.chat, chat]);
      for (const [name, file] of added) {
        files.push([FILE_NAMES.added + name, new Uint8Array(await file.arrayBuffer())]);
        signal.throwIfAborted();
      }
      this.step({ is: 'sending', text: 'Sending…', stop });
      await sendFeedback(this.account, {
        text,
        diagnostics,
        files,
        signal,
        progress: (sent, total) => {
          if (signal.aborted) return;
          this.step({
            is: 'sending',
            text: sent === total ? 'Sending…' : `Uploading files… ${sent} of ${total}`,
            stop,
          });
        },
      });
      if (signal.aborted) return;
      // Clear only the text that was sent.
      if (this.text.value === text) this.text.value = '';
      this.without.value = new Set();
      this.choice.value = null;
      this.files.value = [];
      this.state.value = { is: 'closed' };
      this.session.toast('info', 'Feedback sent. Thank you.');
    } catch (cause) {
      if (signal.aborted) return;
      this.step({
        is: 'failed',
        text:
          cause instanceof FeedbackError
            ? cause.message
            : 'Could not send your feedback. Try again.',
        signedOut: cause instanceof FeedbackError && cause.status === 401,
      });
    }
  }
}
