import buildProcess from './build-process.mjs?raw';
// The work's pod: boots it when the work first needs it (the AI's first command,
// a code part to show, the Code view), keeps its copy of the screen project,
// the work's assets included so code can import them, in step with the document
// (an undo, an edit in den-kit or another work loaded is written into the pod),
// installs packages when package.json changes, keeps
// the project builder running, runs commands for
// the AI and the person (logged, with their output), and reads the project back
// after a command so what changed lands in the document as one step (and undoes
// with it): text files as they are, assets once they pass the checks a file added
// by hand passes. What a command did to an asset that does not land is put back, and
// so are the text files it changed when the work refuses them.
//
// The document is the record; the pod is the workbench. node_modules, .git and
// dist live only in the pod.
import { ref, shallowRef, watch, type Ref } from 'vue';
import { withDeadline } from '../work/deadline.ts';
import type { Author } from '../work/history.ts';
import type { OpError } from '../work/op-error.ts';
import type { Intent } from '../work/ops.ts';
import type { PatchDocument } from '../work/schema.ts';
import {
  ASSETS,
  WORK_LIMITS,
  checkPath,
  fileTooLarge,
  isContent,
  isGenerated,
  isTextPath,
  overLimits,
  sha256,
  textFiles,
  type FileSource,
  type WorkFile,
} from '../work/files.ts';
import { usesOfAsset } from '../work/asset-uses.ts';
import { assetFile, assetSource, assetsOf, type AssetMeta } from '../work/ui.ts';

const byteLength = (text: string) => new TextEncoder().encode(text).length;
import { controlsSource, templateFiles } from './template.ts';
import { parameters } from '../work/parameters.ts';
import type { Catalog } from '../work/catalog.ts';
import type { Availability } from '../host/availability.ts';
import type { Says } from '../host/index.ts';
import type { PodHost, PodProcess, PodRunResult } from '../host/workspace.ts';
import { PodUnavailable, keepEnd } from './pod-io.ts';

/** What the workspace needs from the editing session: the work, its assets' contents, and commit() for what changed. */
export interface WorkspaceSession {
  readonly doc: Readonly<Ref<PatchDocument>>;
  readonly assets: {
    /** The contents of one of the work's assets (written into the pod too). */
    read(asset: AssetMeta): Promise<Uint8Array | null>;
    /** Check contents a command made for an asset at `path`, as a file added by hand is checked, and keep them: the asset they make (throws why not). */
    keep(path: string, bytes: Uint8Array): Promise<AssetMeta>;
  };
  /** The paths of the assets the work's sound reads, as its patch is now. */
  soundAssets(): string[];
  commit(
    intents: Intent[],
    options?: { author?: Author; label?: string },
  ): { ok: true } | { ok: false; error: OpError };
  /** What the work's blocks and controls are (its parameters go into the pod as src/kit/controls.ts). */
  readonly catalog: Catalog;
}

/** Lands operations on the work as one step, or says why it cannot. */
export type Land = (intents: Intent[]) => { ok: true } | { ok: false; message: string };
/** How a file of the project changed. */
export type FileChange = 'changed' | 'new' | 'deleted';
/** What reading the project back did: how each file changed (kept in the work unless refused), what was left out and why. */
export interface ReadBack {
  changes: Record<string, FileChange>;
  skipped: string[];
  /** Why the changes could not be kept: the work is as it was. */
  refused?: string;
}

/** The pod as an AI's tools use it. */
export interface PodAccess {
  /** Why it cannot be used and what fixes that; null when it can. */
  unavailable(): { reason: string; fix?: string } | null;
  /** Started and in step with the work (the first call boots it: up to a few minutes on a fresh pod). */
  ensure(): Promise<void>;
  /** Each command or write and its read-back share one place in the queue and one author. */
  bash(
    command: string,
    timeoutMs: number,
    land: Land,
  ): Promise<ReadBack & { result: PodRunResult }>;
  readFile(path: string): Promise<string | null>;
  writeFile(path: string, text: string, land: Land): Promise<ReadBack>;
  /** The project's folder in the pod. */
  projectDir(): string;
  /** The code parts on the plugin as they reported (element id → report). */
  parts(): Record<string, PartReport>;
  status(): { state: string; message: string };
}

/**
 * Where the pod stands. Off, nothing has asked for it yet. While it is being prepared, and when it is
 * ready, it says what it is doing. When it cannot be used or has failed, it says why, and what the person
 * can do when there is something.
 */
export type PodStatus =
  | { is: 'off' }
  | { is: 'booting' | 'syncing' | 'installing' | 'starting' | 'ready'; message: string }
  | { is: 'unavailable' | 'failed'; message: string; fix?: string; retry?: 'sync' };
/** What a status says; nothing while the pod is off. */
export const statusMessage = (status: PodStatus): string =>
  'message' in status ? status.message : '';
/** What the person can do about a status, when it names something. */
export const statusFix = (status: PodStatus): string | undefined =>
  'fix' in status ? status.fix : undefined;
export type PodWho = 'ai' | 'you' | 'den-kit';
export interface PodLogEntry {
  id: number;
  who: PodWho;
  command: string;
  output: string;
  exitCode: number | null;
  running: boolean;
  timedOut: boolean;
  ms: number;
  at: number;
}
/** What a code part on the plugin reported about itself (PluginCode.vue). */
export interface PartReport {
  part: string;
  state: 'loading' | 'ready' | 'missing' | 'error';
  /** Its settings as the part declares them (the inspector shows them). */
  props?: Record<string, unknown>;
  interactive?: boolean;
  error?: string;
  /** Its last console lines and errors (newest last). */
  logs: string[];
  /** When it last (re)loaded (ms since epoch). */
  at?: number;
}
/** How long the steps took (the Code view and the pod check show them). */
export interface PodTimings {
  bootMs?: number;
  syncMs?: number;
  installMs?: number;
  builderMs?: number;
}

/** What a host without a workspace says, as the error a pod that cannot be used fails with. */
const noTools = (says: Says) => new PodUnavailable(says.reason, says.fix);

const READY: PodStatus = { is: 'ready', message: 'Ready.' };

const COMMAND_TIMEOUT = 120_000;
const MAX_COMMAND_TIMEOUT = 600_000;
const FLUSH_TIMEOUT = 5000;
const LOG_LIMIT = 200;
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
/** git with an identity and no signing (the pod has no config of its own). */
export const GIT =
  'git -c user.name=den-kit -c user.email=den-kit@localhost -c init.defaultBranch=main -c commit.gpgsign=false';
const LIST_FILES = `${GIT} ls-files -co --exclude-standard 2>/dev/null || find . -path ./node_modules -prune -o -path ./.git -prune -o -path ./dist -prune -o -type f -print`;
/** den-kit's own git index of the stored assets as it wrote them: what a command changed or removed shows against it. */
const ASSET_INDEX = '.git/den-kit-assets';
const ASSET_MARK = '--den-kit-assets--';
/** Where an asset a command made comes from, as the work records it. */
const MADE_IN_PROJECT: FileSource = { title: 'Made by a command in the project' };
const binary = (text: string) => text.includes('\u0000') || text.includes('\uFFFD');
/** A reason without its full stop, to go on with what den-kit did. */
const unstop = (reason: string) => reason.replace(/\.$/, '');
/** A change the parts' pages are made of (sources, the page, static files): parts reload unless the project builder did it. */
const shown = (path: string) =>
  path.startsWith('src/') || path.startsWith('public/') || path === 'index.html';
class ProjectRetryFailed extends PodUnavailable {
  constructor() {
    super('Code tools could not restart.', 'Close and reopen den-kit, then try again.');
  }
}

/** How den-kit installs packages: from the npm registry only, without running their install scripts. */
const NPM_INSTALL =
  'npm install --ignore-scripts --registry=https://registry.npmjs.org/ --no-audit --no-fund';

export class PodSession {
  /** File writes can fail independently of the builder, which can also restart on its own. */
  private toolsStatus: PodStatus = { is: 'off' };
  private fileStatus: PodStatus | null = null;
  readonly status = shallowRef<PodStatus>(this.toolsStatus);
  readonly log = shallowRef<PodLogEntry[]>([]);
  /** The end of what the project builder printed. */
  readonly builderOutput = ref('');
  readonly parts = shallowRef<Record<string, PartReport>>({});
  /** Bumped when the project's files changed (parts reload unless the project builder already reloaded them). */
  readonly reloads = ref(0);
  readonly timings = ref<PodTimings>({});
  projectDir = '';
  /** Whether the host has a workspace: with it, how it makes a pod; without it, what to say. */
  readonly tools: Availability<'codeTools'>;
  private host: PodHost | null = null;
  private booting: Promise<PodHost> | null = null;
  private retrying: Promise<PodHost> | null = null;
  /** The pod's files as den-kit last wrote or read them (path → text). */
  private known = new Map<string, string>();
  /** The work's assets in the pod as den-kit last wrote them (path → what their contents are). */
  private knownAssets = new Map<string, string>();
  /** Null until the initial file cleanup and git initialization have run on this disk. */
  private repository: boolean | null = null;
  /** Null after read-back. While changes are pending, include explicit writes even if git ignores them. */
  private readonly unread = shallowRef<Set<string> | null>(null);
  get pendingChanges() {
    return this.unread.value !== null;
  }
  private installedFor: string | null = null;
  private builder: PodProcess | null = null;
  private builderStart: Promise<void> | null = null;
  /** The project builder stopped for an install (its end is not a crash). */
  private paused: PodProcess | null = null;
  /** The last install failed: its guidance stays when the project builder is ready again. */
  private installFailed = false;
  /** The project builder stopped soon after starting this many times in a row (den-kit stops restarting it at 3). */
  private crashes = 0;
  private disposed = false;
  private queue: Promise<unknown> = Promise.resolve();
  private syncQueued = false;
  private controlsText = '';
  /** The work this pod belongs to (its disk is that work's): set when it boots. */
  private work: string | null = null;
  /** den-kit's own kit files (the behaviors), written into the project as they are. */
  private readonly kit: Readonly<Record<string, string>>;
  private entries = 0;
  private stopWatch: (() => void) | null = null;
  private stopWork: () => void;
  private switching: Promise<PodHost> | null = null;
  private buildEpoch = 0;
  private readonly session: WorkspaceSession;

  constructor(
    session: WorkspaceSession,
    tools: Availability<'codeTools'>,
    kit: Readonly<Record<string, string>>,
  ) {
    this.session = session;
    this.tools = tools;
    this.kit = kit;
    this.stopWork = watch(
      () => session.doc.value.id,
      () => {
        if (this.work !== null && this.otherWork()) void this.ensure().catch(() => {});
      },
      { flush: 'sync' },
    );
    if (tools.is === 'unavailable')
      this.set({ is: 'unavailable', message: tools.says.reason, fix: tools.says.fix });
  }

  get available(): boolean {
    return this.tools.is === 'available';
  }
  get kind() {
    return this.host?.kind ?? (this.tools.is === 'available' ? this.tools.workspace.kind : null);
  }
  get booted(): boolean {
    return !!this.host;
  }
  /** Its first start takes minutes: start it as soon as den-kit first opens. */
  get startsEarly(): boolean {
    return this.tools.is === 'available' && !!this.tools.workspace.startEarly;
  }
  get retryable(): boolean {
    const status = this.status.value;
    return (
      this.available &&
      (status.is === 'failed' || status.is === 'unavailable') &&
      (!this.builder?.running || status.retry === 'sync' || this.otherWork())
    );
  }

  /** Flush an existing pod's disk before its renderer closes; never boot or wait on its command queue. */
  async flush(): Promise<void> {
    const host = this.host;
    if (!host || host.closed) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        host.run('sync', { cwd: host.home, timeoutMs: 2500 }).then(async r => {
          if (host.settleMs) await new Promise(settled => setTimeout(settled, host.settleMs));
          return r;
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Project storage synchronization failed.')),
            FLUSH_TIMEOUT,
          );
        }),
      ]);
      if (result.exitCode !== 0 || result.timedOut)
        throw new Error('Project storage synchronization failed.');
    } catch {
      throw new Error('Project storage synchronization failed.');
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /** The pod, booted and in step with the work (the template stands in when the work has no project yet). */
  ensure(): Promise<PodHost> {
    if (this.tools.is === 'unavailable') return Promise.reject(noTools(this.tools.says));
    if (this.switching) return this.switching;
    if (this.otherWork() || this.host?.closed) {
      this.set({ is: 'syncing', message: 'Preparing code tools for this work…' });
      this.switching = (async () => {
        for (;;) {
          try {
            const host = await this.switchWork();
            if (!this.otherWork()) return host;
          } catch (error) {
            if (!this.otherWork()) throw error;
            // Another work was selected during boot. Shutdown errors must preserve that disk.
            if (!(error instanceof Error && error.message === 'Another work is open.')) {
              this.set({
                is: 'failed',
                message: 'Code tools could not close the previous work.',
                fix: 'Retry code tools. If this continues, reopen den-kit.',
              });
              throw error;
            }
          }
        }
      })().finally(() => {
        this.switching = null;
      });
      return this.switching;
    }
    if (!this.booting) {
      const attempt = this.boot().catch(error => {
        if (this.booting === attempt) this.booting = null;
        throw this.failed(error);
      });
      this.booting = attempt;
    }
    return this.booting;
  }

  private async switchWork(): Promise<PodHost> {
    await this.booting?.catch(() => {});
    await this.queue;
    this.paused = this.builder;
    if (!this.host?.closed) await this.builder?.stop();
    await this.flush();
    this.paused = null;
    this.stopWatch?.();
    this.stopWatch = null;
    this.host?.dispose?.();
    this.host = null;
    this.booting = null;
    this.builder = null;
    this.work = null;
    this.syncQueued = false;
    this.setFileStatus(null);
    this.controlsText = '';
    this.repository = null;
    this.known.clear();
    this.knownAssets.clear();
    this.parts.value = {};
    this.log.value = [];
    this.builderOutput.value = '';
    this.unread.value = null;
    this.installedFor = null;
    this.installFailed = false;
    this.timings.value = {};
    this.retrying = null;
    this.crashes = 0;
    this.booting = this.boot().catch(error => {
      this.booting = null;
      throw this.failed(error);
    });
    return this.booting;
  }

  /** Explicit recovery: keep a running builder for a file retry, otherwise restart on the same disk. */
  retry(): Promise<PodHost> {
    if (!this.available || this.otherWork() || this.host?.closed) return this.ensure();
    if (this.retrying) return this.retrying;
    const status = this.status.value;
    if (status.is === 'failed' && status.retry === 'sync' && this.builder?.running) {
      this.retrying = this.enqueue(() => this.syncFiles(), 'sync').finally(() => {
        this.retrying = null;
      });
      return this.retrying;
    }
    if (this.builder?.running) return Promise.reject(new ProjectRetryFailed());
    const previous = this.booting;
    const recovery = this.recover(previous).catch(error => {
      // A still-running process must not be duplicated by a later ordinary ensure().
      this.booting = this.host && this.repository !== null ? Promise.resolve(this.host) : null;
      throw this.failed(error);
    });
    this.retrying = recovery.finally(() => {
      this.retrying = null;
    });
    this.booting = this.retrying;
    return this.retrying;
  }

  private async recover(previous: Promise<PodHost> | null): Promise<PodHost> {
    await previous?.catch(() => undefined);
    if (!this.host || this.repository === null) return this.boot();
    return this.enqueue(async () => {
      const host = this.host!;
      if (this.builder?.running) throw new ProjectRetryFailed();
      await this.builderStart;
      if (this.builder?.running) throw new ProjectRetryFailed();
      this.crashes = 0;
      this.set({ is: 'starting', message: 'Restarting code tools…' });
      this.builder = null;
      this.stopWatch?.();
      this.stopWatch = null;
      const written = this.session.doc.value;
      await this.syncFiles();
      await this.finishStartup(written);
      return host;
    }, 'sync');
  }

  private failed(error: unknown): unknown {
    const reported =
      error instanceof ProjectRetryFailed || this.tools.is === 'unavailable'
        ? error
        : (this.tools.workspace.explain?.(error) ?? error);
    this.set({
      is: this.host ? 'failed' : 'unavailable',
      message: reported instanceof Error ? reported.message : String(reported),
      // An error that names nothing to do leaves what the status before it named.
      fix: reported instanceof PodUnavailable ? reported.fix : statusFix(this.status.value),
    });
    return reported;
  }

  /** The pod belongs to another work than the one open now (each work has its own disk). */
  private otherWork(): boolean {
    return this.work !== null && this.work !== this.session.doc.value.id;
  }

  private async boot(): Promise<PodHost> {
    const started = performance.now();
    if (!this.host) {
      this.set({ is: 'booting', message: 'Preparing code tools…' });
      const work = this.session.doc.value.id;
      this.work = work;
      if (this.tools.is === 'unavailable') throw noTools(this.tools.says);
      this.host = await this.tools.workspace.create(work, text => {
        if (this.status.value.is === 'booting') this.set({ is: 'booting', message: text });
      });
      this.projectDir = `${this.host.home}/work`;
      if (this.otherWork()) throw new Error('Another work is open.');
      this.timings.value = {
        ...this.timings.value,
        bootMs: Math.round(performance.now() - started),
      };
    }
    const host = this.host;
    this.set({ is: 'syncing', message: 'Preparing project files…' });
    const synced = performance.now();
    const written = this.session.doc.value;
    await this.writeAll(true);
    this.repository =
      (await this.system(`[ -d .git ] || ${GIT} init -q`, 'git init')).exitCode === 0;
    await this.excludeAssets();
    await this.indexAssets([...this.knownAssets.keys()], [], true);
    await this.system(
      `${GIT} rev-parse -q --verify HEAD >/dev/null || { ${GIT} add -A && ${GIT} commit -qm 'den-kit: start' >/dev/null; }`,
      'git commit',
    );
    this.timings.value = { ...this.timings.value, syncMs: Math.round(performance.now() - synced) };
    await this.finishStartup(written);
    return host;
  }

  /** A first install can take minutes. Keep writes out of the install and catch up
   * on edits before "ready" asks for a build of the current document. */
  private async finishStartup(written: PatchDocument) {
    if (this.disposed || this.otherWork()) return;
    await this.install(true);
    if (this.disposed || this.otherWork()) return;
    await this.ensureBuilder();
    while (!this.disposed && !this.otherWork() && written !== this.session.doc.value) {
      written = this.session.doc.value;
      await this.writeAll(false);
    }
    if (this.disposed || this.otherWork()) return;
    this.stopWatch = watch(
      () => this.session.doc.value,
      () => this.scheduleSync(),
    );
    this.builderReady();
  }

  private builderReady() {
    if (
      this.stopWatch &&
      this.toolsStatus.is === 'starting' &&
      this.builder?.running &&
      !this.installFailed
    )
      this.set(READY);
  }

  private set(status: PodStatus) {
    this.toolsStatus = status;
    this.showStatus();
  }

  private setFileStatus(status: PodStatus | null) {
    this.fileStatus = status;
    this.showStatus();
  }

  private showStatus() {
    const status = this.otherWork() ? this.toolsStatus : (this.fileStatus ?? this.toolsStatus);
    this.status.value =
      this.host?.closed && !this.otherWork() && status.is !== 'syncing'
        ? {
            is: 'failed',
            message: 'Code tools did not respond in time.',
            fix: 'Retry code tools. Your saved edits are still in this work.',
          }
        : status;
  }

  /** Work in order (file writes, installs and commands touch the same files). */
  private enqueue<T>(job: () => Promise<T>, kind: 'command' | 'sync' = 'command'): Promise<T> {
    const work = this.session.doc.value.id;
    const run = this.queue.then(() => {
      if (this.otherWork() || work !== this.session.doc.value.id)
        throw new Error('The work changed.');
      // A preceding write may have failed while this job waited. Never read stale files back into the work.
      if (kind !== 'sync' && this.fileStatus?.is === 'failed')
        throw new Error(this.fileStatus.message);
      return job();
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
  /** One pending write of the document into the pod at a time (a knob drag changes the document many times). */
  private scheduleSync() {
    // Another work's files never go onto this work's disk.
    if (this.syncQueued || !this.host || this.host.closed || this.otherWork()) return;
    this.syncQueued = true;
    void this.enqueue(async () => {
      this.syncQueued = false;
      await this.syncFiles();
    }, 'sync').catch(() => {});
  }

  private async syncFiles(discard = false) {
    const host = this.host!;
    const syncing: PodStatus = { is: 'syncing', message: 'Updating project files…' };
    // Most edits take no time in the project. Avoid blinking on every turn of a knob.
    const retry = this.fileStatus?.is === 'failed';
    if (retry) this.setFileStatus(syncing);
    const timer = setTimeout(() => {
      if (this.status.value.is === 'ready' && !this.otherWork()) this.setFileStatus(syncing);
    }, 300);
    try {
      // A failed command may have written files. Never let the next caller take credit for them.
      if ((discard || retry) && this.unread.value) {
        // A write can fail because its target is a folder. Never try to remove that folder.
        for (const path of this.unread.value) {
          const kind = await this.filesCommand(`if [ -d ${q(path)} ]; then echo directory; fi`);
          if (kind.trim() === 'directory') this.unread.value.delete(path);
        }
        await this.keep(() => ({ ok: false, message: 'The operation failed.' }));
      }
      await this.writeAll(false);
      this.setFileStatus(null);
      return host;
    } catch (error) {
      if (!this.otherWork() && !this.disposed)
        this.setFileStatus({
          is: 'failed',
          message: 'Code tools could not update the project files.',
          fix: 'Your edits are in the work. Retry code tools to update the preview.',
          retry: 'sync',
        });
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  // ---- files ------------------------------------------------------------------------------------
  /** The document's files (or the template, while the work has no project) plus den-kit's generated ones. */
  wanted(doc: PatchDocument = this.session.doc.value): Map<string, string> {
    const own = textFiles(doc.files);
    const files = new Map(Object.entries(Object.keys(own).length ? own : templateFiles()));
    for (const [path, text] of Object.entries(this.kit)) files.set(path, text);
    files.set('src/kit/controls.ts', controlsSource(parameters(doc, this.session.catalog)));
    return files;
  }

  private async filesCommand(command: string, cwd = this.projectDir) {
    const result = await this.host!.run(command, { cwd, timeoutMs: 60_000 });
    if (result.timedOut || result.exitCode !== 0)
      throw new PodUnavailable('Could not update the project files.', 'Retry code tools.');
    return result.output;
  }

  /** Write what changed in the document into the pod (everything on the first sync, removing what the work does not have). */
  private async writeAll(first: boolean) {
    const host = this.host;
    if (!host || this.otherWork()) return;
    const doc = this.session.doc.value;
    const wanted = this.wanted(doc);
    const assets = assetsOf(doc.files);
    if (first) {
      const listed = await this.filesCommand(
        `mkdir -p ${q(this.projectDir)} && cd ${q(this.projectDir)} && find . -path ./node_modules -prune -o -path ./.git -prune -o -path ./dist -prune -o -type f -print`,
        host.home,
      );
      const stale = listed
        .split('\n')
        .map(l => l.trim().replace(/^\.\//, ''))
        .filter(p => p && !wanted.has(p) && !assets[p] && !checkPath(p));
      if (stale.length) await this.filesCommand(`rm -f -- ${stale.map(q).join(' ')}`);
      this.known.clear();
      this.knownAssets.clear();
    }
    let changed = false,
      packageChanged = false;
    for (const [path, text] of wanted) {
      if (this.known.get(path) === text) continue;
      await host.writeFile(`${this.projectDir}/${path}`, text);
      this.known.set(path, text);
      if (shown(path)) changed = true;
      if (path === 'package.json') packageChanged = true;
    }
    const gone = [...this.known.keys()].filter(p => !wanted.has(p));
    if (gone.length) {
      await this.filesCommand(`rm -f -- ${gone.map(q).join(' ')}`);
      for (const p of gone) this.known.delete(p);
      if (gone.some(shown)) changed = true;
    }
    const assetsBefore = [...this.knownAssets.keys()].sort().join('\n');
    const written: string[] = [];
    for (const asset of Object.values(assets)) {
      if (this.knownAssets.get(asset.id) === assetSource(asset)) continue;
      // Contents that are not here are written with the next change.
      const bytes = await withDeadline(120_000, () => this.session.assets.read(asset));
      if (!bytes) continue;
      await host.writeFile(`${this.projectDir}/${asset.id}`, bytes);
      this.knownAssets.set(asset.id, assetSource(asset));
      written.push(asset.id);
    }
    const goneAssets = [...this.knownAssets.keys()].filter(p => !assets[p]);
    // A text file that took an asset's path was written above: it stays.
    const removed = goneAssets.filter(p => !wanted.has(p));
    if (removed.length) await this.filesCommand(`rm -f -- ${removed.map(q).join(' ')}`);
    for (const p of goneAssets) this.knownAssets.delete(p);
    if ([...this.knownAssets.keys()].sort().join('\n') !== assetsBefore) await this.excludeAssets();
    // On the first sync the index is made again after git init (boot).
    if (!first) await this.indexAssets(written, goneAssets);
    this.controlsText = wanted.get('src/kit/controls.ts') ?? '';
    if (
      !first &&
      (packageChanged || (!this.installFailed && wanted.get('package.json') !== this.installedFor))
    )
      await this.install(false).catch(() => undefined);
    if (!first && changed) this.reloads.value++;
  }

  /**
   * Read the project back (after a command, or the AI's write) and keep what changed in the work with `land`, as one
   * step: text files as they are, and the assets a command changed, made under assets/ or removed once they pass
   * the checks a file added by hand passes. What a command did to an asset that does not land is put back, so the
   * project's assets stay the work's; when the work refuses the changes, the text files go back to the work's too.
   */
  async keepChanges(land: Land): Promise<ReadBack> {
    if (!this.host || this.otherWork())
      return { changes: {}, skipped: [], refused: 'The work changed.' };
    return this.enqueueChange(() => this.keep(land));
  }

  /** Roll back a partial operation in the same queue entry, before the next command or build. */
  private enqueueChange<T>(job: () => Promise<T>, path?: string) {
    return this.enqueue(async () => {
      const pending = (this.unread.value ??= new Set());
      if (path) pending.add(path);
      try {
        return await job();
      } catch (error) {
        if (!this.disposed && !this.otherWork() && !this.host?.closed)
          await this.syncFiles(true).catch(() => {});
        throw error;
      }
    });
  }

  /** Already in the queue, before another command can change the same files. */
  private async keep(land?: Land): Promise<ReadBack> {
    if (!land) return { changes: {}, skipped: [] };
    const kept = await this.readAndKeep(land);
    this.unread.value = null;
    return kept;
  }

  private async readAndKeep(land: Land): Promise<ReadBack> {
    if (this.otherWork()) return { changes: {}, skipped: [], refused: 'The work changed.' };
    const work = this.work;
    const doc = this.session.doc.value;
    const { files, assets, skipped } = await this.readBack(doc);
    const base = textFiles(doc.files);
    const stored = assetsOf(doc.files);
    const changes: Record<string, FileChange> = {};
    // What a new asset may be a copy of: the work's assets before this command, and those it changed, as changed.
    const copied = [
      ...Object.values(stored),
      ...[...assets].flatMap(([path, asset]) =>
        asset && stored[path] ? [{ ...asset, source: stored[path].source }] : [],
      ),
    ];
    const intents: Intent[] = [...assets]
      .filter(([, asset]) => !asset)
      .map(([path]): Intent => ({ op: 'removeAsset', id: path }));
    if (Object.keys(files).length) intents.push({ op: 'setProjectFiles', files });
    for (const [path, text] of Object.entries(files))
      changes[path] = text === null ? 'deleted' : path in base ? 'changed' : 'new';
    for (const [path, asset] of assets) {
      changes[path] = !asset ? 'deleted' : stored[path] ? 'changed' : 'new';
      if (!asset) continue;
      if (stored[path])
        intents.push({
          op: 'replaceAsset',
          id: path,
          contents: {
            hash: asset.hash!,
            bytes: asset.bytes,
            width: asset.width,
            height: asset.height,
          },
        });
      else {
        const source = await this.sourceOf(asset, copied);
        intents.push({ op: 'addAsset', asset: { ...asset, ...(source ? { source } : {}) } });
      }
    }
    if (Object.keys(files).some(shown)) this.reloads.value++;
    if (!intents.length) return { changes, skipped };
    if (this.work !== work || this.otherWork())
      return { changes: {}, skipped, refused: 'The work changed.' };
    // Reading files and checking assets can take time. Do not overwrite a save made during that wait.
    const live = this.session.doc.value;
    const current = live.files === doc.files ? base : textFiles(live.files);
    const conflict = Object.keys(files).find(path => current[path] !== base[path]);
    const landed = conflict
      ? { ok: false, message: `${conflict} changed in the work while reading the project.` }
      : land(intents);
    if (!landed.ok) {
      const rulesChanged = Object.entries(files).some(
        ([path, text]) =>
          /(^|\/)\.gitignore$/.test(path) && text !== (this.known.get(path) ?? null),
      );
      await this.putBack([...assets.keys()]);
      await this.putBackText(Object.keys(files));
      // Restoring an ignore rule can reveal more files made by the refused command.
      if (rulesChanged) await this.readAndKeep(() => landed);
      return { changes, skipped, refused: landed.message };
    }
    // Keep the previous disk contents as the comparison point until the work accepts the changes.
    for (const [path, text] of Object.entries(files))
      if (text === null) this.known.delete(path);
      else this.known.set(path, text);
    // The next document sync will skip these files, so install an accepted manifest here.
    if (typeof files['package.json'] === 'string') await this.install(false).catch(() => undefined);
    // The project holds the work's assets as den-kit would have written them.
    const before = [...this.knownAssets.keys()].sort().join('\n');
    for (const [path, asset] of assets)
      if (asset) this.knownAssets.set(path, assetSource(asset));
      else this.knownAssets.delete(path);
    if ([...this.knownAssets.keys()].sort().join('\n') !== before) await this.excludeAssets();
    await this.indexAssets(
      [...assets].filter(([, a]) => a).map(([p]) => p),
      [...assets].filter(([, a]) => !a).map(([p]) => p),
    );
    return { changes, skipped };
  }

  /**
   * What differs between the project and `doc`: text files (null for deleted ones), checked assets (their new
   * contents, null for removed ones), and what was left out and why. Rejected edits are put back here.
   */
  private async readBack(doc: PatchDocument): Promise<{
    files: Record<string, string | null>;
    assets: Map<string, AssetMeta | null>;
    skipped: string[];
  }> {
    const host = this.host!;
    const base = textFiles(doc.files);
    // While the work has no sources, the pod holds the template: it all becomes the work's.
    const template = Object.keys(base).length ? undefined : templateFiles();
    const stored = assetsOf(doc.files);
    const files: Record<string, string | null> = {};
    const assets = new Map<string, AssetMeta | null>();
    const skipped: string[] = [];
    // Stored assets a command changed or removed: a removed one goes unless something uses it.
    const { changed, removed } = await this.storedChanges(doc);
    const restore: string[] = [];
    for (const path of removed) {
      const uses = usesOfAsset(doc, path);
      if (!uses.length) {
        assets.set(path, null);
        continue;
      }
      restore.push(path);
      skipped.push(
        `${path} (used by ${uses.join(', ')}, so den-kit put it back: change those first)`,
      );
    }
    const listed = await this.filesCommand(LIST_FILES);
    const made: string[] = [];
    const gone: string[] = [];
    // Git discovers new files. An ignore rule or a cut-off listing cannot hide a file we wrote.
    const paths = new Set(this.unread.value);
    for (const line of listed.split('\n')) paths.add(line.trim().replace(/^\.\//, ''));
    for (const path of this.known.keys()) paths.add(path);
    const unreadable: string[] = [];
    const rejected: string[] = [];
    for (const path of paths) {
      // The work's stored assets were read through den-kit's index above.
      if (!path || stored[path] || this.knownAssets.has(path)) continue;
      if (isGenerated(path)) {
        const own = this.generated(path);
        const text = await host.readFile(`${this.projectDir}/${path}`);
        if (text !== (own ?? null)) {
          if (own === undefined) await this.filesCommand(`rm -f -- ${q(path)}`);
          else await host.writeFile(`${this.projectDir}/${path}`, own);
          skipped.push(
            path === 'src/kit/controls.ts'
              ? `${path} (made by den-kit from the patch; your change was undone — change the patch's controls instead)`
              : `${path} (den-kit's own kit; your change was undone)`,
          );
        }
        continue;
      }
      // A file under assets/ whose name is not a text file's is a new asset.
      const known = this.known.get(path);
      const textPath = isTextPath(path);
      const fresh = path.startsWith(ASSETS) && !textPath && known === undefined && !(path in base);
      const bad = checkPath(path);
      if (bad) {
        if (fresh) gone.push(path);
        skipped.push(
          fresh
            ? `${path} (${unstop(bad)} — den-kit took it out of the project)`
            : `${path} (${bad})`,
        );
        continue;
      }
      if (fresh) {
        made.push(path);
        continue;
      }
      if (!textPath && known === undefined) {
        skipped.push(
          `${path} (outside assets/, den-kit keeps only text files, with names such as .ts, .js, .json or .md: rename it, or put a picture, sound or other asset under assets/)`,
        );
        continue;
      }
      const text = await host.readFile(`${this.projectDir}/${path}`);
      if (text === null) {
        if (this.unread.value?.has(path)) {
          skipped.push(`${path} (could not be read after writing)`);
          rejected.push(path);
        } else unreadable.push(path);
        continue;
      }
      // The work may already have an edit, addition or deletion waiting to be written.
      // Only a difference from the pod's last copy can belong to the command.
      if (text === known && template?.[path] !== text && !this.unread.value?.has(path)) continue;
      if (text === base[path]) {
        this.known.set(path, text);
        continue;
      }
      if ((template ?? base)[path] !== known) {
        skipped.push(`${path} (edited in the work while the command ran)`);
      } else if (!textPath) {
        skipped.push(`${path} (its name is not a text file's)`);
      } else if (binary(text)) {
        skipped.push(
          `${path} (not text, though its name is a text file's: pictures, fonts and sounds go under assets/, named by their kind, such as .png or .wav)`,
        );
      } else if (byteLength(text) > WORK_LIMITS.textBytes) {
        skipped.push(`${path} (over ${WORK_LIMITS.textBytes / 1024 / 1024} MB)`);
      } else {
        files[path] = text;
        continue;
      }
      if (known !== undefined || this.unread.value?.has(path)) rejected.push(path);
    }
    // A failed read can also mean permission denied. Ask which entries are missing,
    // by number so even a whole work's worth of long paths fits in the command output.
    if (unreadable.length) {
      const missing = await this.filesCommand(
        `node -e 'const fs = require("node:fs");
          process.argv.slice(1).forEach((path, i) => {
            try { fs.lstatSync(path) } catch (error) { if (error.code === "ENOENT") console.log(i) }
          })' -- ${unreadable.map(q).join(' ')}`,
      );
      const absent = new Set(missing.split('\n'));
      for (const [i, path] of unreadable.entries()) {
        if (!absent.has(String(i))) {
          skipped.push(`${path} (could not be read)`);
          rejected.push(path);
          continue;
        }
        const known = this.known.get(path);
        if (known === undefined) continue;
        if (base[path] === known) files[path] = null;
        else {
          this.known.delete(path);
          if (path in base) skipped.push(`${path} (edited in the work while the command ran)`);
        }
      }
    }
    await this.putBackText(rejected);
    // The changed and new assets' contents, checked as a file added by hand is and kept. Their sizes come first:
    // a file is read, one at a time, only while the work stays within its limits with it.
    const sizes = await this.sizes([...changed, ...made]);
    const next: Record<string, WorkFile> = { ...doc.files };
    for (const [path, text] of Object.entries(files))
      if (text === null) delete next[path];
      else next[path] = { text };
    for (const path of removed) if (assets.has(path)) delete next[path];
    /** The pod may be asked about copies: not after it named a file a copy that was not one. */
    let askPod = true;
    const keep = async (path: string, read?: Uint8Array | null): Promise<AssetMeta | string> => {
      const size = sizes.get(path);
      if (size === undefined) return `${path} could not be read.`;
      const large = fileTooLarge(path, size);
      if (large) return large;
      // Counted as new contents until they are read, and as the contents they hold once read.
      const was = next[path];
      const back = () => {
        if (was) next[path] = was;
        else delete next[path];
      };
      next[path] = {
        hash: read ? await sha256(read) : `unread:${path}`,
        bytes: size,
        type: 'application/octet-stream',
      };
      const over = overLimits(next);
      // Too much as new contents, an unread file may be a copy of contents the work holds, which count once: the
      // pod says which, and den-kit checks the hash of what it reads.
      const copy =
        over && read === undefined && askPod ? await this.copyOf(path, size, next) : null;
      if (copy) next[path] = { hash: copy, bytes: size, type: 'application/octet-stream' };
      const still = copy ? overLimits(next) : over;
      if (still) {
        back();
        return still;
      }
      const bytes = read === undefined ? await this.readBytes(path) : read;
      if (!bytes) {
        back();
        return `${path} could not be read.`;
      }
      if (copy && (await sha256(bytes)) !== copy) {
        askPod = false;
        back();
        return over!;
      }
      try {
        const asset = await this.session.assets.keep(path, bytes);
        next[path] = assetFile(asset);
        return asset;
      } catch (error) {
        back();
        return error instanceof Error ? error.message : String(error);
      }
    };
    // A changed one the sound plays stays as it is: the sound changes on the patch, by reading another file.
    const sounding = new Set(changed.length ? this.session.soundAssets() : []);
    const unchanged: string[] = [];
    for (const path of changed) {
      // As large as before: perhaps the same contents again (a file touched or written over), and nothing to keep.
      const read = sizes.get(path) === stored[path]!.bytes ? await this.readBytes(path) : undefined;
      if (read && (await sha256(read)) === stored[path]!.hash) {
        unchanged.push(path);
        continue;
      }
      if (sounding.has(path)) {
        const uses = usesOfAsset(doc, path);
        restore.push(path);
        skipped.push(
          `${path} (the sound plays it, so den-kit put it back: save the new contents under another name and point ${uses.length ? uses.join(' and ') : 'what plays it'} at that file)`,
        );
        continue;
      }
      const asset = await keep(path, read);
      if (typeof asset !== 'string') assets.set(path, asset);
      else {
        restore.push(path);
        skipped.push(`${path} (${unstop(asset)} — den-kit put the work's version back)`);
      }
    }
    for (const path of made) {
      const asset = await keep(path);
      if (typeof asset === 'string') {
        gone.push(path);
        skipped.push(`${path} (${unstop(asset)} — den-kit took it out of the project)`);
      } else assets.set(path, asset);
    }
    await this.putBack([...restore, ...gone]);
    await this.indexAssets(unchanged, []);
    return { files, assets, skipped };
  }

  /** A request started in one work may not act on the next one's disk. */
  private async commandHost() {
    const work = this.session.doc.value.id;
    const host = await this.ensure();
    if (work !== this.work || work !== this.session.doc.value.id || host !== this.host)
      throw new Error('The work changed.');
    return host;
  }

  async readFile(path: string): Promise<string | null> {
    const host = await this.commandHost();
    return this.enqueue(() => host.readFile(`${this.projectDir}/${path}`));
  }
  async writeFile(path: string, text: string, land?: Land): Promise<ReadBack> {
    const host = await this.commandHost();
    return this.enqueueChange(async () => {
      await host.writeFile(`${this.projectDir}/${path}`, text);
      return this.keep(land);
    }, path);
  }

  // ---- commands ---------------------------------------------------------------------------------
  /** Run a command in the project (the AI's and the person's), logged with its output. */
  async bash(
    command: string,
    options: { who: PodWho; timeoutMs?: number } = { who: 'you' },
  ): Promise<PodRunResult> {
    return (await this.runCommand(command, options)).result;
  }

  private async runCommand(
    command: string,
    options: { who: PodWho; timeoutMs?: number },
    land?: Land,
  ): Promise<ReadBack & { result: PodRunResult }> {
    const host = await this.commandHost();
    const timeoutMs = Math.min(
      MAX_COMMAND_TIMEOUT,
      Math.max(1000, options.timeoutMs ?? COMMAND_TIMEOUT),
    );
    const run = async () => {
      const entry = this.begin(options.who, command);
      let completed: PodRunResult;
      try {
        completed = await host.run(command, {
          cwd: this.projectDir,
          timeoutMs,
          onOutput: text => this.progress(entry, text),
        });
      } catch (error) {
        this.end(entry, {
          ...entry,
          output: entry.output + String(error),
          ms: Date.now() - entry.at,
        });
        throw error;
      }
      this.end(entry, completed);
      return { result: completed, ...(await this.keep(land)) };
    };
    // den-kit's own commands put back what they change.
    const result = await (options.who === 'den-kit' ? this.enqueue(run) : this.enqueueChange(run));
    // A command may have stopped the project builder, or fixed what kept it from starting: start it again.
    if (host === this.host && !this.otherWork() && !this.builder?.running) {
      this.crashes = 0;
      await this.ensureBuilder();
    }
    return result;
  }

  /** The person's command (Code ▸ Terminal): what it changed lands as one undo step of theirs. */
  async runForYou(
    command: string,
  ): Promise<{ result: PodRunResult; changed: string[]; skipped: string[] }> {
    const { result, changes, skipped, refused } = await this.runCommand(
      command,
      { who: 'you' },
      intents => {
        const r = this.session.commit(intents, {
          author: { kind: 'human' },
          label: `Terminal: ${command.slice(0, 60)}`,
        });
        return r.ok ? r : { ok: false, message: r.error.message };
      },
    );
    const changed = Object.keys(changes);
    if (!refused) return { result, changed, skipped };
    if (!changed.length) return { result, changed, skipped: [refused, ...skipped] };
    this.note(`The project's changes could not be kept: ${refused}`);
    return { result, changed: [], skipped: [`${changed.join(', ')} (${refused})`, ...skipped] };
  }

  /** den-kit's own steps (logged too, so the person can see what happened). */
  private async system(
    command: string,
    label: string,
    timeoutMs = 300_000,
    env?: Record<string, string>,
  ): Promise<PodRunResult> {
    const host = this.host!;
    const entry = this.begin('den-kit', label);
    const result = await host.run(command, {
      cwd: this.projectDir,
      env,
      timeoutMs,
      onOutput: text => this.progress(entry, text),
    });
    this.end(entry, result);
    return result;
  }
  /** Build a snapshot in the command queue. 'changed' means a newer edit or an unread
   * command is on disk. Only diagnostics add a temporary part to the snapshot. */
  async buildParts(
    doc: PatchDocument,
    check?: { name: string; text: string },
  ): Promise<Record<string, Uint8Array> | 'changed' | null> {
    try {
      await this.ensure();
    } catch {
      return null;
    }
    const host = this.host!;
    return this.enqueue(async () => {
      if (!this.holds(doc) || doc.id !== this.work || this.otherWork()) return 'changed';
      if (!check) return this.requestBuild(host);
      // Keep the scratch file inside one job so a save, export or command cannot see it.
      if (!/^_den-kit-check-[0-9a-f-]+$/.test(check.name)) throw Error('Invalid check name.');
      const path = `${this.projectDir}/src/parts/${check.name}.ts`;
      if ((await host.readFile(path)) !== null) throw Error('The check file already exists.');
      let files, cleanup;
      try {
        await host.writeFile(path, check.text);
        files = await this.requestBuild(host);
      } finally {
        cleanup = await host.run(`rm -f -- ${q(path)}`, {
          cwd: this.projectDir,
          timeoutMs: 10000,
        });
      }
      if (cleanup.exitCode !== 0) throw Error('Could not remove the diagnostic part.');
      return files;
    });
  }

  private async requestBuild(host: PodHost) {
    await this.ensureBuilder();
    const worker = this.builder;
    if (!worker?.running) throw new Error('The project builder could not start.');
    const control = host.home + '/.den-kit/build';
    const id = crypto.randomUUID();
    await host.writeFile(control + '/request', id);
    const deadline = Date.now() + 120_000;
    for (;;) {
      if (!worker.running || Date.now() > deadline)
        throw new Error('The project build did not finish.');
      const done = await host.readFile(control + '/done');
      if (done) {
        const result = JSON.parse(done);
        if (result.id === id) {
          if (result.error) {
            this.note(result.error);
            return null;
          }
          break;
        }
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const output = await host.readFile(control + '/files');
    if (!output) return null;
    const files: Record<string, Uint8Array> = Object.create(null);
    for (const [name, encoded] of Object.entries(JSON.parse(output) as Record<string, string>))
      files[name] = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    return files;
  }

  /** The pod's git leaves out the work's stored assets that den-kit wrote (text files under assets/ stay in). */
  private async excludeAssets() {
    // Not before git init: a .git folder made here would keep it from running.
    if (!this.repository) return;
    const lines = [...this.knownAssets.keys()].sort().map(p => `/${p.replace(/[\\*?[]/g, '\\$&')}`);
    await this.host!.writeFile(
      `${this.projectDir}/.git/info/exclude`,
      `# The work's stored assets: den-kit writes them from the work.\n${lines.map(l => `${l}\n`).join('')}`,
    );
  }

  /** Note in den-kit's own index the stored assets it wrote, and drop the ones it took out (`fresh`: make the index again). */
  private async indexAssets(written: readonly string[], removed: readonly string[], fresh = false) {
    if (!this.repository) return;
    const git = `GIT_INDEX_FILE=${q(`${this.projectDir}/${ASSET_INDEX}`)} ${GIT}`;
    const steps: string[] = [];
    if (fresh) steps.push(`rm -f ${q(ASSET_INDEX)}`);
    if (written.length)
      steps.push(`${git} update-index --add --info-only -- ${written.map(q).join(' ')}`);
    if (removed.length)
      steps.push(`${git} update-index --force-remove -- ${removed.map(q).join(' ')}`);
    if (steps.length)
      await this.host!.run(steps.join(' && '), { cwd: this.projectDir, timeoutMs: 120_000 });
  }

  /**
   * The stored assets a command changed or removed since den-kit wrote them (den-kit's index), of those the work
   * still has as den-kit wrote them (one the work has changed since is written with the next sync). Those the
   * index does not hold are put back, to be sure.
   */
  private async storedChanges(
    doc: PatchDocument,
  ): Promise<{ changed: string[]; removed: string[] }> {
    if (!this.knownAssets.size) return { changed: [], removed: [] };
    let indexed = new Set<string>(),
      modified = new Set<string>(),
      deleted = new Set<string>();
    if (this.repository) {
      const git = `GIT_INDEX_FILE=${q(`${this.projectDir}/${ASSET_INDEX}`)} ${GIT}`;
      const r = await this.host!.run(
        `${git} ls-files && echo ${ASSET_MARK} && ${git} ls-files -m && echo ${ASSET_MARK} && ${git} ls-files -d`,
        { cwd: this.projectDir, timeoutMs: 60_000 },
      );
      // The output comes trimmed: the lists are told apart by the marks between them.
      const lists: string[][] = [[]];
      for (const line of r.output.split('\n').map(l => l.trim()))
        if (line === ASSET_MARK) lists.push([]);
        else if (line) lists.at(-1)!.push(line);
      if (r.exitCode === 0 && lists.length === 3)
        [indexed, modified, deleted] = lists.map(list => new Set(list)) as [
          Set<string>,
          Set<string>,
          Set<string>,
        ];
    }
    const assets = assetsOf(doc.files);
    const changed: string[] = [],
      removed: string[] = [],
      unheld: string[] = [];
    for (const [path, source] of this.knownAssets) {
      const asset = assets[path];
      if (!asset || assetSource(asset) !== source) continue;
      if (!indexed.has(path)) unheld.push(path);
      else if (deleted.has(path)) removed.push(path);
      else if (modified.has(path)) changed.push(path);
    }
    await this.putBack(unheld);
    return { changed, removed };
  }

  /**
   * Put the work's version of these assets back in the project, and take out what a command made at a path where
   * the work has nothing (what a command did to them is not kept). One the work changed since den-kit wrote it
   * is left to the next sync.
   */
  private async putBack(paths: readonly string[]) {
    if (!paths.length) return;
    const host = this.host!;
    const assets = assetsOf(this.session.doc.value.files);
    const written: string[] = [],
      gone: string[] = [];
    for (const path of paths) {
      const asset = assets[path],
        known = this.knownAssets.get(path);
      if (!asset) {
        if (known === undefined && !(path in this.session.doc.value.files)) gone.push(path);
        continue;
      }
      if (known === undefined || assetSource(asset) !== known) continue;
      const bytes = await this.session.assets.read(asset);
      if (!bytes) {
        // Not here: written with the next change, and the project does not hold the work until then.
        this.knownAssets.delete(path);
        continue;
      }
      await host.writeFile(`${this.projectDir}/${path}`, bytes);
      written.push(path);
    }
    if (gone.length) await this.filesCommand(`rm -f -- ${gone.map(q).join(' ')}`);
    await this.indexAssets(written, []);
  }

  /** Restore rejected text files so a later read-back cannot keep them. */
  private async putBackText(back: readonly string[]) {
    if (this.otherWork() || !back.length) return;
    const host = this.host!;
    const wanted = this.wanted();
    const gone = back.filter(path => !wanted.has(path));
    for (const path of back) {
      const own = wanted.get(path);
      if (own === undefined) this.known.delete(path);
      else {
        await host.writeFile(`${this.projectDir}/${path}`, own);
        this.known.set(path, own);
      }
    }
    if (gone.length) await this.filesCommand(`rm -f -- ${gone.map(q).join(' ')}`);
    if (back.some(shown)) this.reloads.value++;
  }

  /**
   * Where an asset a command made comes from: a copy of one of `assets` (or one moved) comes from where that one
   * came from (none, if it records none); anything else, from a command in the project.
   */
  private async sourceOf(
    asset: AssetMeta,
    assets: readonly AssetMeta[],
  ): Promise<FileSource | undefined> {
    for (const other of assets) {
      // A file den-kit ships has no hash in the work: its contents tell.
      const same = other.hash
        ? other.hash === asset.hash
        : other.bytes === asset.bytes &&
          (await sha256((await this.session.assets.read(other)) ?? new Uint8Array())) ===
            asset.hash;
      if (same) return other.source;
    }
    return MADE_IN_PROJECT;
  }

  /**
   * Run a command whose output goes to a file in den-kit's own folder of the pod's home (outside the project), and
   * read that file back: command output comes trimmed, and only its end when it is long.
   */
  private async through(command: (out: string) => string): Promise<string | null> {
    const host = this.host!;
    const out = `${host.home}/.den-kit/read-back.txt`;
    const r = await host.run(`mkdir -p "${host.home}/.den-kit" && ${command(`"${out}"`)}`, {
      cwd: this.projectDir,
      timeoutMs: 120_000,
    });
    const text = r.exitCode === 0 ? await host.readFile(out) : null;
    await host.run(`rm -f "${out}"`, { cwd: this.projectDir, timeoutMs: 10_000 });
    return text;
  }

  /** The sizes in bytes of files of the project (one that is not there is left out). */
  private async sizes(paths: readonly string[]): Promise<Map<string, number>> {
    const sizes = new Map<string, number>();
    if (!paths.length) return sizes;
    const text = await this.through(
      out =>
        `for f in ${paths.map(q).join(' ')}; do [ -f "$f" ] && printf '%s\\t%s\\n' "$f" "$(wc -c < "$f" | tr -d ' ')"; done > ${out}; true`,
    );
    for (const line of text?.split('\n') ?? []) {
      const [path, size] = line.split('\t');
      if (path && size && /^\d+$/.test(size)) sizes.set(path, Number(size));
    }
    return sizes;
  }

  /**
   * The contents of `files`, other than at `path`, that the file at `path` is a copy of, as the pod tells: their hash,
   * or null. Only contents as large as the file can be, so the pod is asked only when there are some.
   */
  private async copyOf(
    path: string,
    size: number,
    files: Readonly<Record<string, WorkFile>>,
  ): Promise<string | null> {
    const held = new Set<string>();
    for (const [other, f] of Object.entries(files))
      if (other !== path && isContent(f) && f.hash && !f.url && f.bytes === size) held.add(f.hash);
    if (!held.size) return null;
    const hex = (
      await this.through(
        out =>
          `node -e 'const h=require("crypto").createHash("sha256");require("fs").createReadStream(process.argv[1]).on("data",d=>h.update(d)).on("end",()=>process.stdout.write(h.digest("hex")))' ${q(path)} > ${out}`,
      )
    )?.trim();
    return hex && held.has(`sha256-${hex}`) ? `sha256-${hex}` : null;
  }

  /** A file of the project as bytes (the pod reads files back as text: it comes as base64), or null. */
  private async readBytes(path: string): Promise<Uint8Array | null> {
    const text = await this.through(
      out => `set -o pipefail; [ -f ${q(path)} ] && base64 < ${q(path)} | tr -d '\\n' > ${out}`,
    );
    return text === null ? null : Uint8Array.from(atob(text.trim()), c => c.charCodeAt(0));
  }

  /** The project holds `doc`'s files: what den-kit last wrote or read back is theirs, and no command's changes wait to be read. */
  private holds(doc: PatchDocument): boolean {
    const wanted = this.wanted(doc);
    const assets = Object.values(assetsOf(doc.files));
    return (
      !this.pendingChanges &&
      wanted.size === this.known.size &&
      [...wanted].every(([path, text]) => this.known.get(path) === text) &&
      assets.length === this.knownAssets.size &&
      assets.every(a => this.knownAssets.get(a.id) === assetSource(a))
    );
  }

  /** A line in the log from den-kit itself (no command). */
  note(text: string) {
    const entry = this.begin('den-kit', text);
    this.end(entry, { exitCode: null, output: '', timedOut: false, ms: 0 });
  }

  private begin(who: PodWho, command: string): PodLogEntry {
    const entry: PodLogEntry = {
      id: ++this.entries,
      who,
      command,
      output: '',
      exitCode: null,
      running: true,
      timedOut: false,
      ms: 0,
      at: Date.now(),
    };
    this.log.value = [...this.log.value, entry].slice(-LOG_LIMIT);
    return entry;
  }
  private progress(entry: PodLogEntry, text: string) {
    entry.output = keepEnd(entry.output + text, 40_000);
    this.log.value = this.log.value.map(e => (e.id === entry.id ? { ...entry } : e));
  }
  private end(entry: PodLogEntry, result: PodRunResult) {
    Object.assign(entry, {
      output: keepEnd(result.output, 40_000),
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      running: false,
      ms: result.ms,
    });
    this.log.value = this.log.value.map(e => (e.id === entry.id ? { ...entry } : e));
  }

  /** npm install when package.json is not what node_modules was installed for. */
  private async install(first: boolean) {
    const pkg = this.known.get('package.json') ?? '';
    // An interrupted install can leave node_modules partly updated. Invalidate
    // its marker before npm runs so Undo can reinstall the last working set.
    if (!first && !this.installFailed && pkg === this.installedFor) return;
    const started = performance.now();
    const ready = this.toolsStatus.is === 'ready';
    const paused = !first && !!this.builder?.running;
    this.set({ is: 'installing', message: 'Installing project dependencies…' });
    let r: PodRunResult;
    try {
      r = await this.alone(() =>
        this.npm(
          `if cmp -s package.json node_modules/.den-kit-package.json 2>/dev/null; then echo 'packages are up to date'; else rm -f node_modules/.den-kit-package.json && ${NPM_INSTALL} && cp package.json node_modules/.den-kit-package.json; fi`,
          'npm install',
          600_000,
        ),
      );
    } catch (error) {
      this.set({
        is: 'failed',
        message: `Project dependencies were not installed. ${error instanceof Error ? error.message : String(error)}`,
        fix: 'Close and reopen den-kit, then try again.',
      });
      this.installFailed = true;
      throw error;
    }
    this.timings.value = {
      ...this.timings.value,
      installMs: Math.round(performance.now() - started),
    };
    if (r.exitCode !== 0) {
      this.set({
        is: 'failed',
        message: `Project dependency installation failed${r.timedOut ? ' (it took too long)' : ''}.`,
        fix: 'Check your internet connection, or ask the AI to check the project dependencies. The terminal has the error details.',
      });
      this.installFailed = true;
      throw new Error(`npm install failed:\n${r.output.slice(-2000)}`);
    }
    this.installFailed = false;
    this.installedFor = pkg;
    // The builder may have finished restarting before npm returned its result.
    if (!paused && ready) this.set(READY);
    if (paused) this.builderReady();
  }

  /**
   * Run an install with nothing else running: everything in the pod stops while it
   * reaches the network (the project builder runs the work's own code, such as
   * vite.config.ts, and commands may have left processes in the background), and
   * the project builder starts again after.
   */
  private async alone<T>(install: () => Promise<T>): Promise<T> {
    const builder = this.builder?.running ? this.builder : null;
    if (builder) {
      this.paused = builder;
      await builder.stop();
    }
    try {
      // When that cannot be made sure, nothing is installed and the network stays closed.
      await this.host!.stopAll();
      return await install();
    } finally {
      if (builder) {
        this.paused = null;
        await this.ensureBuilder();
      }
    }
  }

  /**
   * An install: the only time the pod reaches the internet. Only npm runs then,
   * from the npm registry, with packages' install scripts off and no program for
   * git, whatever the project's npm settings say; the network closes again
   * whatever happens.
   */
  private async npm(command: string, label: string, timeoutMs: number): Promise<PodRunResult> {
    const host = this.host!;
    try {
      await host.network(true);
      return await this.system(command, label, timeoutMs, { npm_config_git: 'false' });
    } finally {
      await host.network(false);
    }
  }

  /** A diagnostic install checks a package in its own temporary directory. It must
   * never replace or prune the dependencies used by the current work. */
  async installPackages(spec: string, checkPackage?: string): Promise<PodRunResult> {
    await this.commandHost();
    const install = `${NPM_INSTALL} --no-save ${/^[a-zA-Z0-9@._/-]+$/.test(spec) ? spec : q(spec)}`;
    const command = checkPackage
      ? [
          'prefix=$(mktemp -d "$HOME/.den-kit/check-install.XXXXXX") || exit 1',
          `trap 'rm -rf -- "$prefix"' EXIT`,
          `${install} --prefix "$prefix" && test -d "$prefix/node_modules"/${q(checkPackage)}`,
        ].join('\n')
      : install;
    return this.enqueue(() => this.alone(() => this.npm(command, `npm install ${spec}`, 300_000)));
  }

  /** Start the project builder unless it is starting already. */
  private ensureBuilder(): Promise<void> {
    if (this.builder?.running) return Promise.resolve();
    const host = this.host;
    this.builderStart ??= this.startBuilder()
      .catch(error => {
        if (this.disposed || host !== this.host || this.otherWork()) return;
        // Keep the terminal usable to repair the project, even if the builder could not be written.
        this.note(error instanceof Error ? error.message : String(error));
        this.failed(
          new PodUnavailable(
            'The project builder could not start.',
            'Check the terminal output, then retry.',
          ),
        );
      })
      .finally(() => {
        this.builderStart = null;
      });
    return this.builderStart;
  }

  private async startBuilder() {
    if (this.builder?.running) return;
    const host = this.host!;
    const started = performance.now();
    const control = host.home + '/.den-kit/build';
    await host.writeFile(control + '/request', '');
    await host.writeFile(this.projectDir + '/node_modules/.den-kit-builder.mjs', buildProcess);
    const entry = this.begin('den-kit', 'Start project builder');
    this.set({ is: 'starting', message: 'Starting the project builder…' });
    this.builderOutput.value = '';
    const worker = host.start(
      'build',
      `exec node node_modules/.den-kit-builder.mjs ${q(control)}`,
      {
        cwd: this.projectDir,
        onOutput: text => {
          this.builderOutput.value = keepEnd(this.builderOutput.value + text, 20_000);
        },
      },
    );
    this.builder = worker;
    const epoch = ++this.buildEpoch;
    const ended = () => {
      this.end(entry, {
        exitCode: null,
        output: worker.output(),
        timedOut: false,
        ms: performance.now() - started,
      });
      if (
        this.builder !== worker ||
        this.disposed ||
        this.paused === worker ||
        this.otherWork() ||
        this.buildEpoch !== epoch
      )
        return;
      if (host.closed) {
        this.failed(new PodUnavailable('Code tools timed out.'));
        return;
      }
      this.crashes = performance.now() - started < 15000 ? this.crashes + 1 : 0;
      if (this.crashes >= 3) {
        this.set({
          is: 'failed',
          message: 'The project builder keeps stopping.',
          fix: 'Check the project and its terminal output, then retry.',
        });
        return;
      }
      this.set({ is: 'starting', message: 'Restarting the project builder…' });
      void Promise.resolve(this.builderStart).then(() => {
        if (this.builder === worker && !this.disposed && !this.otherWork())
          return this.ensureBuilder();
      });
    };
    void worker.done.then(ended, ended);
    const deadline = Date.now() + 180_000;
    while (worker.running && this.builder === worker && !this.otherWork()) {
      if (
        this.builderOutput.value.split('\n').some(line => line.trim() === 'Project builder ready.')
      )
        break;
      if (Date.now() >= deadline) {
        this.set({
          is: 'failed',
          message: 'The project builder did not start.',
          fix: 'Close and reopen den-kit, then try again.',
        });
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!worker.running || this.builder !== worker || this.otherWork() || this.disposed) return;
    this.timings.value = {
      ...this.timings.value,
      builderMs: Math.round(performance.now() - started),
    };
    this.builderReady();
  }

  /** Commit the project in the pod (one commit per AI request; nothing to commit is fine). */
  async commit(message: string) {
    const host = this.host;
    if (!host) return;
    await this.enqueue(() =>
      host.run(
        `${GIT} add -A && (${GIT} diff --cached --quiet || ${GIT} commit -qm ${q(message.replace(/\s+/g, ' ').slice(0, 200) || 'den-kit')})`,
        { cwd: this.projectDir, timeoutMs: 60_000 },
      ),
    );
  }

  /** What the AI's tools use (src/ai/llm-workspace.ts): the same pod, its commands logged as the AI's. */
  access(): PodAccess {
    return {
      unavailable: () =>
        this.available
          ? null
          : {
              reason: statusMessage(this.status.value) || 'No pod.',
              fix: statusFix(this.status.value),
            },
      ensure: async () => {
        await this.ensure();
      },
      bash: (command, timeoutMs, land) => this.runCommand(command, { who: 'ai', timeoutMs }, land),
      readFile: path => this.readFile(path),
      writeFile: (path, text, land) => this.writeFile(path, text, land),
      projectDir: () => this.projectDir,
      parts: () => this.parts.value,
      status: () => ({
        state: this.status.value.is,
        message: statusMessage(this.status.value),
      }),
    };
  }

  /** The controls file den-kit generates (what parts can read and move). */
  get controls(): string {
    return this.controlsText || (this.wanted().get('src/kit/controls.ts') ?? '');
  }

  /** What den-kit writes at a path of its own (undefined: nothing, there). */
  generated(path: string): string | undefined {
    return path === 'src/kit/controls.ts' ? this.controls : this.kit[path];
  }

  /** A code part's news (PluginCode.vue): its state, settings, errors and console lines. */
  report(element: string, patch: Partial<PartReport> & { log?: string }) {
    const prev = this.parts.value[element] ?? {
      part: patch.part ?? '',
      state: 'loading' as const,
      logs: [],
    };
    const logs = patch.log ? [...prev.logs, patch.log].slice(-30) : prev.logs;
    const { log: _log, ...rest } = patch;
    this.parts.value = { ...this.parts.value, [element]: { ...prev, ...rest, logs } };
  }
  forget(element: string) {
    if (!(element in this.parts.value)) return;
    const { [element]: _gone, ...rest } = this.parts.value;
    this.parts.value = rest;
  }

  dispose() {
    this.disposed = true;
    this.stopWatch?.();
    this.stopWork();
    this.host?.dispose?.();
  }
}
