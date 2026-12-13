// What a host provides to den-kit (docs/architecture.md, "Interfaces"): types only; the
// AI interface's size limits (ai.ts), key names (keys.ts) and share links (share.ts)
// are imported from their own files. den-kit's modules use a Host and never ask
// which host they run in (docs/principles.md, principle 4). A feature some hosts lack
// is a null here (for the workspace, a null `kind`), never a check for a host. Each
// host implements these outside src/.
import type { AI } from './ai.ts';
import type { KeyNames } from './keys.ts';
import type { PodFactory } from './workspace.ts';

export type * from './ai.ts';
export type * from './keys.ts';
export type * from './workspace.ts';

export interface NoAI {
  kind: 'none';
  message: string;
  link: { label: string; url: string };
}

export interface AppBuild {
  version: string;
  /** Full Git commit of this build, or null for a build without Git metadata. */
  commit: string | null;
}

export interface Host {
  /** Available even when the host has no updater. */
  build?: AppBuild;
  /** Optional diagnostics sink for this host. */
  telemetry?(record: Record<string, unknown>): void;
  /** What den-kit keeps on this computer (docs/architecture.md, Interfaces: Storage). */
  storage: Storage;
  /** AI access, or the message and link at its entrance. */
  ai: AI | NoAI;
  /** The person's account apart from AI sign-in, or null when the host has no accounts. */
  account: Account | null;
  /** The pod the work's files run in; its `kind` is null when the host provides none. */
  workspace: PodFactory;
  /** Where code parts are served from, or null when this host cannot isolate them. */
  sandbox: Sandbox | null;
  /** Files from URLs for asset import, or null when the host cannot fetch them. */
  fetch: Fetch | null;
  /** den-kit's sound inside the host's own audio, or null when den-kit plays through the computer's devices. */
  audio: HostAudio | null;
  /** Asking for and keeping the person's consent to analytics, or null when nothing is sent. */
  consent: Consent | null;
  /** Updates, quitting and restarting, or null when the host does not manage them. */
  lifecycle: Lifecycle | null;
  /** The names of the keys on the person's keyboard, for the shortcuts den-kit shows (keys.ts). */
  keys: KeyNames;
}

/** Text records by key (keys are den-kit's own), and the contents of work files by hash. */
export interface Storage {
  read(key: string): Promise<string | null>;
  write(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
  /** The keys that start with `prefix`. */
  keys(prefix: string): Promise<string[]>;
  /** Contents of a work's files, by their SHA-256 (sha256-…); null when not kept here. */
  readContent(hash: string): Promise<Uint8Array | null>;
  writeContent(hash: string, bytes: Uint8Array): Promise<void>;
  /** The hashes of every content kept here. */
  listContents(): Promise<string[]>;
  /** Stop keeping a content (nothing happens when it is not kept). */
  removeContent(hash: string): Promise<void>;
}

export interface AccountSession {
  state(): Promise<{ signedIn: boolean; email?: string; features: string[] }>;
  /** Where to return if signing in takes the person away from the editor. */
  signIn(returnTo?: 'settings' | 'share'): Promise<void>;
  /** Also cancels a sign-in still waiting for the browser. */
  signOut(): Promise<void>;
  /** A /v1/ request with the host's session. A signed-out request returns the service's 401. */
  fetch(path: string, init?: RequestInit): Promise<Response>;
}

export interface Account extends AccountSession {
  /** The public link to a shared work and how to open it in a browser. */
  shareUrl(id: string): string;
  openShare(id: string): Promise<void>;
}

/** What a work's code parts may use, as the person allowed it for that work (kept in the host's storage, never in the work). */
export interface Allowed {
  /** Origins they may connect to (https://api.example.com). */
  origins: string[];
  /** Devices they may use. */
  devices: Device[];
}
export type Device = 'microphone' | 'camera' | 'midi';

/**
 * An origin for each work, apart from den-kit's, that serves its code parts and the files they read, keeps their
 * frames from navigating away, and lets through only the origins and devices the person allowed for the work.
 */
export interface Sandbox {
  /**
   * Publish a work's last successful build, its assets and permissions together.
   * Files name contents in the host's storage. The promise settles once they are served.
   */
  open(
    work: string,
    settings: Allowed & {
      files: Record<string, { hash: string; type: string }>;
      build: Record<string, { hash: string; type: string }>;
    },
  ): Promise<void>;
  close(work: string): void;
  /** The work's own origin, where its frames load from. */
  origin(work: string): string;
  /** Where the host serves a work file, or null to pass bytes directly to the frame. */
  fileUrl(work: string, path: string): string | null;
  /** A work's code part tried to reach something it may not. */
  onRefused(
    listener: (refusal: { work: string; blocked: string; directive: string }) => void,
  ): () => void;
}

export interface Fetch {
  /** A file from a public address, up to `maxBytes`; refused for private addresses, redirects included. */
  get(url: string, maxBytes: number): Promise<{ bytes: Uint8Array; type: string; url: string }>;
}

/** A part of den-kit's page, in CSS pixels. */
export interface PageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}
/** A picture of the page: JPEG (screens are photos to compress, and a tool result carries at most 2 MB). */
export interface Picture {
  data: Uint8Array;
  mime: 'image/jpeg' | 'image/png';
  width: number;
  height: number;
  source: 'tab' | 'shell';
}
export type ShareRefusal = { state: 'unsupported' | 'refused' | 'error'; message: string };
export interface ScreenCapture {
  /** Where pictures come from: a shared browser tab, or the app's own window. */
  readonly source: 'tab' | 'shell';
  /** Whether pictures can be taken at all; a message says why not. */
  readonly unsupported: string | null;
  /** What den-kit says while the host asks the person to share; null when it does not ask. */
  readonly asking: string | null;
  /** What the share button says: off, it offers sharing; on, it says what the AI sees. */
  title(on: boolean): string;
  /** Start sharing after the person's click; the host may ask the person first. */
  start(): Promise<true | ShareRefusal>;
  stop(): void;
  /**
   * A picture of a part of the page, at most `maxSide` pixels on its long side.
   * `wanted` turns false when sharing stopped: the host stops preparing it and throws.
   */
  picture(rect: PageRect, maxSide: number, wanted: () => boolean): Promise<Picture>;
  /** Sharing ended from outside den-kit (the browser's own Stop sharing). */
  onEnded(listener: () => void): () => void;
}

/**
 * What a host provides when it runs den-kit's sound inside its own audio, such as a DAW that den-kit is a plugin
 * of. With it, den-kit starts its sound as it opens, without waiting for a click; an effect hears the host's audio
 * from the start; the output follows the listener's sound settings; and nothing that
 * needs the host's audio to run has a time limit, because the host may hold its audio still for any length of time.
 */
export interface HostAudio {
  /**
   * Makes the AudioContext den-kit's sound runs in, from the options den-kit asks for. den-kit calls it when its
   * sound starts and each time it replaces the context, and resumes and closes the contexts it gets. A context
   * that does not run yet stays in use: den-kit goes on with it once it runs, or after a click.
   */
  createContext(options: AudioContextOptions): AudioContext | Promise<AudioContext>;
  /**
   * Opens the audio an effect processes when the audio input is picked: a stream of its own for each call, whose
   * tracks den-kit stops when it lets go of them. den-kit keeps a stream from one patch to the next, and opens one
   * again in a context that replaces the one it was opened in.
   */
  openInput(): Promise<MediaStream>;
  /**
   * den-kit calls it once, when it has done its part for the sound of the work it opened with: the context runs,
   * and the patch is loaded with its assets and the audio input it hears. A work with nothing to play, or with a
   * patch that does not compile or load, has it called too: den-kit shows the person what is wrong, and a host
   * that waits for this call does not wait for a patch to be fixed.
   */
  ready(): void;
}

export interface Consent {
  /** null until the person has chosen. */
  state(): Promise<boolean | null>;
  set(allowed: boolean): Promise<void>;
}

/** In-app updates. `off` where the host does not update itself; `move` when the app runs where it cannot update. */
export type UpdateStatus =
  | { state: 'off' | 'move' | 'idle' | 'checking' | 'current' }
  | { state: 'downloading'; version: string; percent: number }
  | { state: 'preparing' | 'ready'; version: string }
  | { state: 'error'; message: string };

export interface Lifecycle {
  info(): Promise<{ version: string; update: UpdateStatus }>;
  checkForUpdates(): Promise<{ version: string; update: UpdateStatus }>;
  /** Runs the beforeQuit tasks, then quits and installs the downloaded update. */
  installUpdate(): Promise<void>;
  onUpdate(listener: () => void): () => void;
  /** The host asks den-kit to show its settings (an app menu item). */
  onShowSettings(listener: () => void): () => void;
  /** Work to finish before the host quits or restarts, such as saving. */
  beforeQuit(task: () => Promise<void>): () => void;
}
