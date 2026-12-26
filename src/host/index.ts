// What a host provides to den-kit (docs/architecture.md, "Interfaces"): types only; the
// AI interface's size limits (ai.ts), key names (keys.ts), share links (share.ts), the
// question about data and the form of a usage record (consent.ts, usage.ts), what
// stands in place of a part a host lacks (part.ts) and what den-kit can do with the parts
// it has (availability.ts) are imported from their own files. den-kit's modules use a Host
// and never ask which host they run in (docs/principles.md, principle 4). A part some hosts
// lack is an Absent here, never a check for a host. Each host implements these outside src/.
import type { AI } from './ai.ts';
import type { Consent } from './consent.ts';
import type { KeyNames } from './keys.ts';
import type { PodFactory } from './workspace.ts';

export type * from './ai.ts';
export type * from './consent.ts';
export type * from './keys.ts';
export type * from './usage.ts';
export type * from './workspace.ts';

/** Why something cannot be used here and what the person can do about it, in the words den-kit shows. */
export interface Says {
  reason: string;
  /** The check is still in progress. */
  checking?: true;
  /** What the person can do, as a sentence. */
  fix?: string;
  /** Where to go to do it. */
  link?: { label: string; url: string };
}

/**
 * In place of a part a host does not have: what the host says about lacking it, or null. What den-kit then
 * shows where the part would be used is in availability.ts.
 */
export interface Absent {
  readonly absent: Says | null;
}

export interface AppBuild {
  version: string;
  /** Full Git commit of this build, or null for a build without Git metadata. */
  commit: string | null;
}

/** What a host tells about the device. A value the host cannot tell is left out. */
export interface DeviceFacts {
  /** mac, windows, linux, ios, android, chromeos or other. */
  os: string;
  /** The system's version, as numbers with dots. */
  os_version?: string;
  /** The processor's kind, such as arm64 or x64. */
  arch?: string;
  /** The memory, in GB. */
  memory_gb?: number;
  /** In a browser: chromium, webkit, gecko or other, and its major version. */
  engine?: string;
  engine_version?: number;
}

/** A save that failed has already been explained to the person. */
export type SaveResult = 'saved' | 'canceled' | 'failed';

export interface Host {
  /** Available even when the host has no updater. */
  build?: AppBuild;
  /** The host's own name in one word, such as desktop or web, and the device it runs on, for the diagnostics a person sends with feedback. */
  about?: { host: string; device: DeviceFacts };
  /** Optional diagnostics sink for this host. */
  telemetry?(record: Record<string, unknown>): void;
  /** What den-kit keeps on this computer (docs/architecture.md, Interfaces: Storage). */
  storage: Storage;
  /** Give the person a file, keeping it available for retries until they finish choosing where to save it. */
  saveFile(name: string, file: Blob): Promise<SaveResult>;
  /** AI access. */
  ai: AI | Absent;
  /** The person's account apart from AI sign-in. */
  account: Account | Absent;
  /** The pod the work's files run in. */
  workspace: PodFactory | Absent;
  /** Where code parts are served from, apart from den-kit. */
  sandbox: Sandbox | Absent;
  /** Files from URLs for asset import. */
  fetch: Fetch | Absent;
  /** Files the person opens with den-kit from their system, such as with a double-click. */
  openedFiles: OpenedFiles | Absent;
  /** den-kit's sound inside the host's own audio; without it den-kit plays through the computer's devices. */
  audio: HostAudio | Absent;
  /** Keeping the person's answer about usage data and crash reports, and sending what it allows; without it nothing is sent. */
  consent: Consent | Absent;
  /** Updates, quitting and restarting. */
  lifecycle: Lifecycle | Absent;
  /** A video of den-kit's own page, for a recording. */
  video: PageVideo | Absent;
  /** A picture of den-kit's own page as it is now, for the feedback a person sends. */
  picture: PagePicture | Absent;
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
  signIn(returnTo?: 'settings' | 'share' | 'feedback'): Promise<void>;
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

/** What reading an opened file gave; `bytes` of one that is too large is its size. */
export type OpenedContents =
  | { readonly is: 'read'; readonly bytes: Uint8Array }
  | { readonly is: 'too-large'; readonly bytes: number }
  | { readonly is: 'unreadable' };

/** A file the person opens with den-kit from their system. */
export interface OpenedFile {
  /** Its name, without its folder. */
  readonly name: string;
  /** Its contents, up to `maxBytes`. They can be read once. */
  read(maxBytes: number): Promise<OpenedContents>;
}

export interface OpenedFiles {
  /**
   * Gives den-kit the files one at a time: a file opened before the promise of `open` settles is not kept for
   * later, only its name is given to `refused`. The first file opened before den-kit listens waits for it.
   */
  onOpen(listener: {
    open(file: OpenedFile): Promise<void>;
    refused(name: string): void;
  }): () => void;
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
/** Why sharing did not start: the person or the host refused it, or it failed. */
export type ShareRefusal = { is: 'refused' | 'error'; message: string };
export interface ScreenCapture {
  /** Where pictures come from: a shared browser tab, or the app's own window. */
  readonly source: 'tab' | 'shell';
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
 * A picture of den-kit's own page as the person sees it, taken at once and without asking the person. A host
 * that would have to ask for each picture, as a browser does, does not have it.
 */
export interface PagePicture {
  /** The whole page, at most `maxSide` pixels on its long side. */
  take(maxSide: number): Promise<Picture>;
}

/** Why a video did not start: the person said no when the host asked, the host refused it, or it failed. */
export type VideoRefusal = { is: 'declined' } | { is: 'refused' | 'error'; message: string };
/** A video of den-kit's own page as the person sees it, for a recording. */
export interface PageVideo {
  /**
   * Starts the video after the person's click; the host may ask the person first. Gives a track of den-kit's
   * own page and of nothing else, which ends when the person or the host stops it, or says why there is none.
   * `size` is the most its pictures may be, in pixels: den-kit asks for no more than the browser can draw.
   */
  start(size: { width: number; height: number }): Promise<MediaStreamTrack | VideoRefusal>;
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

/** In-app updates. `off` where the host does not update itself; `move` when the app runs where it cannot update. */
export type UpdateStatus =
  | { state: 'off' | 'move' | 'idle' | 'checking' | 'current' }
  | { state: 'downloading'; version: string; percent: number }
  | { state: 'preparing' | 'ready'; version: string }
  | { state: 'error'; message: string; retry?: false };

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
