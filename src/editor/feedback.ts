// The feedback a person sends to the people who make den-kit (docs/usage.md, "Send feedback"):
// the draft they write, what goes with it, and where the form is. The AI reads and writes the same
// draft through its tool (src/ai/llm-spec.ts, kit_feedback_draft); only the person sends it, from
// the form. Everything that goes is shown in the form first: the files with a check mark, and the
// diagnostics as they are sent (docs/usage-data.md, "Feedback").
import { computed, ref, shallowRef, watch } from 'vue';
import type { Account, ConversationLine, PagePicture, Picture } from '../host/index.ts';
import { mayReadAssetsInCode, workAssetUses } from '../work/asset-uses.ts';
import { withDeadline } from '../work/deadline.ts';
import { isContent, isText } from '../work/files.ts';
import type { PatchDocument } from '../work/schema.ts';
import { assetsOf, type AssetMeta } from '../work/ui.ts';
import { writeWorkFile } from '../work/work-file.ts';
import { diagnosticsOf } from './feedback-diagnostics.ts';
import { FEEDBACK_LIMITS, FeedbackError, sendFeedback } from './feedback-send.ts';
import type { KitSession } from './session.ts';

/** Which of the work's assets go with it: the ones it uses, all, none, or the ones the person picked. */
export type AssetChoice =
  | { is: 'used' | 'all' | 'none' }
  | { is: 'some'; paths: ReadonlySet<string> };

/** Where the form is. */
export type FeedbackState =
  | { is: 'closed' }
  | { is: 'writing' }
  | { is: 'sending'; text: string }
  /** It was not sent: what happened, and whether signing in is what the person can do. */
  | { is: 'failed'; text: string; signedOut: boolean };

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

/** The work's assets that a work file can carry: the ones shipped with den-kit have no contents in the work. */
export function sendableAssets(doc: PatchDocument): AssetMeta[] {
  return Object.values(assetsOf(doc.files)).filter(asset => asset.hash);
}

/** The paths of the sendable assets the work uses. */
export function usedAssets(doc: PatchDocument): Set<string> {
  const sendable = new Set(sendableAssets(doc).map(asset => asset.id));
  return new Set([...workAssetUses(doc).keys()].filter(path => sendable.has(path)));
}

const bytesOf = (assets: readonly AssetMeta[], paths: ReadonlySet<string>) =>
  assets.reduce((sum, asset) => sum + (paths.has(asset.id) ? asset.bytes : 0), 0);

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

/** About how large the work file is with those assets: its text files and the contents it carries. */
export function workBytes(doc: PatchDocument, assets: ReadonlySet<string>): number {
  let bytes = 0;
  for (const [path, file] of Object.entries(doc.files)) {
    if (isText(file)) bytes += file.text.length;
    else if (isContent(file) && file.hash && (!path.startsWith('assets/') || assets.has(path)))
      bytes += file.bytes;
  }
  return bytes;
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

/** A size as people read it. */
export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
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
  /** The page as it was when the form opened; null where the host takes no picture. */
  readonly screenshot = shallowRef<Picture | null>(null);
  /** The open work's conversation with the AI; empty when there is none. */
  readonly chat = shallowRef<readonly ConversationLine[]>([]);
  /** The form was opened by the person: it takes the keyboard. The AI's writing leaves it where it is. */
  readonly byPerson = ref(true);

  private readonly session: KitSession;
  private readonly account: Account;
  private readonly picture: PagePicture | null;
  /** The way the AI is reached, as the host names its kind; undefined where the host does not say. */
  private aiKind: string | undefined;
  private sending: AbortController | null = null;
  private keepTimer: ReturnType<typeof setTimeout> | null = null;
  private opening = false;

  constructor(session: KitSession, account: Account, picture: PagePicture | null) {
    this.session = session;
    this.account = account;
    this.picture = picture;
    const storage = session.host?.storage;
    // What was written before the page was left, as a sign-in in a browser leaves it.
    void storage
      ?.read(DRAFT_KEY)
      .then(kept => {
        if (kept && !this.text.value) this.text.value = kept;
      })
      .catch(() => {});
    watch(this.text, text => {
      if (!storage) return;
      if (this.keepTimer) clearTimeout(this.keepTimer);
      this.keepTimer = setTimeout(() => {
        void (text ? storage.write(DRAFT_KEY, text) : storage.remove(DRAFT_KEY)).catch(() => {});
      }, 400);
    });
    // The assets the person picked one by one are the open work's.
    watch(
      () => session.doc.value.id,
      () => {
        this.choice.value = null;
        this.chat.value = [];
        if (this.state.value.is !== 'closed') void this.readChat();
      },
    );
  }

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
      return 'The work is larger than 100 MiB. Attach fewer assets.';
    if (this.files.value.some(file => file.size > FEEDBACK_LIMITS.fileBytes))
      return 'A file is larger than 100 MiB. Remove it to send.';
    if (this.totalBytes.value > FEEDBACK_LIMITS.totalBytes)
      return 'This is more than 300 MiB. Attach less to send.';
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
            kind: this.aiKind,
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
    if (this.state.value.is !== 'closed' || this.opening) return;
    this.opening = true;
    try {
      this.screenshot.value = this.picture
        ? await withDeadline(3000, () => this.picture!.take(PICTURE_SIDE)).catch(() => null)
        : null;
    } finally {
      this.opening = false;
    }
    this.byPerson.value = by === 'person';
    this.state.value = { is: 'writing' };
    void this.readChat();
    void this.readAI();
  }

  /** Closes the form. The draft and what the person chose stay. Sending, if it runs, stops. */
  close(): void {
    this.sending?.abort();
    this.sending = null;
    this.state.value = { is: 'closed' };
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

  /** The draft, for the AI. */
  read(): string {
    return this.text.value;
  }
  /** The AI writes the draft: the form opens with it, so that the person reads it and sends it themselves. */
  write(text: string): void {
    this.text.value = text.slice(0, FEEDBACK_LIMITS.textLength);
    void this.open('ai');
  }

  private chatFile(): Uint8Array {
    return new TextEncoder().encode(JSON.stringify({ messages: this.chat.value }, null, 2) + '\n');
  }

  private async readChat(): Promise<void> {
    const { bridge, conversation } = this.session;
    const thread = conversation.value;
    const work = this.session.doc.value.id;
    const lines =
      bridge && thread
        ? await withDeadline(30_000, () => bridge.conversation(thread)).catch(() => null)
        : null;
    if (this.session.doc.value.id === work) this.chat.value = lines ?? [];
  }

  private async readAI(): Promise<void> {
    const connections = this.session.feature('aiConnections');
    if (connections.is !== 'available') return;
    const info = await withDeadline(10_000, () => connections.aiAccess.info()).catch(() => null);
    this.aiKind = info?.ways.find(way => way.id === info.using)?.kind;
  }

  /** Sends what the form shows. It closes the form when it is sent, and says why when it is not. */
  async send(): Promise<void> {
    if (!this.canSend.value) return;
    const controller = new AbortController();
    const { signal } = controller;
    this.sending = controller;
    this.state.value = { is: 'sending', text: 'Preparing…' };
    try {
      const files: Array<[string, Uint8Array]> = [];
      if (this.attached('screenshot'))
        files.push([FILE_NAMES.screenshot, this.screenshot.value!.data]);
      if (this.attached('work')) {
        const doc = this.session.doc.value;
        const chosen = this.chosen.value;
        // A content the work file is not given is left out of it: the assets the person did not choose.
        const carried = new Set(
          Object.entries(doc.files).flatMap(([path, file]) =>
            isContent(file) && file.hash && (!path.startsWith('assets/') || chosen.has(path))
              ? [file.hash]
              : [],
          ),
        );
        const written = await writeWorkFile(doc, hash =>
          carried.has(hash)
            ? this.session.assets.bytes(hash).catch(() => null)
            : Promise.resolve(null),
        );
        signal.throwIfAborted();
        if (written.bytes.byteLength > FEEDBACK_LIMITS.fileBytes)
          throw new FeedbackError(413, 'The work is larger than 100 MiB. Attach fewer assets.');
        files.push([FILE_NAMES.work, written.bytes]);
      }
      if (this.attached('chat')) files.push([FILE_NAMES.chat, this.chatFile()]);
      const names = this.addedNames.value;
      for (const [index, file] of this.files.value.entries()) {
        files.push([FILE_NAMES.added + names[index], new Uint8Array(await file.arrayBuffer())]);
        signal.throwIfAborted();
      }
      await sendFeedback(this.account, {
        text: this.text.value,
        diagnostics: this.diagnostics.value,
        files,
        signal,
        progress: (sent, total) => {
          this.state.value = {
            is: 'sending',
            text: sent === total ? 'Sending…' : `Uploading files… ${sent} of ${total}`,
          };
        },
      });
      if (signal.aborted) return;
      this.text.value = '';
      this.without.value = new Set();
      this.choice.value = null;
      this.files.value = [];
      this.state.value = { is: 'closed' };
      this.session.toast('info', 'Feedback sent. Thank you.');
    } catch (cause) {
      if (signal.aborted) return;
      this.state.value = {
        is: 'failed',
        text:
          cause instanceof FeedbackError
            ? cause.message
            : 'Could not send your feedback. Try again.',
        signedOut: cause instanceof FeedbackError && cause.status === 401,
      };
    } finally {
      if (this.sending === controller) this.sending = null;
    }
  }
}
