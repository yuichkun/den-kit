// The Workspace interface: a pod, a Linux-like machine where the work's files
// run as a web project with bash, git, Node and npm. The host decides whether
// there is one and provides it; den-kit's workspace module drives it
// (src/workspace/index.ts). Types only.

/** How one command runs. The command is a bash script, run with `bash` in `cwd`. */
export interface PodRunOptions {
  /** Working directory (default: the project). */
  cwd?: string;
  env?: Record<string, string>;
  /** Stop waiting after this long (the command is stopped); null exit code then. */
  timeoutMs?: number;
  /** Each piece of output as it comes (cleaned text). */
  onOutput?: (text: string) => void;
}
export interface PodRunResult {
  /** The script's exit status; null when it was cut off or the pod could not say. */
  exitCode: number | null;
  /** What it printed (stdout and stderr together, cleaned, the end kept when long). */
  output: string;
  timedOut: boolean;
  ms: number;
}
/** A command left running (the project builder). */
export interface PodProcess {
  readonly name: string;
  /** Settles when it ends. */
  readonly done: Promise<void>;
  readonly running: boolean;
  /** The end of what it printed. */
  output(): string;
  /** Stop it (the process its script runs as, which stops what it started); settles when it has ended. */
  stop(): Promise<void>;
}
export interface PodHost {
  readonly kind: 'browserpod' | 'fake';
  /** The workspace stopped responding and its runtime was released. A retry needs a fresh one. */
  readonly closed?: boolean;
  /** The user's home inside the pod (absolute). */
  readonly home: string;
  run(script: string, options?: PodRunOptions): Promise<PodRunResult>;
  /** Start a long-running command; it keeps running after this returns. */
  start(name: string, script: string, options?: Omit<PodRunOptions, 'timeoutMs'>): PodProcess;
  /** Write a file, text or bytes (absolute path; directories are made). */
  writeFile(path: string, content: string | Uint8Array): Promise<void>;
  /** A text file's contents, or null when there is none. */
  readFile(path: string): Promise<string | null>;
  /** Let the pod reach the internet (open) or not. It starts closed; den-kit opens it only to install packages. */
  network(open: boolean): void | Promise<void>;
  /** Stop everything still running in the pod, what earlier commands left in the background included; rejects when it cannot make sure. */
  stopAll(): Promise<void>;
  /**
   * After `sync`, wait until the pod's disk keeps what was written even if the pod closes; rejects
   * when it cannot make sure (none: sync is enough).
   */
  settle?(): Promise<void>;

  dispose?(): void;
}

/** How a host that provides a pod makes one. */
export interface PodFactory {
  kind: 'browserpod' | 'fake';
  create(work: string, progress?: (text: string) => void): Promise<PodHost>;
  startEarly?: boolean;
  explain?(error: unknown): unknown;
  staleDisks?(): string[];
  removeDisk?(work: string): Promise<void>;
}
