// The editing session: the one document the browser owns, its history, the
// compile→audio pipeline and the hooks the AI plugs into. Every change goes
// through commit() with an author, so humans and AI edit the same way.
import { shallowRef, ref, computed, markRaw, triggerRef, watch, type ShallowRef } from 'vue';
import { withDeadline } from '../work/deadline.ts';
import { catalog } from '../sound/blocks/index.ts';
import {
  currentAssets,
  currentValues,
  generate,
  steppedParams,
  type Generated,
} from '../sound/codegen.ts';
import { SOUND_RATE, decodedAsset, type AssetLoad } from '../sound/assets.ts';
import {
  History,
  commit as commitWork,
  type Author,
  type CommitOptions,
  type Transaction,
} from '../work/history.ts';
import { describeKey } from '../work/changes.ts';
import {
  applyIntents,
  isStructural,
  OpError,
  replaceOps,
  type Intent,
  type ResolvedOp,
} from '../work/ops.ts';
import {
  emptyDocument,
  randomId,
  type PartDef,
  type PatchDocument,
  type XY,
} from '../work/schema.ts';
import { faceGroup } from '../work/face.ts';
import { usesOf } from '../work/parts.ts';
import {
  FaceError,
  faceFromPlugin,
  faceIntents,
  faceOnPlugin,
  screenPartIntents,
} from '../screen/faces.ts';
import {
  bundleHash,
  diffBundles,
  emptyLibrary,
  extractBundle,
  latest,
  libraryAssets,
  mergeLibrary,
  parseLibrary,
  placedUnchanged,
  removeFromLibrary,
  saveToLibrary,
  serializeLibrary,
  sourceEntry,
  versionOf,
  type BundleDiff,
  type Library,
  type MyPart,
  type MyPartVersion,
} from '../work/library.ts';
import { validate } from '../work/validate.ts';
import type { Issue } from '../work/issues.ts';
import { starter, type StarterId } from '../work/starters.ts';
import { lookIntents, type Work } from '../screen/showcase/index.ts';
import {
  CompileClient,
  CompileFailure,
  compileInputs,
  type CompileClientOptions,
} from '../sound/compile/compile-client.ts';
import type { Artifact } from '../sound/compile/protocol.ts';
import { keepOutput, savedOutput } from './output.ts';
import type { OutputSettings } from '../work/output.ts';
import {
  AudioEngine,
  type AudioFailure,
  type EngineState,
  type TestSignal,
} from '../sound/audio-engine.ts';
import { listenToMidi } from '../sound/midi-input.ts';
import {
  makeSaveRecord,
  readSaveRecord,
  parseDocument,
  serializeDocument,
  type Refusal,
} from '../work/persistence.ts';
import CompilerWorker from '../sound/compile/compiler.worker.ts?worker';
import { AssetStore, assetName } from '../work/asset-store.ts';
import {
  SOUND_FORMATS,
  WORK_LIMITS,
  overLimits,
  totalBytes,
  isContent,
  isOtherSound,
  typeOfPath,
} from '../work/files.ts';
import {
  readWorkFile,
  writeAutosaveCopy,
  writeWorkFile,
  type PlayableBuild,
} from '../work/work-file.ts';
import { samplerNode } from './sampler.ts';
import { buildPlayable, playableSnapshot, type PlayableSnapshot } from './playable.ts';
import { PARTS_FOLDER } from '../work/playable.ts';
import { lookAt, type LookResult } from '../screen/look.ts';
import {
  assetFile,
  assetFontFamilies,
  assetSource,
  isFontAsset,
  MAX_ASSET_BYTES,
  type AssetMeta,
  assetsOf,
} from '../work/ui.ts';
import type { Host, HostAudio, OpenedFile } from '../host/index.ts';
import { elementCapture, videoFile } from './record/abilities.ts';
import { Recorder } from './record/recorder.ts';
import { beginTake } from './record/takes.ts';
import { saveFile } from './save-file.ts';
import {
  EVERYONE_HAS,
  availability,
  type Availability,
  type Environment,
  type Feature,
} from '../host/availability.ts';
import type { AI } from '../host/ai.ts';
import { macKeys, type KeyNames } from '../host/keys.ts';
import type { AiRequests } from '../ai/requests.ts';
import type { LlmController } from '../ai/llm.ts';
import type { Seeing } from '../ai/seeing.ts';
import { MARK_COLORS, type Box, type Mark, type SketchView } from '../ai/sketch.ts';
/** What drawing on a view does: a mark kind, or rubbing marks out. */
export type InkTool = Mark['kind'] | 'eraser';
import { Feedback } from './feedback.ts';
import { ScreenShare } from './screen-share.ts';
import { CONVERSATION_KEY, WorkLock } from './work-lock.ts';
import type { PodSession } from '../workspace/pod-session.ts';
import type { CodeParts } from './code-parts.ts';
import { compileFacts, importFacts } from './usage/facts.ts';
import type { Place, Usage } from './usage/recorder.ts';

/** Where the sound of the work as it is stands. Only a refusal has something to say: the reason. */
export type CompileState =
  | { is: 'idle' | 'waiting' | 'compiling' | 'ok' | 'empty' }
  | { is: 'error'; message: string };
export interface Toast {
  id: number;
  kind: 'info' | 'warn' | 'error';
  text: string;
  recordKey?: string;
}
export interface AutosaveCopy {
  taken: number;
  raw: string;
}
export interface TransactionListener {
  (tx: Transaction, doc: PatchDocument): void;
}
export interface HistoryListener {
  (kind: 'undo' | 'redo', tx: Transaction): void;
}

/** The editor's own records in the host's storage (the work, the person's parts, the stylus setting). */
export const RECORD_PREFIX = 'den-kit:editor:';
export const AUTOSAVE_KEY = `${RECORD_PREFIX}work`;
const COPY_PREFIX = `${AUTOSAVE_KEY}:broken:`;
/** A work's ID is also the key for permissions and its disk, including after a restart. */
function newWorkId() {
  const uuid = globalThis.crypto?.randomUUID?.();
  return uuid ? `patch-${uuid}` : randomId('patch');
}
type NamedBlob = Blob & { name?: string };
interface AssetPlacement {
  label?: string;
  soundsOnly?: boolean;
  intents: (asset: AssetMeta, index: number, file: NamedBlob) => Intent[];
  onCreated?: (ids: string[]) => void;
}
/** My parts: saved parts every patch can place (kept apart from any one patch). */
export const MY_PARTS_KEY = `${RECORD_PREFIX}my-parts`;
const MY_PARTS_NOT_SAVED =
  'My parts could not be saved. Remove parts you no longer need and try again, or export My parts to a file.';
/** Whether a stylus draws where it touches nothing ("off" when the person turned it off). */
const STYLUS_KEY = `${RECORD_PREFIX}stylus-draws`;
type PlacedMarks = Array<{ mark: Mark; at: number }>;
type NoteEdit = Pick<Mark, 'text' | 'rect'>;
/** One change in the sketch's undo history, scoped to its view and place. */
type MarkStep =
  | { drew: string; rubbed?: PlacedMarks }
  | { rubbed: PlacedMarks }
  | { edited: string; before: NoteEdit; after: NoteEdit };
/** How many changes to a sketch ⌘Z can take back. */
const MARK_STEPS = 100;

export interface StorageLike {
  /** Names of the records read at startup. */
  recordKeys?(): string[];
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  /** Read a key again, when another window may have changed it. */
  refresh?(key: string): Promise<void>;
  /** Whether the last change to a key reached the storage, for a storage that writes later (a setItem that does not throw). */
  kept?(key: string): Promise<boolean>;
  flush?(): Promise<void>;
}

export class KitSession {
  readonly catalog = catalog;
  readonly doc = shallowRef<PatchDocument>(emptyDocument('Untitled'));
  readonly history = markRaw(new History());
  /** The open work is this window's alone (another window holding it is refused). */
  readonly lock: Pick<WorkLock, 'claim' | 'release'>;
  /** Why this window cannot open the editor. A refused window saves nothing. */
  readonly refused = ref<string | null>(null);
  readonly historyVersion = ref(0);
  /** My parts, as last read from storage. */
  readonly myParts = shallowRef<Library>(emptyLibrary());
  readonly selection = ref<string[]>([]);
  /** The runtime's id of the open work's AI conversation (null: none yet). */
  readonly conversation = ref<string | null>(null);
  /** Cables selected in the Sound view (they can be attached to an AI request too). */
  readonly edgeSelection = ref<string[]>([]);
  /** The person is editing the plugin screen (so "darker" means the screen, not the sound). */
  readonly screenFocus = ref(false);
  /** The part being edited: the chain of uses entered from the main patch (empty: the main patch). */
  readonly partPath = ref<string[]>([]);
  /** Hear only this part (a chain of uses from the main patch), or everything (null). */
  readonly solo = ref<string[] | null>(null);
  /** The part the Sound view shows (undefined: the main patch). */
  readonly scope = computed(() => {
    const last = this.partPath.value.at(-1);
    return last ? this.doc.value.nodes[last]?.part : undefined;
  });
  readonly compile = shallowRef<CompileState>({ is: 'idle' });
  readonly compileIssues = shallowRef<Issue[]>([]);
  readonly wasmBytes = ref(0);
  readonly engineState = ref<EngineState>('off');
  readonly engineMessage = ref('Audio is off.');
  /** Why the sound does not run, where the engine knows (for usage records). */
  readonly engineFailure = shallowRef<AudioFailure | null>(null);
  readonly toasts = ref<Toast[]>([]);
  readonly output = shallowRef(savedOutput());
  readonly healthMuted = ref(false);
  /** Shown as a banner while the safety stage keeps the output muted. */
  readonly healthMessage = ref('');
  /** ⌘. stopped the sound, and nothing has brought it back yet. */
  readonly soundStopped = ref(false);
  /** Notes held from the on-screen keyboard, the computer keyboard or MIDI (for the keyboard display). */
  readonly heldNotes = ref<number[]>([]);
  readonly midiState = ref<'off' | 'on' | 'denied' | 'unsupported'>('off');
  /** How many MIDI inputs are connected. */
  readonly midiInputs = ref(0);
  /** What an effect patch hears (test material or the audio input); the audio input from the start where a host runs the audio. */
  readonly input = ref<TestSignal>('chords');
  readonly generated = shallowRef<Generated>(generate(this.doc.value, catalog));
  readonly validation = computed(() => validate(this.doc.value, catalog));
  readonly issues = computed<Issue[]>(() => [
    ...this.validation.value.issues,
    ...this.compileIssues.value,
    ...this.generated.value.issues.filter(
      i => i.code === 'solo-silent' || i.code === 'solo-missing',
    ),
  ]);
  readonly engine: AudioEngine;
  compiler: CompileClient;
  private readonly compilerOptions: CompileClientOptions;
  /** The host's AI; null when the editor runs without one (tests). */
  bridge: AI | null = null;
  /** What the host provides (src/host); null in unit tests. */
  readonly host: Host | null;
  /** What den-kit's features are checked against (src/host/availability.ts). */
  private readonly environment: ShallowRef<Environment>;
  /** Recording the work's sound and screen (src/editor/record). */
  readonly recorder: Recorder;
  /** The feedback the person can send to the people who make den-kit (feedback.ts); null where the host has no account. */
  readonly feedback: Feedback | null;
  /** The audio of a host that runs den-kit's sound inside its own (src/host, HostAudio). */
  private readonly hostAudio: HostAudio | null;
  /** The host's names of the keys, for the shortcuts den-kit shows; a Mac's where there is no host (unit tests and stories). */
  readonly keys: KeyNames;
  /** The LLM request history; null when not wired (unit tests). */
  requests: AiRequests | null = null;
  /** The LLM path (provided by the host); null when not wired. */
  llm: LlmController | null = null;
  /** The pod (BrowserPod): the screen project's workbench for the AI and the person; null when not wired (unit tests). */
  pod: PodSession | null = null;
  /** Where the code parts run and what the person allowed them; null when not wired (unit tests). */
  codeParts: CodeParts | null = null;
  /** Makes the usage records (src/editor/usage); null when not wired (unit tests and stories). */
  usage: Usage | null = null;
  /** What the person is looking at: the view and the plugin's mode (the editor keeps it up to date). */
  readonly seeing = shallowRef<Seeing>({ view: 'sound', edit: false, full: false });
  /** The view on screen adds what only it knows (the Sound view's zoom and the modules in sight; the plugin's scale). */
  viewDetails: (() => Partial<Seeing>) | null = null;
  /** Whether the editor's side panels are open (the editor says), for usage records. */
  panelsOpen: (() => { inspector: boolean; ai: boolean }) | null = null;
  /** The start screen is showing (the editor keeps it up to date): `first` when it opened because no work could be restored. */
  readonly startShown = shallowRef<{ first: boolean } | null>(null);
  /** Give the current view a chance to protect an unkept draft before navigation. */
  canLeave = () => true;
  /** The Sound view adds where its modules are drawn (boxes in the patch's positions), for reading sketches; out of sight, where they are now at the sizes it last drew. */
  patchBoxes: (() => Record<string, Box>) | null = null;
  /** The pan and zoom the Sound view opens the patch at: as the person left it for another view, or null to fit the patch in view. */
  patchView: () => { x: number; y: number; zoom: number } | null = () => null;
  /** Pictures of den-kit as the person sees it, once they let the AI see the screen. */
  readonly screen: ScreenShare;
  /** The person's rough sketch over each view: marks for the AI, not part of the work and not in the undo history. */
  readonly sketch = shallowRef<Record<SketchView, Mark[]>>({ plugin: [], patch: [] });
  /** Drawing on the view: the tool in hand (null: not drawing). */
  readonly inking = ref<InkTool | null>(null);
  readonly inkColor = ref<string>(MARK_COLORS[0]);
  /** Keep marks after the AI has dealt with them. */
  readonly inkPinned = ref(false);
  /** A stylus draws where it touches nothing on a view, without picking the pen first (kept in the browser). */
  readonly stylusDraws = ref(true);
  private stylusTold = false;
  /** Marks sent with a request (dimmed until it ends): mark id → request id. */
  readonly sentMarks = shallowRef<Record<string, string>>({});
  /** The sketch's own undo history, per view and place (never the work's). */
  private readonly markSteps = shallowRef<Record<string, { done: MarkStep[]; undone: MarkStep[] }>>(
    {},
  );
  /** Increments whenever the whole document is replaced (load, import, recall, and undoing or redoing one) so views can re-fit. */
  readonly loadEpoch = ref(0);
  /** Undo, redo and changing works cancel unfinished file imports. Ordinary edits can coexist. */
  private historyMoves = 0;
  get importEpoch() {
    return this.loadEpoch.value + this.historyMoves;
  }
  readonly importProgress = ref('');
  readonly importing = computed(() => !!this.importProgress.value);
  readonly addingFiles = shallowRef(new Map<symbol, string>());
  readonly importWarnings = shallowRef<string[]>([]);
  readonly loadingAssets = shallowRef<ReadonlySet<string>>(new Set());
  /** Where the bytes of the work's assets are kept (the host's storage), and the URLs the page shows them with. */
  readonly assets: AssetStore;
  readonly assetUrls = shallowRef<Record<string, string>>({});
  /** What each path's URL was made from: its contents' hash, or where den-kit ships the file. */
  private assetSources = new Map<string, string>();
  /** The font faces each path has registered with the page. */
  private fontFaces = new Map<string, FontFace[]>();
  private listeners = new Set<TransactionListener>();
  private historyListeners = new Set<HistoryListener>();
  /** By the step of a fresh start: the id of the work on its other side (undoing or redoing the step swaps them). */
  private workBack = new Map<string, string>();
  /** Each work's conversation as this window last knew it: a work opened again (undo, redo) has it at once. */
  private conversations = new Map<string, string | null>();
  private compileSerial = 0;
  private compileTimer: ReturnType<typeof setTimeout> | null = null;
  private autosaveHeld: boolean;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private saveMaxTimer: ReturnType<typeof setTimeout> | null = null;
  private toastSerial = 0;
  private storage: StorageLike | null;

  constructor(
    options: {
      storage?: StorageLike | null;
      deferAutosave?: boolean;
      createWorker?: () => Worker;
      engine?: AudioEngine;
      compileTimeoutMs?: number;
      rotateAfter?: number;
      assets?: AssetStore;
      host?: Host | null;
      /** What features are checked against, where the session does not find it out (tests and stories). */
      environment?: Environment;
    } = {},
  ) {
    this.host = options.host ?? null;
    // The project disk belongs to the host. Standalone sessions with their own
    // storage can open the same starter without claiming another window's disk.
    this.lock =
      this.host || options.storage === undefined
        ? new WorkLock()
        : { claim: async () => true, release: () => {} };
    this.autosaveHeld = !!options.deferAutosave;
    this.keys = this.host?.keys ?? macKeys;
    this.environment = shallowRef<Environment>(
      options.environment ?? {
        host: this.host,
        browser: { videoFile: 'unknown', elementCapture: elementCapture() },
        account: EVERYONE_HAS,
      },
    );
    if (!options.environment)
      void videoFile().then(result => {
        const env = this.environment.value;
        const browser: Environment['browser'] = { ...env.browser, videoFile: result };
        this.environment.value = { ...env, browser };
      });
    const soundInHost = this.feature('soundInHost');
    this.hostAudio = soundInHost.is === 'available' ? soundInHost.hostAudio : null;
    this.screen = markRaw(new ScreenShare(this.feature('screenForAI')));
    const feedback = this.feature('feedback');
    const picture = this.feature('feedbackPicture');
    this.feedback =
      feedback.is === 'available'
        ? markRaw(
            new Feedback(
              this,
              feedback.account,
              picture.is === 'available' ? picture.pagePicture : null,
            ),
          )
        : null;
    this.recorder = markRaw(
      new Recorder({
        begin: (choice, ended, signal) => beginTake(this, choice, ended, signal),
        name: () => this.doc.value.name,
        save: saveFile,
        toast: (kind, text) => this.toast(kind, text),
        taken: ({ ms, ...take }) =>
          this.usage?.event(
            'record.take',
            take,
            ms === undefined ? {} : { at: this.usage.now() - ms, ms },
          ),
      }),
    );
    this.storage = options.storage === undefined ? safeStorage() : options.storage;
    this.assets = markRaw(options.assets ?? new AssetStore(this.host?.storage ?? null));
    this.engine = markRaw(
      options.engine ??
        new AudioEngine(
          {
            state: (state, message, failure) => {
              this.engineFailure.value = failure;
              this.engineState.value = state;
              this.engineMessage.value = message;
              if (state === 'running') void this.soundRuns();
            },
            health: (message, muted) => {
              // The safety stage muted the output: for a moment, or until the patch changes.
              if (!this.healthMuted.value && (muted || message))
                this.usage?.event('audio.muted', { kind: muted ? 'held' : 'once' });
              this.healthMuted.value = muted;
              if (message && !muted) this.toast('warn', message);
              this.healthMessage.value = muted ? message : '';
            },
            stopped: stopped => (this.soundStopped.value = stopped),
            error: message => this.toast('error', `Audio: ${message}`),
            startable: () => this.startHostedSound(),
          },
          { rotateAfter: options.rotateAfter, host: this.hostAudio, output: this.output.value },
        ),
    );
    if (this.hostAudio) this.setInput('input');
    this.compilerOptions = {
      createWorker: () => (options.createWorker ?? (() => new CompilerWorker()))() as never,
      timeoutMs: options.compileTimeoutMs,
    };
    this.compiler = markRaw(new CompileClient(this.compilerOptions));
    this.readMyParts();
    if (this.storage?.getItem(STYLUS_KEY) === 'off') this.stylusDraws.value = false;
    watch(this.stylusDraws, on => {
      try {
        this.storage?.setItem(STYLUS_KEY, on ? 'on' : 'off');
      } catch {
        /* not kept */
      }
    });
  }

  setOutput(output: OutputSettings) {
    this.output.value = { ...output };
    this.engine.setOutput(output);
    keepOutput(output);
  }

  // ---- Document lifecycle ----------------------------------------------------
  readonly autosaveCopies = shallowRef<AutosaveCopy[]>([]);
  /** Only the record we could not open this time, separate from older copies in the menu. */
  readonly autosaveRecovery = shallowRef<{
    copy: AutosaveCopy;
    key: string;
    status: 'pending' | 'kept' | 'failed';
  } | null>(null);
  /** Load the autosave (or a starter) at startup. True when an autosave was restored. */
  restore(fallback: StarterId = 'bass'): boolean {
    this.autosaveRecovery.value = null;
    const copies = [];
    for (const key of this.storage?.recordKeys?.() ?? []) {
      if (!key.startsWith(COPY_PREFIX)) continue;
      const taken = Number(key.slice(COPY_PREFIX.length));
      const raw = this.storage?.getItem(key);
      if (raw && Number.isFinite(new Date(taken).getTime())) copies.push({ taken, raw });
    }
    this.autosaveCopies.value = copies.sort((a, b) => b.taken - a.taken);
    const raw = this.storage?.getItem(AUTOSAVE_KEY);
    if (raw) {
      let record: unknown = null;
      try {
        record = JSON.parse(raw);
      } catch {
        record = null;
      }
      const read = readSaveRecord(record, catalog);
      if (read.ok) {
        this.replace(read.doc, 'Restored autosave', false);
        for (const i of read.report) this.toast('warn', i.message);
        void this.sayMissing(read.doc);
        return true;
      }
      // Keep the broken record for recovery and tell the user. Nothing is saved over it until its copy is kept, and
      // nothing ever is when the copy cannot be kept.
      let taken = Date.now();
      while (this.storage?.getItem(COPY_PREFIX + taken) != null) taken++;
      const key = COPY_PREFIX + taken;
      const copy = { taken, raw };
      // Even if storage is full, the person can export the original during this session.
      this.autosaveCopies.value = [copy, ...copies];
      this.autosaveRecovery.value = { copy, key, status: 'pending' };
      let kept: Promise<boolean>;
      try {
        this.storage?.setItem(key, raw);
        kept = this.storage?.kept?.(key) ?? Promise.resolve(true);
      } catch {
        kept = Promise.resolve(false);
      }
      void kept.then(ok => {
        if (this.autosaveRecovery.value?.copy !== copy) return;
        this.autosaveRecovery.value = { copy, key, status: ok ? 'kept' : 'failed' };
        if (!ok) {
          // If the first screen has closed already, still tell the person saving is off.
          this.toast(
            'error',
            `Autosave could not be read (${read.error}), and den-kit could not keep a copy of it, so it saves nothing over it. Export this work to keep it. Use Patch → Export autosave copy to save the original.`,
            this.autosaveHeld ? key : undefined,
          );
          return;
        }
        this.toast(
          'warn',
          `Autosave could not be read. A starter patch was loaded. Use Patch → Export autosave copy to save the original. ${read.error}`,
          key,
        );
        this.scheduleSave();
      });
    }
    this.replace({ ...starter(fallback, catalog), id: newWorkId() }, 'Starter', false);
    return false;
  }

  replace(doc: PatchDocument, label: string, undoable = true, author: Author = { kind: 'human' }) {
    const previous = this.doc.value;
    const step = randomId('tx');
    // A fresh start (the person starts New…, from a starter or an example, or imports) is another work, with a new id, never
    // the one a file brings: what is kept by work (what its code parts may use, their origin, its project
    // disk, its conversation) does not pass to it. Undoing the step goes back to the work before.
    const fresh = undoable && author.kind === 'human';
    const id = fresh ? newWorkId() : undoable ? previous.id : doc.id;
    if (fresh) {
      this.workBack.set(step, previous.id);
      this.usage?.workReplaced(step);
    }
    if (id !== previous.id) this.opened(id, doc.name);
    if (undoable)
      this.history.record({
        id: step,
        author,
        label,
        ops: replaceOps(previous, doc),
        at: Date.now(),
        baseRevision: previous.revision,
        replaced: true,
      });
    else {
      this.history.clear();
      this.workBack.clear();
    }
    this.historyVersion.value++;
    this.doc.value = {
      ...doc,
      panel: { ...doc.panel },
      // A work opened as it was saved keeps its revision; within a session the revision only goes up.
      revision: undoable ? previous.revision + 1 : Math.max(doc.revision, previous.revision + 1),
      id,
    };
    this.selection.value = [];
    this.edgeSelection.value = [];
    this.partPath.value = [];
    this.solo.value = null;
    this.patchReplaced();
    this.afterChange(true, [], id !== previous.id);
  }

  // ---- My parts: saved parts every patch can place -----------------------------------------
  // Each change starts from the library the host kept after the preceding change.
  private myPartsQueue: Promise<unknown> = Promise.resolve();
  // Removing a part invalidates its outstanding saves, even if another part takes its id.
  private pendingPartSaves = new Set<{ id: string }>();
  async finishMyParts() {
    await this.myPartsQueue;
  }
  private withMyParts<T>(action: () => Promise<T>): Promise<T> {
    const result = this.myPartsQueue.then(action);
    this.myPartsQueue = result.catch(() => undefined);
    return result;
  }
  /** Read My parts from storage again (another window may have saved one). */
  reloadMyParts() {
    return this.withMyParts(async () => {
      await this.storage?.refresh?.(MY_PARTS_KEY);
      this.readMyParts();
    });
  }
  private readMyParts() {
    const raw = this.storage?.getItem(MY_PARTS_KEY);
    if (!raw) {
      this.myParts.value = emptyLibrary();
      return;
    }
    const read = parseLibrary(raw, catalog);
    this.myParts.value = read.ok ? read.library : emptyLibrary();
  }
  private async storeMyParts(library: Library): Promise<boolean> {
    try {
      if (!this.storage) {
        this.recordNotSaved(MY_PARTS_KEY);
        return false;
      }
      this.storage.setItem(MY_PARTS_KEY, serializeLibrary(library));
      if (this.storage.kept && !(await this.storage.kept(MY_PARTS_KEY))) {
        this.readMyParts();
        this.recordNotSaved(MY_PARTS_KEY);
        return false;
      }
    } catch {
      this.recordNotSaved(MY_PARTS_KEY);
      return false;
    }
    this.myParts.value = library;
    return true;
  }
  /** Where a part of this patch stands with My parts: which entry and version it came from, whether there is a newer one, and whether it was changed here since. */
  myPartStatus(defId: string): {
    entry: MyPart | null;
    version: number | null;
    newer: MyPartVersion | null;
    changedHere: boolean;
    diff: BundleDiff | null;
  } {
    const def = this.doc.value.parts[defId];
    const now = def?.from ? extractBundle(this.doc.value, defId) : null;
    const source = now ? sourceEntry(this.myParts.value, def!.from, bundleHash(now)) : undefined;
    if (!def || !def.from || !source || !now)
      return {
        entry: null,
        version: def?.from?.version ?? null,
        newer: null,
        changedHere: false,
        diff: null,
      };
    const { entry, version } = source;
    const placed = versionOf(entry, version);
    const changedHere = placed
      ? bundleHash(placed.bundle) !== bundleHash(now)
      : def.from.hash !== undefined && def.from.hash !== bundleHash(now);
    const last = latest(entry);
    const newer = last.version > version ? last : null;
    return {
      entry,
      version,
      newer,
      changedHere,
      diff: newer ? diffBundles(now, newer.bundle) : null,
    };
  }
  private myPartsResult(ok: boolean, message: string) {
    this.toast(ok ? 'info' : 'warn', message);
    return { ok, message };
  }
  /** Save a part of this patch to My parts (a new version when it came from there). */
  saveToMyParts(defId: string) {
    const doc = this.doc.value;
    const epoch = this.loadEpoch.value;
    const clicked = doc.parts[defId];
    const saving = { id: defId };
    this.pendingPartSaves.add(saving);
    const livePart = () =>
      this.loadEpoch.value === epoch && this.pendingPartSaves.has(saving)
        ? this.doc.value.parts[defId]
        : undefined;
    return this.withMyParts(async () => {
      const current = livePart();
      // An earlier save can confirm a source while this one waits. Keep everything
      // else as it was when the person clicked, including the part's name and face.
      const snapshot =
        clicked && current && !samePartSource(clicked.from, current.from)
          ? { ...doc, parts: { ...doc.parts, [defId]: { ...clicked, from: current.from } } }
          : doc;
      let saved;
      try {
        saved = saveToLibrary(this.myParts.value, snapshot, defId);
      } catch (error) {
        return this.myPartsResult(false, error instanceof Error ? error.message : String(error));
      }
      if (!saved.unchanged && !(await this.storeMyParts(saved.library)))
        return { ok: false, message: MY_PARTS_NOT_SAVED };

      // Only mark the part we saved. It may have been replaced while the host wrote it.
      const part = livePart();
      if (
        part &&
        samePartSource(part.from, current?.from) &&
        (part.from?.id !== saved.from.id || part.from.version !== saved.version)
      ) {
        const r = this.commit([{ op: 'updatePart', part: defId, from: saved.from }], {
          label: `Save ${saved.entry.name} to My parts`,
        });
        if (!r.ok) return this.myPartsResult(false, r.error.message);
      }
      return this.myPartsResult(
        true,
        saved.unchanged
          ? `“${saved.entry.name}” is already in My parts (v${saved.version}).`
          : saved.version > 1
            ? `Saved “${saved.entry.name}” to My parts as v${saved.version}.`
            : `Saved “${saved.entry.name}” to My parts.`,
      );
    }).finally(() => this.pendingPartSaves.delete(saving));
  }
  /** Place a My part: another use when this patch already has that version unchanged, else its definition comes in with one use. */
  placeMyPart(
    id: string,
    options: { pos?: XY; inside?: string } = {},
  ): { ok: true; created: string[] } | { ok: false; message: string } {
    const entry = this.myParts.value.parts[id];
    if (!entry) return { ok: false, message: `There is no “${id}” in My parts.` };
    const last = latest(entry);
    const here = placedUnchanged(this.doc.value, entry, this.myParts.value);
    const intents: Intent[] = here
      ? [
          {
            op: 'addNode',
            node: { type: 'kit.part', part: here.id, pos: options.pos, inside: options.inside },
          },
        ]
      : [
          {
            op: 'importPart',
            bundle: last.bundle,
            from: { id, version: last.version, hash: bundleHash(last.bundle) },
            pos: options.pos,
            inside: options.inside,
          },
        ];
    // A screen part (nothing inside but its face) is for the plugin: its face goes there at once.
    if (!Object.keys(last.bundle.nodes).length && options.inside === undefined) {
      try {
        const placed = applyIntents(this.doc.value, intents, catalog);
        intents.push(...faceIntents(placed.doc, catalog, placed.created[0]!).intents);
      } catch {
        /* placing it says what is wrong */
      }
    }
    const r = this.commit(intents, { label: `Place ${entry.name}` });
    return r.ok ? { ok: true, created: r.created } : { ok: false, message: r.error.message };
  }
  /** Bring a part of this patch up to the newest version in My parts (its uses keep their values where the knob is still there). */
  updateFromMyParts(defId: string): { ok: boolean; message: string } {
    const status = this.myPartStatus(defId);
    if (!status.entry || !status.newer)
      return { ok: false, message: 'There is no newer version in My parts.' };
    const r = this.commit(
      [
        {
          op: 'replacePart',
          part: defId,
          bundle: status.newer.bundle,
          from: {
            id: status.entry.id,
            version: status.newer.version,
            hash: bundleHash(status.newer.bundle),
          },
        },
      ],
      { label: `Update ${status.entry.name} to v${status.newer.version}` },
    );
    return r.ok
      ? { ok: true, message: `Updated to v${status.newer.version}.` }
      : { ok: false, message: r.error.message };
  }
  removeFromMyParts(id: string) {
    return this.withMyParts(async () => {
      if (!this.myParts.value.parts[id]) return false;
      return this.storeMyParts(removeFromLibrary(this.myParts.value, id));
    });
  }
  /** My parts as a file, with the assets they use inside (so it opens on another machine). */
  async exportMyParts(ids?: readonly string[]): Promise<string> {
    const assetData: Record<string, string> = {};
    for (const asset of libraryAssets(this.myParts.value, ids)) {
      let data: string | null = null;
      try {
        data = await this.assets.dataUrl(asset);
      } catch {
        /* said below */
      }
      if (data) assetData[assetSource(asset)] = data;
      else this.toast('warn', `"${asset.name}" is missing; the file only names it.`);
    }
    return serializeLibrary(this.myParts.value, ids, { assetData });
  }
  importMyParts(text: string) {
    return this.withMyParts(async () => {
      const read = parseLibrary(text, catalog);
      if (!read.ok) return { ...this.myPartsResult(false, read.error), report: [] };
      const merged = mergeLibrary(this.myParts.value, read.library);
      if (!(await this.storeMyParts(merged.library)))
        return { ok: false, message: MY_PARTS_NOT_SAVED, report: [] };

      const carried = Object.values(read.assetData);
      if (carried.length)
        void Promise.all(carried.map(data => this.assets.putDataUrl(data))).then(
          () => this.syncAssets(),
          () => this.toast('warn', 'Some assets in that file could not be kept.'),
        );
      const bits = [
        merged.added.length ? `added ${merged.added.length}` : '',
        merged.updated.length ? `new versions of ${merged.updated.length}` : '',
      ].filter(Boolean);
      return {
        ...this.myPartsResult(
          true,
          bits.length ? `My parts: ${bits.join(', ')}.` : 'Nothing new in that file.',
        ),
        report: read.report,
      };
    });
  }

  // ---- Faces: a part's own screen on the plugin -------------------------------------------
  /** Put the face of a use on the plugin (in place of the one there, if any). */
  putFace(useId: string, at?: { x: number; y: number }): { ok: boolean; message: string } {
    let made;
    try {
      made = faceIntents(this.doc.value, catalog, useId, { at });
    } catch (error) {
      if (error instanceof FaceError) return { ok: false, message: error.message };
      throw error;
    }
    const r = this.commit(made.intents, { label: `Face of ${useId} in the UI` });
    if (!r.ok) return { ok: false, message: r.error.message };
    return {
      ok: true,
      message: made.notes.length ? made.notes.join(' ') : `The face of ${useId} is in the UI.`,
    };
  }
  /**
   * Make a part's face from controls and decorations on the plugin (`ids`, the
   * controls wired to `useId`'s parameters); they become that use's face, and
   * the other uses whose face is on the plugin take the new one where they are.
   */
  saveFace(useId: string, ids: readonly string[]): { ok: boolean; message: string } {
    const doc = this.doc.value;
    let taken;
    try {
      taken = faceFromPlugin(doc, catalog, useId, ids);
    } catch (error) {
      if (error instanceof FaceError) return { ok: false, message: error.message };
      throw error;
    }
    const def = doc.parts[doc.nodes[useId]!.part!]!;
    const group = faceGroup(useId);
    const intents: Intent[] = [{ op: 'updatePart', part: def.id, face: taken.face }];
    const same =
      JSON.stringify([...(doc.ui.groups[group] ?? [])].sort()) ===
      JSON.stringify([...taken.members].sort());
    if (!same) {
      if (doc.ui.groups[group]) intents.push({ op: 'ungroup', id: group });
      if (taken.members.length) intents.push({ op: 'group', ids: taken.members, id: group });
    }
    let after: PatchDocument;
    try {
      after = applyIntents(doc, intents, catalog).doc;
    } catch (error) {
      if (error instanceof OpError) return { ok: false, message: error.message };
      throw error;
    }
    const others: string[] = [];
    for (const other of usesOf(after, def.id)) {
      if (other.id === useId || !faceOnPlugin(after, other.id).length) continue;
      const made = faceIntents(after, catalog, other.id);
      intents.push(...made.intents);
      after = applyIntents(after, made.intents, catalog).doc;
      others.push(other.id);
    }
    const r = this.commit(intents, { label: `Face of ${def.name}` });
    if (!r.ok) return { ok: false, message: r.error.message };
    const notes = taken.notes.length ? ` ${taken.notes.join(' ')}` : '';
    return {
      ok: true,
      message: `${def.name}'s face: ${taken.face.controls.length} control${taken.face.controls.length === 1 ? '' : 's'}, ${taken.face.elements.length} decoration${taken.face.elements.length === 1 ? '' : 's'}${others.length ? `; updated on ${others.join(', ')}` : ''}.${notes}`,
    };
  }

  /**
   * A part that is only a screen: these decorations on the plugin become its
   * face (to keep in My parts and put on other plugins). Its use sits in the
   * main patch; the decorations become that use's face on the plugin.
   */
  makeScreenPart(
    ids: readonly string[],
    name?: string,
  ): { ok: boolean; message: string; use?: string } {
    let made;
    try {
      made = screenPartIntents(this.doc.value, ids, name);
    } catch (error) {
      if (error instanceof FaceError) return { ok: false, message: error.message };
      throw error;
    }
    const r = this.commit(made.intents, { label: `Screen part ${made.name}` });
    if (!r.ok) return { ok: false, message: r.error.message };
    return {
      ok: true,
      message: `Made the screen part “${made.name}” (${made.use}); save it to My parts to put it on other plugins.${made.notes.length ? ` ${made.notes.join(' ')}` : ''}`,
      use: made.use,
    };
  }

  // ---- Parts: going inside, hearing one alone -----------------------------------------
  /** Go inside a use of a part (in the part the view shows now). False when that is not a part here. */
  enterPart(id: string): boolean {
    const node = this.doc.value.nodes[id];
    if (
      !node ||
      node.type !== 'kit.part' ||
      !node.part ||
      !this.doc.value.parts[node.part] ||
      node.inside !== this.scope.value
    )
      return false;
    this.partPath.value = [...this.partPath.value, id];
    this.selection.value = [];
    this.edgeSelection.value = [];
    return true;
  }
  /** Go out `levels` parts (to the main patch with Infinity); the use we came out of becomes the selection. */
  leavePart(levels = 1) {
    const path = this.partPath.value;
    if (!path.length) return;
    const keep = Math.max(0, path.length - levels);
    const from = path[keep]!;
    this.partPath.value = path.slice(0, keep);
    this.selection.value = this.doc.value.nodes[from] ? [from] : [];
    this.edgeSelection.value = [];
  }
  /** Hear only this chain of uses (null: everything). Recompiles. */
  setSolo(path: string[] | null) {
    if (JSON.stringify(path) === JSON.stringify(this.solo.value)) return;
    this.solo.value = path && path.length ? [...path] : null;
    this.afterChange(true);
  }
  /** After an edit or an undo: a chain that no longer leads anywhere is cut back to what still exists. */
  private keepPathsValid() {
    const doc = this.doc.value;
    const valid = (path: readonly string[]) => {
      let scope: string | undefined;
      for (const [i, id] of path.entries()) {
        const n = doc.nodes[id];
        if (!n || n.type !== 'kit.part' || !n.part || !doc.parts[n.part] || n.inside !== scope)
          return i;
        scope = n.part;
      }
      return path.length;
    };
    const keep = valid(this.partPath.value);
    if (keep < this.partPath.value.length) this.partPath.value = this.partPath.value.slice(0, keep);
    if (this.solo.value && valid(this.solo.value) < this.solo.value.length) this.solo.value = null;
  }

  loadStarter(id: StarterId) {
    this.replace(starter(id, catalog), `Load ${id}`);
  }
  /** Start from a showcase work, optionally wearing another work's look (one undo step). */
  loadWork(work: Work, look?: Work) {
    let doc = work.build(catalog);
    if (look && look.id !== work.id)
      doc = applyIntents(doc, lookIntents(doc, look.build(catalog)), catalog).doc;
    this.replace(
      { ...doc, name: look && look.id !== work.id ? `${doc.name} (${look.title} look)` : doc.name },
      `Start from ${work.title}`,
    );
  }

  // ---- the sketch ----
  /** A replacement, including undo or redo, leaves the old patch's marks and pending edits behind. */
  private patchReplaced() {
    this.sketch.value = { plugin: [], patch: [] };
    this.sentMarks.value = {};
    this.markSteps.value = {};
    this.inking.value = null;
    this.importWarnings.value = [];
    this.loadEpoch.value++;
  }
  /** The first stroke a stylus draws by itself says so (someone using a pen as their mouse may not want it). */
  stylusNoticed() {
    if (this.stylusTold) return;
    this.stylusTold = true;
    this.toast(
      'info',
      'Your pen draws for the AI where it touches nothing (on knobs and modules it works as usual). Press P and untick “stylus draws” to turn this off.',
    );
  }
  /** Where marks belong: the plugin is one place; on the patch, the main patch or the part the person is inside. */
  private markPlace(view: SketchView): string {
    return view === 'patch' ? this.partPath.value.join('/') : '';
  }
  /** The marks on a view, where the person is now. */
  marksHere(view: SketchView): Mark[] {
    const at = this.markPlace(view);
    return this.sketch.value[view].filter(m => (m.where ?? '') === at);
  }
  /**
   * Add a mark to a view's sketch, where the person is; it gets the next number there. `step`: false
   * for a note still being written, until its text is committed as a draw step.
   */
  addMark(view: SketchView, mark: Omit<Mark, 'id' | 'n' | 'where'>, step = true): Mark {
    const at = this.markPlace(view);
    const added: Mark = {
      ...mark,
      id: randomId('mark'),
      n: this.marksHere(view).reduce((n, m) => Math.max(n, m.n), 0) + 1,
      ...(at ? { where: at } : {}),
    };
    this.sketch.value = { ...this.sketch.value, [view]: [...this.sketch.value[view], added] };
    if (step) this.recordMarks(view, { drew: added.id });
    return added;
  }
  private applyMarkEdit(view: SketchView, id: string, patch: NoteEdit) {
    this.sketch.value = {
      ...this.sketch.value,
      [view]: this.sketch.value[view].map(m => (m.id === id ? { ...m, ...patch } : m)),
    };
  }
  /** Commit a note's text or position. Finishing a new note records its creation as one step. */
  updateMark(view: SketchView, id: string, patch: NoteEdit, step: 'draw' | 'edit' = 'edit') {
    const mark = this.marksHere(view).find(m => m.id === id);
    if (!mark || this.sentMarks.value[id]) return;
    this.applyMarkEdit(view, id, patch);
    this.recordMarks(
      view,
      step === 'draw'
        ? { drew: id }
        : { edited: id, before: { text: mark.text, rect: mark.rect }, after: patch },
    );
  }
  removeMark(view: SketchView, id: string) {
    this.sketch.value = {
      ...this.sketch.value,
      [view]: this.sketch.value[view].filter(m => m.id !== id),
    };
  }
  /** The person rubs out marks here (the eraser, 🗑): ⌘Z while drawing brings them back. */
  rubOut(view: SketchView, ids: readonly string[]) {
    const gone = new Set(ids);
    const rubbed = this.sketch.value[view].flatMap((mark, at) =>
      gone.has(mark.id) ? [{ mark, at }] : [],
    );
    if (!rubbed.length) return;
    this.sketch.value = {
      ...this.sketch.value,
      [view]: this.sketch.value[view].filter(m => !gone.has(m.id)),
    };
    this.recordMarks(view, { rubbed });
  }
  private recordMarks(view: SketchView, step: MarkStep) {
    const key = `${view}:${this.markPlace(view)}`;
    const steps = this.markSteps.value[key];
    this.markSteps.value = {
      ...this.markSteps.value,
      [key]: { done: [...(steps?.done ?? []), step].slice(-MARK_STEPS), undone: [] },
    };
  }
  /**
   * History passes over marks in use by a request. A mark must still be there to edit or remove it,
   * and still be gone to put it back.
   */
  private markStepFits(view: SketchView, step: MarkStep, back: boolean): boolean {
    const there = new Set(this.sketch.value[view].map(m => m.id));
    if ('edited' in step) return there.has(step.edited) && !this.sentMarks.value[step.edited];
    if ('drew' in step)
      return back
        ? there.has(step.drew) && !this.sentMarks.value[step.drew]
        : !there.has(step.drew);
    // Doing a rubbing out again never takes a mark a request is working with.
    return step.rubbed.every(r =>
      back ? !there.has(r.mark.id) : there.has(r.mark.id) && !this.sentMarks.value[r.mark.id],
    );
  }
  /** Put marks back in their places; one whose number another mark there took since gets the next number. */
  private putBack(view: SketchView, back: ReadonlyArray<{ mark: Mark; at: number }>) {
    const marks = [...this.sketch.value[view]];
    for (const { mark, at } of back) {
      const there = marks.filter(m => (m.where ?? '') === (mark.where ?? ''));
      const n = there.some(m => m.n === mark.n)
        ? there.reduce((max, m) => Math.max(max, m.n), 0) + 1
        : mark.n;
      marks.splice(Math.min(at, marks.length), 0, n === mark.n ? mark : { ...mark, n });
    }
    this.sketch.value = { ...this.sketch.value, [view]: marks };
  }
  private markStep(view: SketchView, back: boolean): MarkStep | null {
    const key = `${view}:${this.markPlace(view)}`;
    const steps = this.markSteps.value[key];
    if (!steps) return null;
    // Steps passed over stay: a mark a request has may come back to the sketch when the request ends.
    const from = [...(back ? steps.done : steps.undone)];
    const at = from.findLastIndex(step => this.markStepFits(view, step, back));
    if (at < 0) return null;
    const [step] = from.splice(at, 1) as [MarkStep];
    const to = [...(back ? steps.undone : steps.done), step];
    this.markSteps.value = {
      ...this.markSteps.value,
      [key]: back ? { done: from, undone: to } : { done: to, undone: from },
    };
    return step;
  }
  /** Take back the last change to the sketch here. */
  undoMark(view: SketchView): boolean {
    const step = this.markStep(view, true);
    if (!step) return false;
    if ('edited' in step) this.applyMarkEdit(view, step.edited, step.before);
    else if ('drew' in step) {
      const at = this.sketch.value[view].findIndex(m => m.id === step.drew);
      // Kept as it is now (a note's text), to draw it again.
      step.rubbed = [{ mark: this.sketch.value[view][at]!, at }];
      this.removeMark(view, step.drew);
    } else this.putBack(view, step.rubbed);
    return true;
  }
  /** Do again the change to the sketch here that ⌘Z took back. */
  redoMark(view: SketchView): boolean {
    const step = this.markStep(view, false);
    if (!step) return false;
    if ('edited' in step) this.applyMarkEdit(view, step.edited, step.after);
    else if ('drew' in step) this.putBack(view, step.rubbed!);
    else {
      const gone = new Set(step.rubbed.map(r => r.mark.id));
      this.sketch.value = {
        ...this.sketch.value,
        [view]: this.sketch.value[view].filter(m => !gone.has(m.id)),
      };
    }
    return true;
  }
  /** Whether ⌘Z (`back`) or ⇧⌘Z has a change to the sketch here to take back or do again. */
  hasMarkStep(view: SketchView, back = true): boolean {
    const steps = this.markSteps.value[`${view}:${this.markPlace(view)}`];
    return (
      !!steps && (back ? steps.done : steps.undone).some(s => this.markStepFits(view, s, back))
    );
  }
  /** Rub out the marks here (all, or only those not sent yet); not a change ⌘Z takes back (see `rubOut`). */
  clearSketch(view: SketchView, onlyUnsent = false) {
    const here = new Set(
      this.marksHere(view)
        .filter(m => !onlyUnsent || !this.sentMarks.value[m.id])
        .map(m => m.id),
    );
    this.sketch.value = {
      ...this.sketch.value,
      [view]: this.sketch.value[view].filter(m => !here.has(m.id)),
    };
  }
  /** The marks here not sent yet: what goes with the next request. */
  unsentMarks(view: SketchView): Mark[] {
    return this.marksHere(view).filter(m => !this.sentMarks.value[m.id]);
  }
  markSent(ids: readonly string[], request: string) {
    this.sentMarks.value = {
      ...this.sentMarks.value,
      ...Object.fromEntries(ids.map(id => [id, request])),
    };
  }
  /**
   * The request is over: its marks go (pinned ones become new marks again). `keep`: it did nothing (failed, stopped,
   * not understood), so they become new marks for the next try.
   */
  releaseSent(request: string, keep = false) {
    const done = new Set(
      Object.entries(this.sentMarks.value)
        .filter(([, r]) => r === request)
        .map(([id]) => id),
    );
    if (!done.size) return;
    this.sentMarks.value = Object.fromEntries(
      Object.entries(this.sentMarks.value).filter(([id]) => !done.has(id)),
    );
    if (keep || this.inkPinned.value) return;
    for (const view of ['plugin', 'patch'] as const)
      if (this.sketch.value[view].some(m => done.has(m.id)))
        this.sketch.value = {
          ...this.sketch.value,
          [view]: this.sketch.value[view].filter(m => !done.has(m.id)),
        };
  }

  /** What the person is looking at now. */
  seeingNow(): Seeing {
    return { ...this.seeing.value, ...this.viewDetails?.() };
  }

  /** Where a view is on the page (CSS pixels): the plugin, the patch, the whole working area, or the window. */
  viewRect(
    which: 'plugin' | 'patch' | 'workspace' | 'window',
  ): { x: number; y: number; width: number; height: number } | null {
    if (typeof document === 'undefined') return null;
    if (which === 'window')
      return { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
    const selector =
      which === 'plugin'
        ? '[data-testid=ui-view] [data-testid=panel]'
        : which === 'patch'
          ? '[data-testid=sound-view]'
          : '[data-testid=workspace]';
    const el = document.querySelector(selector);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    // Only what is on screen.
    const x = Math.max(0, r.left),
      y = Math.max(0, r.top),
      right = Math.min(window.innerWidth, r.right),
      bottom = Math.min(window.innerHeight, r.bottom);
    return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
  }

  /** Look the plugin over (the screen checks) as it is drawn now; with `picture`, a PNG of it too. */
  async look(
    options: { picture?: boolean; maxBytes?: number; doc?: PatchDocument } = {},
  ): Promise<LookResult> {
    const doc = options.doc ?? this.doc.value;
    if (Object.values(doc.ui.elements).some(element => element.kind === 'code'))
      await this.codeParts?.beforeLook(doc);
    return lookAt(doc, catalog, {
      generated: this.generated.value,
      assetUrls: this.assetUrls.value,
      analyser: probe =>
        probe >= 0 ? (this.engine.probeAnalysers[probe] ?? null) : this.engine.outAnalyser,
      picture: options.picture,
      maxBytes: options.maxBytes,
      pod: this.codeParts?.source ?? null,
    });
  }

  /** Apply intents as one transaction (work's commit()). Returns the resolved ops and the step's id, or the error. */
  commit(
    intents: Intent[],
    options: CommitOptions = {},
  ):
    | { ok: true; ops: ResolvedOp[]; created: string[]; step?: string }
    | { ok: false; error: OpError } {
    const r = commitWork(this.history, this.doc.value, intents, catalog, options);
    if (!r.ok) return r;
    if (!r.tx) return { ok: true, ops: [], created: r.created };
    this.historyVersion.value++;
    this.doc.value = r.doc;
    this.afterChange(r.ops.some(isStructural), r.ops);
    for (const listener of this.listeners) listener(r.tx, r.doc);
    return { ok: true, ops: r.ops, created: r.created, step: r.tx.id };
  }

  /** Undo the last step; what someone else changed after it stays (and is said in a toast). */
  undo() {
    const r = this.history.undo(this.doc.value, {
      catalog,
      check: doc =>
        validate(doc, catalog).issues.some(i => i.code === 'dangling-edge') ? 'x' : null,
    });
    if (!r) return null;
    if ('error' in r) {
      this.toast('warn', r.error);
      return null;
    }
    this.historyMoves++;
    this.doc.value = this.otherSide('undo', r.tx, r.doc);
    this.historyVersion.value++;
    this.afterChange(r.tx.ops.some(isStructural), r.tx.ops, this.workBack.has(r.tx.id));
    this.pruneSelection();
    if (r.tx.replaced) this.patchReplaced();
    if (r.kept.length)
      this.toast(
        'info',
        `Undone, except what was changed after it: ${r.kept.map(k => describeKey(k.key)).join(', ')}.`,
      );
    for (const l of this.historyListeners) l('undo', r.tx);
    return r.tx;
  }
  redo() {
    const r = this.history.redo(this.doc.value, { catalog });
    if (r) {
      this.historyMoves++;
      this.doc.value = this.otherSide('redo', r.tx, r.doc);
      this.historyVersion.value++;
      this.afterChange(r.tx.ops.some(isStructural), r.tx.ops, this.workBack.has(r.tx.id));
      this.pruneSelection();
      if (r.tx.replaced) this.patchReplaced();
      for (const l of this.historyListeners) l('redo', r.tx);
    }
    return r?.tx ?? null;
  }
  private pruneSelection() {
    const { nodes, ui, edges } = this.doc.value;
    const here = (id: string) => Object.hasOwn(nodes, id) && nodes[id]!.inside === this.scope.value;
    this.selection.value = this.selection.value.filter(
      id =>
        Object.hasOwn(ui.elements, id) ||
        (this.seeing.value.view === 'ui' ? Object.hasOwn(nodes, id) : here(id)),
    );
    this.edgeSelection.value = this.edgeSelection.value.filter(
      id => Object.hasOwn(edges, id) && here(edges[id]!.from.node),
    );
  }
  /**
   * Undoing or redoing a fresh start opens the work on its other side again, with that work's own id (and so
   * what is kept for it); views re-fit and a request about the patch that was there stops (loadEpoch).
   */
  private otherSide(kind: 'undo' | 'redo', tx: Transaction, doc: PatchDocument): PatchDocument {
    const other = this.workBack.get(tx.id);
    if (other === undefined) return doc;
    this.usage?.workRestored(kind, tx.id);
    this.workBack.set(tx.id, doc.id);
    this.opened(other, doc.name);
    return { ...doc, id: other };
  }
  /**
   * Another work is open: this window holds it now (and lets go of the one before), and its conversation is the one this
   * window knows for it, or is read. Should another window hold it already (it opened it once this window let go), this
   * window says so and saves nothing.
   */
  private opened(id: string, name: string) {
    this.compiler.dispose();
    this.compiler = markRaw(new CompileClient(this.compilerOptions));
    this.soundWork = { pending: 0 };
    this.compileIssues.value = [];
    this.wasmBytes.value = 0;
    void this.lock.claim(id).then(ours => {
      if (!ours && this.doc.value.id === id)
        this.refused.value = `“${name}” is open in another den-kit window.`;
    });
    this.conversation.value = this.conversations.get(id) ?? null;
    if (!this.conversations.has(id)) void this.readConversation(id);
  }
  onTransaction(listener: TransactionListener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  onHistory(listener: HistoryListener) {
    this.historyListeners.add(listener);
    return () => this.historyListeners.delete(listener);
  }

  // ---- Change propagation ------------------------------------------------------
  /**
   * Memory keeps the contents the work names, and a path that is gone or holds other contents than its URL was made
   * from lets go of that URL (the store lets go of the URLs of contents the work no longer names): syncAssets finds
   * it one anew, so undo brings an asset back with a URL found anew, its contents read from the storage.
   */
  private forgetUnusedAssets() {
    const assets = assetsOf(this.doc.value.files);
    this.assets.use(Object.values(assets).flatMap(a => (a.hash ? [a.hash] : [])));
    const gone = [...this.assetSources]
      .filter(([id, source]) => !assets[id] || assetSource(assets[id]!) !== source)
      .map(([id]) => id);
    if (!gone.length) return;
    for (const id of gone) this.assetSources.delete(id);
    const urls = { ...this.assetUrls.value };
    for (const id of gone) delete urls[id];
    this.assetUrls.value = urls;
  }
  private afterChange(structural: boolean, ops: readonly ResolvedOp[] = [], opened = false) {
    for (const saving of this.pendingPartSaves) {
      if (
        ops.some(op => (op.op === 'addPart' || op.op === 'removePart') && op.part.id === saving.id)
      )
        this.pendingPartSaves.delete(saving);
    }
    this.scheduleSave();
    this.keepPathsValid();
    if (
      opened ||
      !ops.length ||
      ops.some(op => op.op === 'setFile' && op.path.startsWith('assets/'))
    ) {
      this.forgetUnusedAssets();
      void this.syncAssets();
      if (!opened && ops.length) this.engine.setAssets(this.assetLoads());
    }
    if (opened) {
      // Even identical source needs the new work's own compile, including on undo and redo.
      this.generated.value = this.generateLive(false);
      this.engine.unload(this.generated.value);
      this.scheduleCompile();
      return;
    }
    // Value-only edits go straight to AudioParams, and the plugin's screen never touches the sound: no codegen, no recompile.
    // A knob may stand for several AudioParams (each use of a part, each copy of a spread knob) or none (a use's parameter
    // sets it): the patch is expanded again and every AudioParam whose value moved is sent.
    if (!structural && ops.length) {
      // Other contents in a sound's place may be longer than its slot's resident holds.
      if (ops.some(op => op.op === 'setFile' && op.path.startsWith('assets/')))
        void this.growToFit();
      if (!ops.some(op => op.op === 'setValue' || (op.op === 'setField' && op.field === 'spread')))
        return;
      const g = this.generated.value;
      const next = currentValues(
        this.doc.value,
        catalog,
        g,
        this.solo.value ? { solo: this.solo.value } : {},
      );
      let changed = false;
      const stepped = steppedParams(g);
      for (const [name, value] of Object.entries(next))
        if (g.values[name] !== value) {
          this.engine.setParam(name, value, stepped.includes(name));
          changed = true;
        }
      if (changed) this.generated.value = { ...g, values: next };
      return;
    }
    // While each slot's sound fits its resident, the resident stays as it is; a new compile holds what each sound needs.
    const fitted = this.generateLive(true);
    const same = fitted.hash && fitted.hash === this.generated.value.hash;
    const generated = same ? fitted : this.generateLive(false);
    this.generated.value = generated;
    if (same) {
      // The same code can mark other params stepped (a knob's unit set to note).
      const stepped = steppedParams(generated);
      for (const [name, value] of Object.entries(generated.values))
        this.engine.setParam(name, value, stepped.includes(name));
      // A sampler pointed at another sound, or an asset replaced: new samples, and a recompile only for a longer sound.
      this.engine.setAssets(this.assetLoads());
      void this.growToFit();
      return;
    }
    this.scheduleCompile();
  }

  /** The length in frames of each sound the slots have read, by its contents key (0: not audio, or not here). */
  private soundFrames = new Map<string, number>();
  /**
   * The sound of the work as it stands, each slot's resident sized to its sound (unknown length: the least);
   * `fit`: no smaller than in the sound generated last, so that a sound that fits needs no recompile.
   */
  private generateLive(fit: boolean): Generated {
    const files = assetsOf(this.doc.value.files);
    const held = new Map(
      fit ? this.generated.value.assets.map(slot => [slot.event, slot.capacity ?? 0]) : [],
    );
    return generate(this.doc.value, catalog, {
      ...(this.solo.value ? { solo: this.solo.value } : {}),
      assetFrames: (event, path) => {
        const meta = path ? files[path] : undefined;
        const key = meta ? (meta.hash ?? meta.url ?? '') : '';
        const frames = key ? this.soundFrames.get(key) : undefined;
        return Math.max(frames ?? 0, held.get(event) ?? 0) || undefined;
      },
    });
  }
  /** The sounds the slots read whose length is not known yet, by contents key. */
  private unknownSounds(): Map<string, AssetMeta> {
    const files = assetsOf(this.doc.value.files);
    const unknown = new Map<string, AssetMeta>();
    for (const { slot, path } of currentAssets(
      this.doc.value,
      catalog,
      this.generated.value,
      this.solo.value ? { solo: this.solo.value } : {},
    )) {
      const meta = path ? files[path] : undefined;
      const key = meta ? (meta.hash ?? meta.url ?? '') : '';
      if (meta && key && slot.kind !== 'bytes' && !this.soundFrames.has(key))
        unknown.set(key, meta);
    }
    return unknown;
  }
  /** Learns the length of each of these sounds by decoding it. */
  private async learnFrames(unknown: Map<string, AssetMeta>) {
    await Promise.all([...unknown].map(([key, meta]) => this.framesOfSound(key, meta, 'live')));
  }
  /** A sound's length, decoded if need be: undefined while its contents are not here (asked again next time). */
  private async framesOfSound(
    key: string,
    meta: AssetMeta,
    use: 'live' | 'build' = 'build',
  ): Promise<number | undefined> {
    const known = this.soundFrames.get(key);
    if (known !== undefined) return known;
    const audio = await decodedAsset(key, () => this.assets.read(meta), SOUND_RATE, use).catch(
      error => {
        if (error instanceof Error && error.name === 'TimeoutError')
          throw new DOMException(`Reading "${meta.id}" timed out. Try again.`, 'TimeoutError');
        throw error;
      },
    );
    if (audio === undefined) return undefined;
    this.soundFrames.set(key, audio?.length ?? 0);
    return audio?.length ?? 0;
  }
  /** The length in frames of each audio asset a work's sound reads, by path, for compiling it apart (a playable build). */
  async soundFramesOf(doc: PatchDocument, signal?: AbortSignal): Promise<Record<string, number>> {
    const files = assetsOf(doc.files);
    const frames: Record<string, number> = {};
    for (const { slot, path } of currentAssets(doc, catalog, generate(doc, catalog))) {
      const meta = path ? files[path] : undefined;
      const key = meta ? (meta.hash ?? meta.url ?? '') : '';
      if (!meta || !key || slot.kind === 'bytes' || path in frames) continue;
      signal?.throwIfAborted();
      const n = await this.framesOfSound(key, meta);
      if (n) frames[path] = n;
    }
    return frames;
  }
  /**
   * After the slots' sounds changed and the patch did not: once each sound's length is known (decoded if need be), a
   * sound longer than its slot's resident holds is compiled for.
   */
  private async growToFit() {
    const unknown = this.unknownSounds();
    if (unknown.size) await this.learnFrames(unknown);
    if (this.generateLive(true).hash === this.generated.value.hash) return;
    this.generated.value = this.generateLive(false);
    this.scheduleCompile();
  }

  /**
   * The paths of the assets the work's sound reads, each sampler's sound and each asset a codebox reads: in the whole
   * patch, and in what plays now (a soloed part plays even when it does not reach Out).
   */
  soundAssets(): string[] {
    const doc = this.doc.value;
    const solo = this.solo.value ? { solo: this.solo.value } : null;
    const slots = [
      ...currentAssets(doc, catalog, generate(doc, catalog)),
      ...(solo ? currentAssets(doc, catalog, generate(doc, catalog, solo), solo) : []),
    ];
    return [...new Set(slots.flatMap(({ path }) => (path ? [path] : [])))];
  }

  /** What the sound's asset slots hold: each sampler's sound and each asset a codebox reads. */
  private assetLoads(): AssetLoad[] {
    const files = this.doc.value.files;
    return currentAssets(
      this.doc.value,
      catalog,
      this.generated.value,
      this.solo.value ? { solo: this.solo.value } : {},
    ).map(({ slot, path }) => {
      const meta = path ? assetsOf(files)[path] : undefined;
      return {
        event: slot.event,
        kind: slot.kind,
        key: meta ? (meta.hash ?? meta.url ?? '') : '',
        read: () => (meta ? this.assets.read(meta) : Promise.resolve(null)),
        report: usable => {
          if (!usable && this.doc.value.files[path] === files[path])
            this.toast('warn', `Could not play "${path}". Check the file in Assets.`, path);
        },
        capacity: slot.capacity,
      };
    });
  }

  private scheduleCompile() {
    if (this.compileTimer) clearTimeout(this.compileTimer);
    this.compile.value = { is: 'waiting' };
    this.compileTimer = setTimeout(() => {
      this.compileTimer = null;
      void this.compileNow();
    }, 120);
  }

  /** Compile a sound on a compiler of its own: the live work's compiles neither replace it nor are replaced by it. */
  async compileApart(
    { doc, compiler: live, sound }: PlayableSnapshot,
    generated: Generated,
    signal?: AbortSignal,
  ): Promise<Artifact> {
    signal?.throwIfAborted();
    // A codebox can choose a different sound on each compile. Solo and asset sizes can change the program.
    if (sound?.hash === generated.hash) return sound;
    const hit = live.cached(generated.hash);
    if (hit) return hit;
    const compiler = new CompileClient(this.compilerOptions);
    const stop = () => compiler.dispose();
    signal?.addEventListener('abort', stop);
    try {
      const artifact = await compiler.compile(generated, compileInputs(doc, generated));
      signal?.throwIfAborted();
      live.prime(artifact);
      return artifact;
    } finally {
      signal?.removeEventListener('abort', stop);
      compiler.dispose();
    }
  }

  /** Only this work's compiles and loads can delay its sound. Old asset reads may still be finishing. */
  private soundWork = { pending: 0 };
  private hostTold = false;
  /** The compiler has compiled before: its first compile also starts it. */
  private compilerStarted = false;

  /** Compile the current document and swap it in. Old sound keeps playing on failure. */
  async compileNow(): Promise<Artifact | null> {
    const work = this.soundWork;
    work.pending++;
    try {
      return await this.compileAndLoad();
    } finally {
      work.pending--;
      void this.tellHostReady();
    }
  }

  private compileFailed(message: string) {
    this.compile.value = { is: 'error', message };
    if (this.soundStopped.value) this.engine.cancelResume();
  }

  private async compileAndLoad(): Promise<Artifact | null> {
    const compiler = this.compiler;
    // Each slot's resident holds what its sound needs: a sound's length is known once it is decoded.
    const unknown = this.unknownSounds();
    if (unknown.size) {
      await this.learnFrames(unknown);
      if (compiler !== this.compiler) return null;
      this.generated.value = this.generateLive(false);
    }
    const doc = this.doc.value,
      generated = this.generated.value;
    if (!generated.source) {
      this.compileIssues.value = [];
      const blocking = generated.issues.filter(i => i.severity === 'error');
      if (blocking.length) {
        this.compileFailed(blocking[0]!.message);
        this.usage?.event('sound.compile', compileFacts(doc, generated, 'error', generated.issues));
      } else {
        this.compile.value = { is: 'empty' };
        this.engine.unload();
      }
      return null;
    }
    const serial = ++this.compileSerial;
    const previous = this.compile.value;
    this.compile.value = { is: 'compiling' };
    // A sound that was compiled before is not compiled again, so nothing is recorded for it.
    const took = compiler.cached(generated.hash) ? undefined : this.usage?.timed();
    const first = !this.compilerStarted;
    const compiled = (
      result: Parameters<typeof compileFacts>[2],
      issues: readonly Issue[],
      bytes?: number,
    ) => {
      if (took)
        this.usage?.event(
          'sound.compile',
          { ...compileFacts(doc, generated, result, issues, bytes), first },
          took(),
        );
    };
    try {
      const artifact = await compiler.compile(generated, compileInputs(doc, generated));
      if (compiler !== this.compiler) return null;
      this.compilerStarted = true;
      compiled('ok', generated.issues, artifact.wasm.byteLength);
      if (this.generated.value.hash !== artifact.hash) return artifact; // a newer edit is on its way
      this.compileIssues.value = [];
      this.wasmBytes.value = artifact.wasm.byteLength;
      this.compile.value = { is: 'ok' };
      if (this.engine.running) await this.loadIntoEngine(artifact);
      return artifact;
    } catch (error) {
      if (compiler !== this.compiler) return null;
      if (error instanceof CompileFailure) compiled(error.kind, error.issues);
      else compiled('error', []);
      if (error instanceof CompileFailure && error.kind === 'superseded') {
        // Superseded by something other than a newer compileNow: do not leave it compiling.
        if (serial === this.compileSerial && !this.compileTimer)
          this.compile.value = this.compiler.cached(this.generated.value.hash)
            ? { is: 'ok' }
            : previous.is === 'compiling' || previous.is === 'waiting'
              ? { is: 'idle' }
              : previous;
        return null;
      }
      if (this.generated.value.hash !== generated.hash) return null;
      this.compileFailed(error instanceof Error ? error.message : String(error));
      this.compileIssues.value = error instanceof CompileFailure ? error.issues : [];
      return null;
    }
  }

  private async loadIntoEngine(artifact: Artifact) {
    const compiler = this.compiler;
    const g = this.generated.value;
    try {
      await this.engine.load(artifact, {
        values: { ...g.values },
        stepped: steppedParams(g),
        voices: !!g.voices,
        audioIn: g.audioIn,
        probes: g.probes.length,
        assets: this.assetLoads(),
      });
      // This version plays now: a load error it showed goes (its compile error cannot be, as it compiled).
      if (
        compiler === this.compiler &&
        this.generated.value.hash === artifact.hash &&
        this.engine.currentHash === artifact.hash &&
        this.compile.value.is === 'error'
      )
        this.compile.value = { is: 'ok' };
    } catch (error) {
      if (compiler !== this.compiler) return;
      const reason = error instanceof Error ? error.message : String(error);
      const playing = this.engine.currentHash;
      this.toast(
        'error',
        `Audio: ${reason}${playing ? ' (the previous sound keeps playing)' : ''}`,
      );
      // What plays is not this patch: say so where a patch that does not compile says it, until a load succeeds.
      if (this.generated.value.hash !== artifact.hash) return;
      this.compile.value = {
        is: 'error',
        message: playing
          ? `The sound of this version could not start, so den-kit keeps playing the last one that did: ${reason}`
          : `The sound of this version could not start: ${reason}`,
      };
    }
  }

  private audioStarting: Promise<boolean> | null = null;
  /**
   * Start audio once (concurrent callers share the attempt); true when it runs. Call from a user gesture, or with
   * `asked` false where a host runs the audio and nobody asked.
   */
  ensureAudio(asked = true): Promise<boolean> {
    if (this.engine.running) return Promise.resolve(true);
    this.audioStarting ??= this.enableAudio(asked).finally(() => {
      this.audioStarting = null;
    });
    return this.audioStarting;
  }

  async enableAudio(asked = true) {
    // Counted from before the start: the engine says that it runs before the sound is loaded.
    const work = this.soundWork;
    work.pending++;
    try {
      if (!(await this.engine.start(asked))) return false;
      if (work !== this.soundWork) return true; // the new work loads its own sound on start
      const artifact = this.compiler.cached(this.generated.value.hash);
      if (artifact) await this.loadIntoEngine(artifact);
      // A compile already on its way loads itself once audio runs; do not start a second one.
      else if (this.compile.value.is !== 'compiling' && this.compile.value.is !== 'waiting')
        await this.compileNow();
    } finally {
      work.pending--;
      void this.tellHostReady();
    }
    return true;
  }

  /**
   * Where a host runs the audio (src/host, HostAudio), the sound starts with no click to wait for: as den-kit
   * opens, and when a context that did not run yet begins to. MIDI follows, as after a click.
   */
  startHostedSound() {
    if (!this.hostAudio) return;
    void this.ensureAudio(false).then(ok => {
      if (ok) void this.connectMidi();
    });
  }

  /**
   * A host may resume audio without a click, or a new context may start after the old one stopped.
   * Load the sound compiled in the meantime and tell a waiting host when it is in place.
   */
  private async soundRuns() {
    const artifact = this.compiler.cached(this.generated.value.hash);
    const work = this.soundWork;
    // A compile or a load on its way brings its own sound in.
    if (
      artifact &&
      artifact.hash !== this.engine.currentHash &&
      !work.pending &&
      !this.compileTimer
    ) {
      work.pending++;
      try {
        await this.loadIntoEngine(artifact);
      } finally {
        work.pending--;
      }
    }
    void this.tellHostReady();
  }

  /**
   * Tell a host that runs the audio, once, that den-kit has done its part for the sound of the work it opened with
   * (src/host, HostAudio.ready): audio runs, no compile or load is on its way, whether the last one ended well or
   * not, and the assets and the audio input the sound waits for have arrived.
   */
  private async tellHostReady() {
    const inPlace = () =>
      !this.hostTold && this.engine.running && !this.soundWork.pending && !this.compileTimer;
    if (!this.hostAudio || !inPlace()) return;
    await this.engine.settled();
    // What began meanwhile tells the host when it ends.
    if (!inPlace()) return;
    this.hostTold = true;
    this.hostAudio.ready();
  }

  // ---- Playing ------------------------------------------------------------------------
  setInput(kind: TestSignal) {
    this.input.value = kind;
    this.engine.setTestSignal(kind);
  }
  /** `source` names the MIDI input a note came from; see sound/midi-input.ts. */
  noteOn(note: number, velocity = 100, source?: string) {
    this.engine.noteOn(note, velocity, source);
    this.heldNotes.value = this.engine.heldNotes;
  }
  noteOff(note: number, source?: string) {
    this.engine.noteOff(note, source);
    this.heldNotes.value = this.engine.heldNotes;
  }
  /** Stop everything (⌘.): release notes, reset DSP state and stop the output until something is played again. */
  panic() {
    this.engine.panic();
    this.heldNotes.value = this.engine.heldNotes;
  }

  private midiAccess: Promise<void> | null = null;
  /** Listen to every MIDI input (asked once, when the sound starts; refusing is fine). */
  connectMidi(): Promise<void> {
    this.midiAccess ??= (async () => {
      const nav = navigator as Navigator & { requestMIDIAccess?: () => Promise<MIDIAccess> };
      if (!nav.requestMIDIAccess) {
        this.midiState.value = 'unsupported';
        return;
      }
      try {
        const access = await nav.requestMIDIAccess();
        listenToMidi(access, {
          inputs: count => (this.midiInputs.value = count),
          noteOn: (note, velocity, source) => {
            this.usage?.tally('notes_midi');
            this.noteOn(note, velocity, source);
          },
          noteOff: (note, source) => this.noteOff(note, source),
          release: source => {
            this.engine.releaseSource(source);
            this.heldNotes.value = this.engine.heldNotes;
          },
          allNotesOff: () => {
            this.engine.allNotesOff();
            this.heldNotes.value = this.engine.heldNotes;
          },
          allSoundOff: () => this.panic(),
        });
        this.midiState.value = 'on';
      } catch {
        this.midiState.value = 'denied';
      }
    })();
    return this.midiAccess;
  }

  // ---- Assets ---------------------------------------------------------------------
  /**
   * Find a URL for every asset of the patch whose contents have none yet: a path that holds other contents gets
   * theirs, and a font is registered with the page again under its path's families.
   */
  async syncAssets() {
    const stale = Object.values(assetsOf(this.doc.value.files)).filter(
      a => this.assetSources.get(a.id) !== assetSource(a),
    );
    const loading = new Set(stale.map(asset => asset.id));
    this.loadingAssets.value = loading;
    if (!stale.length) return;
    const urls = await Promise.all(
      stale.map(a =>
        this.assets.url(a).catch(error => {
          if (
            this.loadingAssets.value === loading &&
            error instanceof Error &&
            error.name === 'TimeoutError'
          )
            this.toast('warn', `Loading "${a.name}" timed out. Reopen the work to try again.`);
          return null;
        }),
      ),
    );
    // A path that changed again meanwhile is left to the call that change made.
    const now = assetsOf(this.doc.value.files);
    const next = { ...this.assetUrls.value };
    const fonts: AssetMeta[] = [];
    stale.forEach((asset, i) => {
      if (!now[asset.id] || assetSource(now[asset.id]!) !== assetSource(asset)) return;
      const url = urls[i];
      // A URL let go of meanwhile (the contents left the work and came back) is left to the call their return made,
      // as is a path that call shows already.
      if (url ? !this.assets.shows(url) : this.assetSources.get(asset.id) === assetSource(asset))
        return;
      // Contents not here (yet) show nothing rather than what the path held before.
      if (!url) {
        delete next[asset.id];
        return;
      }
      next[asset.id] = url;
      this.assetSources.set(asset.id, assetSource(asset));
      if (isFontAsset(asset)) fonts.push(asset);
    });
    this.assetUrls.value = next;
    if (this.loadingAssets.value === loading) this.loadingAssets.value = new Set();
    await Promise.all(fonts.map(asset => this.registerFont(asset, next[asset.id]!)));
  }
  /** The work's files whose contents the storage does not hold (a read that fails counts as missing), sorted. */
  private async missingContents(doc: PatchDocument): Promise<string[]> {
    const missing: string[] = [];
    for (const [path, file] of Object.entries(doc.files)) {
      if (!isContent(file) || !file.hash || file.url) continue;
      if (!(await this.assets.bytes(file.hash).catch(() => null))) missing.push(path);
    }
    return missing.sort();
  }
  /** Say which of a work's files have lost their contents, while that work is still open. */
  private async sayMissing(doc: PatchDocument) {
    const missing = await this.missingContents(doc);
    if (!missing.length || this.doc.value.id !== doc.id) return;
    const one = missing.length === 1;
    this.toast(
      'warn',
      `${listPaths(missing)} ${one ? 'has' : 'have'} lost ${one ? 'its' : 'their'} contents, so ${one ? 'it does' : 'they do'} not show or play; exporting the work leaves ${one ? 'it' : 'them'} out.`,
    );
  }
  /** Register a font asset with the page under its path's families, in place of what the path held before. */
  private async registerFont(asset: AssetMeta, url: string) {
    if (typeof FontFace === 'undefined') return;
    let faces: FontFace[] = [];
    try {
      faces = await withDeadline(30_000, () =>
        Promise.all(
          assetFontFamilies(asset.id).map(family => new FontFace(family, `url("${url}")`).load()),
        ),
      );
    } catch {
      this.toast('warn', `The font "${asset.name}" could not be read.`);
    }
    if (this.assetSources.get(asset.id) !== assetSource(asset)) return;
    for (const old of this.fontFaces.get(asset.id) ?? []) document.fonts.delete(old);
    for (const face of faces) document.fonts.add(face);
    if (faces.length) this.fontFaces.set(asset.id, faces);
    else this.fontFaces.delete(asset.id);
  }

  /** Add one file and its uses in one undo step. Return null if refused. */
  async addAssetFile(file: NamedBlob, then?: AssetPlacement): Promise<AssetMeta | null> {
    const [asset] = await this.addAssetFiles([file], then);
    return asset ?? null;
  }

  /** Read a batch serially so only one file needs a decoder at a time. Resolve the paths
   * together at commit time, since another edit can take a name while the bytes arrive. */
  async addAssetFiles(files: readonly NamedBlob[], then?: AssetPlacement): Promise<AssetMeta[]> {
    const epoch = this.importEpoch;
    const kept: { meta: AssetMeta; file: NamedBlob }[] = [];
    const failed: string[] = [];
    const batch = Symbol();
    try {
      for (const [index, file] of files.entries()) {
        const name = file.name ?? 'file';
        this.addingFiles.value = new Map(this.addingFiles.value).set(
          batch,
          `Adding file ${index + 1} of ${files.length}…`,
        );
        if (then?.soundsOnly && typeOfPath(assetName(name)).as !== 'audio') {
          failed.push(`"${name}" is not a sound file den-kit reads (${SOUND_FORMATS}).`);
          continue;
        }
        try {
          const meta = await withDeadline(120_000, () =>
            this.assets.add(file, path => !!this.doc.value.files[path]),
          );
          kept.push({ meta, file });
        } catch (error) {
          if (error instanceof Error && error.name === 'TimeoutError') {
            this.toast(
              'error',
              `Adding "${name}" timed out. No files from this batch were added. Try again.`,
            );
            return [];
          }
          failed.push(error instanceof Error ? error.message : String(error));
        }
        if (epoch !== this.importEpoch) {
          this.toast('info', 'The work changed. Add the files again to keep them here.');
          return [];
        }
      }
    } finally {
      this.addingFiles.value.delete(batch);
      triggerRef(this.addingFiles);
    }

    const filesAtCommit = { ...this.doc.value.files };
    // The final operation checks the whole work. Only recheck it file by file if
    // this batch might exceed a limit, so a large project is not measured N times.
    const checkEach =
      Object.keys(filesAtCommit).length + kept.length > WORK_LIMITS.files ||
      totalBytes(filesAtCommit) + kept.reduce((sum, entry) => sum + entry.meta.bytes, 0) >
        WORK_LIMITS.workBytes;
    const accepted: AssetMeta[] = [];
    const warnings: string[] = [];
    const intents: Intent[] = [];
    for (const { meta, file } of kept) {
      const placed = this.assets.place(meta, file.name ?? 'file', path => !!filesAtCommit[path]);
      filesAtCommit[placed.id] = assetFile(placed);
      const reason = checkEach && overLimits(filesAtCommit);
      if (reason) {
        delete filesAtCommit[placed.id];
        failed.push(`"${placed.name}" was left out. ${reason}`);
        continue;
      }
      intents.push({ op: 'addAsset', asset: placed });
      if (then) intents.push(...then.intents(placed, accepted.length, file));
      accepted.push(placed);
      if (isOtherSound(placed.id, file.type))
        warnings.push(
          `"${placed.name}" was added to the work's files. A Sampler can't play it (${SOUND_FORMATS} only).`,
        );
    }
    // Many notices would crowd each other out. Keep a large batch's reasons in Assets.
    const report = (messages: string[]) => {
      this.importWarnings.value = messages.length > 3 ? messages : [];
      if (this.importWarnings.value.length)
        this.toast('warn', `${messages.length} import warnings. Open Assets for details.`);
      else for (const message of messages) this.toast('warn', message);
    };
    if (!accepted.length) {
      report(failed);
      return [];
    }
    const label =
      then?.label ??
      (accepted.length === 1
        ? `Add ${accepted[0]!.name}`
        : `Add ${accepted.length} ${then?.soundsOnly ? 'sounds' : 'files'}`);
    const result = this.commit(intents, { label });
    if (!result.ok) {
      report([...failed, result.error.message]);
      return [];
    }
    then?.onCreated?.(result.created);
    report([...failed, ...warnings]);
    await this.syncAssets();
    return epoch === this.importEpoch ? accepted : [];
  }

  /** Drop sound files onto the patch with a Sampler for each, all in one undo step. */
  async addSamplers(files: readonly NamedBlob[], at: XY, inside?: string): Promise<string[]> {
    let created: string[] = [];
    const added = await this.addAssetFiles(files, {
      soundsOnly: true,
      intents: (meta, index, file) => [
        {
          op: 'addNode',
          node: samplerNode(
            meta,
            at,
            index,
            inside,
            file.name?.trim().replace(/\.[^.]+$/, '') || meta.name,
          ),
        },
      ],
      onCreated: ids => (created = ids),
    });
    return added.length ? created : [];
  }
  /**
   * A file from a public URL, fetched by the host and kept as an asset would be when dropped (its type and size
   * checked); not yet in the work (the caller adds it). Throws with the reason it cannot.
   */
  async importFromUrl(url: string, name?: string): Promise<{ asset: AssetMeta; url: string }> {
    const from = this.feature('importFromUrl');
    if (from.is === 'unavailable') throw new Error(from.says.reason);
    const got = await withDeadline(120_000, () => from.fetch.get(url, MAX_ASSET_BYTES));
    // The URL names the file only when the caller does not. Escapes that are not UTF-8 (a name in
    // Shift_JIS, a bare %) stay as written: the name is cleaned as a dropped file's is.
    let fromUrl = name ? '' : (new URL(got.url).pathname.split('/').at(-1) ?? '');
    try {
      fromUrl = decodeURIComponent(fromUrl);
    } catch {
      /* kept as written */
    }
    const file = new File([got.bytes as BlobPart], name || fromUrl || 'imported', {
      type: got.type,
    });
    const asset = await withDeadline(120_000, () =>
      this.assets.add(file, path => !!this.doc.value.files[path]),
    );
    return { asset, url: got.url };
  }

  // ---- Persistence --------------------------------------------------------------
  recordNotSaved(key: string) {
    if (key.startsWith(COPY_PREFIX)) return; // restore reports this failure with recovery options.
    const message =
      key === MY_PARTS_KEY
        ? MY_PARTS_NOT_SAVED
        : 'den-kit could not save your changes; export the work to keep it.';
    this.toast('warn', message, key);
  }
  /** Start saving once the work is ours and the first start screen has closed. */
  beginAutosave({ immediate = false }: { immediate?: boolean } = {}) {
    this.autosaveHeld = false;
    if (immediate) this.saveNow();
    else this.scheduleSave();
  }
  private scheduleSave() {
    if (this.autosaveHeld || !this.storage || this.refused.value) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    // Coalesce a drag's moves, but keep saving while changes continue.
    this.saveTimer = setTimeout(() => this.saveNow(), 250);
    this.saveMaxTimer ??= setTimeout(() => this.saveNow(), 2000);
  }
  async flush() {
    await this.finishMyParts();
    this.saveNow();
    try {
      await this.storage?.flush?.();
    } finally {
      await this.pod?.flush();
    }
  }
  saveNow() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.saveMaxTimer) {
      clearTimeout(this.saveMaxTimer);
      this.saveMaxTimer = null;
    }
    if (this.refused.value || !this.storage) return;
    const recovery = this.autosaveRecovery.value;
    if (this.autosaveHeld || (recovery && recovery.status !== 'kept')) return;
    try {
      this.storage.setItem(AUTOSAVE_KEY, JSON.stringify(makeSaveRecord(this.doc.value)));
    } catch {
      this.recordNotSaved(AUTOSAVE_KEY);
    }
  }
  /** Read which conversation is a work's, from the host's storage. */
  private async readConversation(work: string) {
    const storage = this.host?.storage;
    if (!storage) return;
    let thread: string | null;
    try {
      thread = await withDeadline(30_000, () => storage.read(`${CONVERSATION_KEY}${work}`));
    } catch {
      if (this.doc.value.id === work && !this.conversations.has(work))
        this.toast(
          'warn',
          'Could not open this work’s previous conversation. Reopen den-kit to try again.',
        );
      return;
    }
    // A conversation this window kept for the work meanwhile is newer than what was read.
    if (this.conversations.has(work)) return;
    this.conversations.set(work, thread);
    if (this.doc.value.id === work) this.conversation.value = thread;
  }
  /** Keep which conversation is the open work's (null: none, the next request starts one). */
  keepConversation(thread: string | null) {
    this.conversation.value = thread;
    this.conversations.set(this.doc.value.id, thread);
    const storage = this.host?.storage;
    if (this.refused.value || !storage) return;
    const work = this.doc.value.id;
    const key = `${CONVERSATION_KEY}${work}`;
    void withDeadline(30_000, () =>
      thread ? storage.write(key, thread) : storage.remove(key),
    ).catch(() => {
      if (this.doc.value.id === work && this.conversations.get(work) === thread)
        this.toast(
          'warn',
          'Could not confirm the conversation was saved. It may be different when you reopen this work.',
        );
    });
  }
  exportText() {
    return serializeDocument(this.doc.value);
  }
  /**
   * The work as a work file: its record, the contents of its files (a file that opens anywhere) and its playable
   * build when it can be made, all as the work was when the export started. What is left out is said: files whose
   * contents are missing (named once, for the work file and its build), and what the build could not make.
   */
  async exportWork(): Promise<Uint8Array> {
    const took = this.usage?.timed();
    const modules = Object.keys(this.doc.value.nodes).length;
    try {
      const written = await this.writeWork();
      const seq = this.usage?.event(
        'work.export',
        { ok: true, modules, ...written.facts },
        took?.(),
      );
      // What a work that is exported holds is recorded with it.
      this.usage?.workState(written.doc, { parent: seq });
      return written.bytes;
    } catch (error) {
      this.usage?.event('work.export', { ok: false, modules }, took?.());
      throw error;
    }
  }
  private async writeWork() {
    const snapshot = playableSnapshot(this);
    const { doc } = snapshot;
    let build: PlayableBuild | undefined;
    let buildMissing: string[] = [];
    try {
      const made = await buildPlayable(this, snapshot);
      build = made.build;
      for (const note of made.notes) this.toast('warn', note);
      buildMissing = made.missing;
    } catch (error) {
      this.toast(
        'warn',
        `The work file has no playable build: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const written = await writeWorkFile(
      doc,
      hash => this.assets.bytes(hash).catch(() => null),
      build,
    );
    // Each file is named once: what the work file leaves out, its build lacks too.
    if (written.missing.length)
      this.toast(
        'warn',
        `The work file leaves out ${listPaths(written.missing)}, whose contents are missing.`,
      );
    // What only the build lacks: den-kit's own files it could not read (a work file names them
    // without carrying them), and contents whose read failed while the build was made.
    const buildOnly = buildMissing.filter(path => !written.missing.includes(path)).sort();
    if (buildOnly.length)
      this.toast(
        'warn',
        `The playable build leaves out ${listPaths(buildOnly)}: ${buildOnly.length === 1 ? 'it' : 'they'} could not be read (export again).`,
      );
    return {
      doc,
      bytes: written.bytes,
      facts: { bytes: written.bytes.length, playable: !!build, missing: written.missing.length },
    };
  }
  /** Download only. Importing the copy later goes through all the usual work file checks. */
  async exportAutosaveCopy(raw: string) {
    const written = await withDeadline(120_000, signal =>
      writeAutosaveCopy(raw, hash => {
        signal.throwIfAborted();
        return this.assets.bytes(hash).catch(() => null);
      }),
    );
    if (!written) {
      this.toast(
        'warn',
        'The autosave is too damaged to make a work file. The original record is saved as text for manual recovery.',
      );
      return null;
    }
    if (written.missing.length)
      this.toast('warn', `The copy lacks the contents of ${listPaths(written.missing)}.`);
    if (written.incomplete)
      this.toast(
        'warn',
        'Some file entries in the autosave were unreadable. Their contents could not be included.',
      );
    this.toast(
      'info',
      'Check the copy with Patch → Import in a compatible version of den-kit. Export your current work first.',
    );
    return written.bytes;
  }
  /** Open a work file in place of this work (one undo step); false when it is refused. */
  async importWork(file: File | OpenedFile | Uint8Array): Promise<boolean> {
    if (this.importing.value) return false;
    // Read nothing larger than a work file can be (its files and its playable build).
    const largest = WORK_LIMITS.workBytes * 2;
    const tooLarge = (name: string, bytes: number) => {
      this.toast('error', `Import refused: ${name} is larger than a work file can be.`);
      this.usage?.event('work.import', { ok: false, reason: 'too-large', bytes });
      return false;
    };
    if ('size' in file && file.size > largest) return tooLarge(file.name, file.size);
    const epoch = this.loadEpoch.value;
    this.importProgress.value = 'Reading the work file…';
    try {
      let bytes: Uint8Array;
      if ('read' in file) {
        const contents = await withDeadline(120_000, () => file.read(largest));
        if (contents.is === 'too-large') return tooLarge(file.name, contents.bytes);
        if (contents.is === 'unreadable')
          throw new Error(`den-kit could not read ${file.name}. Check the file and try again.`);
        bytes = contents.bytes;
      } else if ('arrayBuffer' in file)
        bytes = new Uint8Array(await withDeadline(120_000, () => file.arrayBuffer()));
      else bytes = file;
      return await this.openWorkBytes(bytes, epoch);
    } catch (error) {
      if (!(error instanceof Error && error.name === 'TimeoutError')) throw error;
      this.toast(
        'error',
        'Import timed out. Your work is still open. Check the file and try again.',
      );
      return false;
    } finally {
      this.importProgress.value = '';
    }
  }
  private async openWorkBytes(bytes: Uint8Array, epoch: number): Promise<boolean> {
    const took = this.usage?.timed();
    const refused = (reason: Refusal | 'other') => {
      this.usage?.event('work.import', { ok: false, reason, bytes: bytes.length }, took?.());
      return false;
    };
    this.importProgress.value = 'Checking the work file…';
    const read = await withDeadline(120_000, () => readWorkFile(bytes, catalog));
    if (!read.ok) {
      this.toast('error', `Import refused: ${read.error}`);
      return refused(read.why);
    }
    // The work opens only once its files' contents are kept.
    try {
      let saved = 0;
      for (const data of read.contents.values()) {
        this.importProgress.value = `Saving file ${++saved} of ${read.contents.size}…`;
        await withDeadline(120_000, () => this.assets.put(data));
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') throw error;
      this.toast(
        'error',
        `Import refused: its files could not be kept (${error instanceof Error ? error.message : String(error)}).`,
      );
      return refused('other');
    }
    if (this.loadEpoch.value !== epoch) {
      this.toast(
        'warn',
        'The work file was not opened, because another work was opened while it was read.',
      );
      return refused('other');
    }
    this.replace(read.doc, 'Import');
    this.imported(bytes.length, read.report, took?.());
    this.report(read.report);
    // The code parts as the work file has them built show until the workspace runs them.
    const parts = Object.entries(read.build).filter(([path]) => path.startsWith(PARTS_FOLDER));
    const previews = this.codeParts;
    if (parts.length && previews) {
      this.importProgress.value = 'Saving code part previews…';
      await withDeadline(120_000, () =>
        previews.keep(
          Object.fromEntries(parts.map(([path, data]) => [path.slice(PARTS_FOLDER.length), data])),
          null,
        ),
      ).catch((error: unknown) =>
        this.toast(
          'warn',
          error instanceof Error && error.name === 'TimeoutError'
            ? 'Your work opened. Saving code part previews timed out. Open Code to rebuild them.'
            : `The code parts as the work file has them built could not be kept (${error instanceof Error ? error.message : String(error)}); they show once the workspace builds them.`,
        ),
      );
    }
    return true;
  }
  importText(text: string): boolean {
    const parsed = parseDocument(text, catalog, 'import');
    if (!parsed.ok) {
      this.toast('error', `Import refused: ${parsed.error}`);
      this.usage?.event('work.import', { ok: false, reason: parsed.why, bytes: text.length });
      return false;
    }
    this.replace(parsed.doc, 'Import');
    this.imported(text.length, parsed.report);
    this.report(parsed.report);
    return true;
  }
  /** The usage records of the work that was just opened from a file. */
  private imported(bytes: number, report: readonly Issue[], place?: Place) {
    const seq = this.usage?.event('work.import', importFacts(this.doc.value, bytes, report), place);
    this.usage?.workStarted({ how: 'import' }, { parent: seq });
  }
  private report(report: readonly Issue[]) {
    for (const issue of report.slice(0, 6))
      this.toast(issue.severity === 'error' ? 'error' : 'warn', issue.message);
    if (report.length > 6) this.toast('warn', `…and ${report.length - 6} more repairs.`);
  }

  // ---- Misc ------------------------------------------------------------------------
  /** Whether a feature is there where den-kit runs, with the parts it needs (src/host/availability.ts). */
  feature<F extends Feature>(feature: F): Availability<F> {
    return availability(feature, this.environment.value);
  }

  toast(kind: Toast['kind'], text: string, recordKey?: string) {
    if (recordKey && this.toasts.value.some(t => t.recordKey === recordKey)) return;
    const id = ++this.toastSerial;
    this.toasts.value = [...this.toasts.value.slice(-4), { id, kind, text, recordKey }];
    setTimeout(
      () => {
        this.toasts.value = this.toasts.value.filter(t => t.id !== id);
      },
      kind === 'error' ? 9000 : 5000,
    );
  }
  select(ids: string[]) {
    this.selection.value = ids;
  }
  selectEdges(ids: string[]) {
    this.edgeSelection.value = ids;
  }
  touch() {
    triggerRef(this.doc);
  }
}

function samePartSource(a: PartDef['from'], b: PartDef['from']) {
  return a?.id === b?.id && a?.version === b?.version && a?.hash === b?.hash;
}

function safeStorage(): StorageLike | null {
  try {
    const s = globalThis.localStorage;
    s.setItem('den-kit:probe', '1');
    s.removeItem('den-kit:probe');
    return s;
  } catch {
    return null;
  }
}

/** Paths for a message: "a", "a and b", "a, b and c", the rest counted after five. */
export function listPaths(paths: readonly string[]): string {
  const shown = paths.length > 5 ? [...paths.slice(0, 5), `${paths.length - 5} more`] : paths;
  return shown.length > 1
    ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`
    : (shown[0] ?? '');
}
