// Main-thread side of compilation. A worker and its cache belong to one work:
// codeboxes can change the worker's globals. One compile in flight; newer requests replace
// the queued one (latest wins), so a burst of edits compiles at most twice and a
// stale artifact can never overwrite a newer patch. A hung worker (e.g. a
// codebox infinite loop at build time) is terminated and replaced. Problems are
// reported on the patch as drawn, not on the expanded ids the compiler sees.
import type { Generated } from '../codegen.ts';
import type { Issue } from '../../work/issues.ts';
import { mapIssue } from '../../work/parts.ts';
import type { Artifact, CompileRequest, CompileResponse } from './protocol.ts';

export interface WorkerLike {
  onmessage: ((event: { data: CompileResponse }) => void) | null;
  onerror: ((event: { message?: string; preventDefault?: () => void }) => void) | null;
  onmessageerror?: ((event: unknown) => void) | null;
  postMessage(message: CompileRequest): void;
  terminate(): void;
}

export class CompileFailure extends Error {
  readonly issues: Issue[];
  readonly kind: 'error' | 'timeout' | 'superseded' | 'crashed' | 'disposed';
  constructor(message: string, issues: Issue[], kind: CompileFailure['kind']) {
    super(message);
    this.name = 'CompileFailure';
    this.issues = issues;
    this.kind = kind;
  }
}

export interface CompileInputs {
  nodes: string[];
  codeboxes: CompileRequest['codeboxes'];
}
interface Job {
  generated: Generated;
  inputs: CompileInputs;
  resolve: (a: Artifact) => void;
  reject: (e: unknown) => void;
}

export interface CompileClientOptions {
  createWorker: () => WorkerLike;
  timeoutMs?: number;
  cacheSize?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

const LOAD_TIMEOUT_MS = 120_000;
const LOAD_FAILURE = 'The sound compiler could not load. Reopen den-kit to try again.';

type Active = {
  is: 'loading' | 'compiling';
  worker: WorkerLike;
  id: number;
  timer: unknown;
  job: Job;
  queued: Job | null;
};
type State = { is: 'idle'; worker: WorkerLike | null } | Active | { is: 'disposed' };

export class CompileClient {
  private state: State = { is: 'idle', worker: null };
  private serial = 0;
  private readonly cache = new Map<string, Artifact>();
  readonly stats = {
    started: 0,
    completed: 0,
    failed: 0,
    timeouts: 0,
    cacheHits: 0,
    workersCreated: 0,
  };
  private readonly options: Required<Omit<CompileClientOptions, 'createWorker'>> &
    Pick<CompileClientOptions, 'createWorker'>;

  constructor(options: CompileClientOptions) {
    this.options = {
      cacheSize: 8,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: h => clearTimeout(h as ReturnType<typeof setTimeout>),
      ...options,
      timeoutMs: options.timeoutMs ?? 20000,
    };
  }

  /** Keep a checked draft or playable build for this work. */
  prime(artifact: Artifact) {
    if (this.state.is !== 'disposed' && !this.cache.has(artifact.hash)) this.remember(artifact);
  }

  /** Cached artifact for a hash (A/B and takes never recompile). */
  cached(hash: string): Artifact | undefined {
    const hit = this.cache.get(hash);
    if (hit) {
      this.cache.delete(hash);
      this.cache.set(hash, hit);
    }
    return hit;
  }

  compile(generated: Generated, inputs: CompileInputs): Promise<Artifact> {
    const state = this.state;
    if (state.is === 'disposed')
      return Promise.reject(new CompileFailure('Compiler is disposed.', [], 'disposed'));
    const hit = this.cached(generated.hash);
    if (hit) {
      this.stats.cacheHits++;
      return Promise.resolve(hit);
    }
    if (state.is !== 'idle' && state.job.generated.hash === generated.hash) {
      // Same program already compiling: share the result.
      const inflight = state.job;
      return new Promise((resolve, reject) => {
        const { resolve: r0, reject: j0 } = inflight;
        inflight.resolve = a => {
          r0(a);
          resolve(a);
        };
        inflight.reject = e => {
          j0(e);
          reject(e);
        };
      });
    }
    return new Promise<Artifact>((resolve, reject) => {
      const job = { generated, inputs, resolve, reject };
      if (state.is === 'idle') this.start(job, state.worker);
      else {
        state.queued?.reject(new CompileFailure('Superseded by a newer edit.', [], 'superseded'));
        state.queued = job;
      }
    });
  }

  private createWorker(): WorkerLike {
    const worker = this.options.createWorker();
    this.stats.workersCreated++;
    worker.onmessage = event => this.receive(worker, event.data);
    worker.onerror = event => {
      event.preventDefault?.();
      this.crash(
        worker,
        this.state.is === 'loading' ? LOAD_FAILURE : event.message || 'The compile worker crashed.',
      );
    };
    worker.onmessageerror = () => this.crash(worker, 'The compile result could not be read.');
    return worker;
  }

  private start(job: Job, ready: WorkerLike | null) {
    let worker: WorkerLike;
    try {
      worker = ready ?? this.createWorker();
    } catch {
      this.stats.failed++;
      job.reject(new CompileFailure(LOAD_FAILURE, [], 'crashed'));
      return;
    }
    const id = ++this.serial;
    const is = ready ? 'compiling' : 'loading';
    const timer = this.arm(id, is);
    this.state = { is, worker, id, timer, job, queued: null };
    this.stats.started++;
    try {
      worker.postMessage({
        id,
        hash: job.generated.hash,
        source: job.generated.source,
        nodes: job.inputs.nodes,
        codeboxes: job.inputs.codeboxes,
      });
    } catch {
      this.crash(
        worker,
        'The patch could not be sent to the sound compiler. Reopen den-kit to try again.',
      );
    }
  }

  private arm(id: number, phase: Active['is']) {
    return this.options.setTimer(
      () => this.timeout(id, phase),
      phase === 'loading' ? LOAD_TIMEOUT_MS : this.options.timeoutMs,
    );
  }

  private receive(worker: WorkerLike, data: CompileResponse) {
    const state = this.state;
    if (!('job' in state) || worker !== state.worker || data.id !== state.id) return;
    if ('phase' in data) {
      // Only a new worker can start the clock. No message can extend a running compile.
      if (state.is !== 'loading') return;
      if (data.phase === 'load-error') {
        this.crash(worker, LOAD_FAILURE);
        return;
      }
      this.options.clearTimer(state.timer);
      this.state = { ...state, is: 'compiling', timer: this.arm(state.id, 'compiling') };
      return;
    }
    const { job } = state;
    if ('result' in data) {
      if (data.result?.hash !== job.generated.hash) {
        this.crash(worker, 'The sound compiler returned a different patch.');
        return;
      }
      this.stats.completed++;
      this.remember(data.result);
      job.resolve(data.result);
    } else {
      this.stats.failed++;
      job.reject(
        new CompileFailure(
          data.error.message,
          onDrawnPatch(data.error.issues ?? [], job.generated),
          'error',
        ),
      );
    }
    this.next(state, worker);
  }

  private next(state: Active, worker: WorkerLike | null) {
    this.options.clearTimer(state.timer);
    this.state = { is: 'idle', worker };
    if (state.queued) {
      const { generated, inputs, resolve, reject } = state.queued;
      this.compile(generated, inputs).then(resolve, reject);
    }
  }

  private timeout(id: number, phase: Active['is']) {
    const state = this.state;
    if (state.is !== phase || state.id !== id) return;
    this.stats.timeouts++;
    this.terminate(state.worker);
    const { job } = state;
    if (phase === 'loading') {
      job.reject(
        new CompileFailure(
          `Loading the sound compiler timed out after ${LOAD_TIMEOUT_MS / 1000} s. Reopen den-kit to try again.`,
          [],
          'timeout',
        ),
      );
      this.next(state, null);
      return;
    }
    const codebox = Object.keys(job.generated.codeboxes);
    job.reject(
      new CompileFailure(
        `Compilation timed out after ${Math.round(this.options.timeoutMs / 1000)} s.${codebox.length ? ' Check codebox code for endless loops at build time.' : ''}`,
        onDrawnPatch(
          codebox.map(node => ({
            severity: 'warning' as const,
            code: 'compile-timeout',
            node,
            message: 'Compilation timed out; this codebox may loop forever while building.',
          })),
          job.generated,
        ),
        'timeout',
      ),
    );
    this.next(state, null);
  }

  private crash(worker: WorkerLike, message: string) {
    const state = this.state;
    if (state.is === 'disposed' || worker !== state.worker) return;
    this.terminate(worker);
    if (state.is === 'idle') {
      this.state = { is: 'idle', worker: null };
      return;
    }
    this.stats.failed++;
    state.job.reject(new CompileFailure(message, [], 'crashed'));
    this.next(state, null);
  }

  private terminate(worker: WorkerLike) {
    try {
      worker.terminate();
    } catch {
      /* already gone */
    }
  }

  private remember(artifact: Artifact) {
    this.cache.set(artifact.hash, artifact);
    while (this.cache.size > this.options.cacheSize)
      this.cache.delete(this.cache.keys().next().value!);
  }

  dispose() {
    const state = this.state;
    if (state.is === 'disposed') return;
    this.state = { is: 'disposed' };
    this.cache.clear();
    if ('job' in state) {
      this.options.clearTimer(state.timer);
      state.job.reject(new CompileFailure('Compiler is disposed.', [], 'disposed'));
      state.queued?.reject(new CompileFailure('Compiler is disposed.', [], 'disposed'));
    }
    if (state.worker) this.terminate(state.worker);
  }
}

/** Inputs the worker needs besides the generated source, derived from the document. */
/** What the compile worker needs besides the source: node ids for error messages and the codeboxes to type-check (on the generated program's ids). */
export function compileInputs(
  _doc: import('../../work/schema.ts').PatchDocument,
  generated: Generated,
): CompileInputs {
  return {
    nodes: generated.nodes,
    codeboxes: Object.entries(generated.codeboxes).map(([node, line]) => ({
      node,
      line,
      code: generated.boxes[node]?.code ?? '',
      inputs: generated.boxes[node]?.inputs ?? [],
      outputs: generated.boxes[node]?.outputs ?? [],
    })),
  };
}

/**
 * Problems the compiler found on the expanded patch (copies and the insides of parts
 * have their own ids there), on the patch as drawn: `node` is what the main patch
 * shows and `path` goes inside. A problem in code that several codeboxes share is
 * given to each of them, and copies of one module (×N) get it once.
 */
export function onDrawnPatch(
  issues: readonly Issue[],
  generated: Pick<Generated, 'origin' | 'boxes'>,
): Issue[] {
  const flat = { expanded: Object.keys(generated.origin).length > 0, origin: generated.origin };
  const seen = new Set<string>();
  const out: Issue[] = [];
  for (const issue of issues) {
    const copies = (issue.node && generated.boxes[issue.node]?.copies) || [issue.node];
    for (const node of copies) {
      const mapped = mapIssue(node === undefined ? issue : { ...issue, node }, flat);
      const key = JSON.stringify(mapped);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(mapped);
    }
  }
  return out;
}
