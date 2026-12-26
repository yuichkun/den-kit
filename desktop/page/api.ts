// The preload bridge between the desktop app's main process and its page
// (desktop/preload.ts): what the page may ask the main process for.
import type { DataSettings } from '../../consent/settings.ts';
import type {
  Account,
  Allowed,
  AppBuild,
  DeviceFacts,
  OpenedContents,
  PageRect,
  SaveResult,
  UpdateStatus,
} from '../../src/host/index.ts';

export type { UpdateStatus };
export interface DesktopInfo {
  version: string;
  update: UpdateStatus;
}
export interface DesktopRuntime {
  build: AppBuild;
  token: string;
  /** What the release says about the data den-kit may send; null when it sends none. */
  data: DataSettings | null;
  /** The address of the list of everything this version sends (scripts/data-list.ts). */
  dataList: string;
  /** What the app tells about the computer, for usage records (consent/header.ts) and feedback. */
  device: DeviceFacts;
}
export interface DesktopAPI {
  runtime: DesktopRuntime;
  /** Null when the app has no account service. */
  account:
    | (Pick<Account, 'state' | 'signIn' | 'signOut' | 'openShare'> & {
        webOrigin: string;
        abort(id: string): Promise<void>;
        fetch(request: AccountRequest): Promise<AccountResponse>;
      })
    | null;
  capturePage(rect: PageRect): Promise<string>;
  info(): Promise<DesktopInfo>;
  checkForUpdates(): Promise<DesktopInfo>;
  /** Saves the work, then quits and installs the downloaded update. */
  installUpdate(): Promise<void>;
  /** The host's storage in the app's data folder (desktop/storage.ts). */
  storage(request: StorageRequest): Promise<unknown>;
  /** Read the file a piece at a time, only once the person picks a destination. */
  saveFile(
    name: string,
    size: number,
    read: (start: number, end: number) => Promise<Uint8Array>,
  ): Promise<SaveResult>;
  /** A file from a public URL (desktop/fetch.ts). */
  fetch(url: string, maxBytes: number): Promise<{ bytes: Uint8Array; type: string; url: string }>;
  /** The active frame's network and device permissions (desktop/window-rules.ts). */
  workPermissions(origin: string, allowed: Allowed | null): Promise<void>;
  /** The files the person opens with den-kit from their system (desktop/open-requests.ts). */
  openedFiles: {
    news(): Promise<OpenedNews>;
    read(id: string, maxBytes: number): Promise<OpenedContents>;
    done(id: string): Promise<void>;
  };
}
/** The file to open, told once, and the names of the files refused since the page last asked. */
export interface OpenedNews {
  file: { id: string; name: string } | null;
  refused: string[];
}
/** Only the body bytes and ordinary HTTP fields can cross the preload bridge. */
type Message = { headers: [string, string][]; body: Uint8Array<ArrayBuffer> | null };
export type AccountRequest = Message & { id: string; path: string; method: string };
export type AccountResponse = Message & { status: number; statusText: string };
export type StorageRequest =
  | { op: 'read' | 'remove'; key: string }
  | { op: 'write'; key: string; value: string }
  | { op: 'keys'; prefix: string }
  | { op: 'readContent' | 'removeContent'; hash: string }
  | { op: 'writeContent'; hash: string; bytes: Uint8Array }
  | { op: 'listContents' };

declare global {
  interface Window {
    denKitShell?: DesktopAPI;
  }
}
export const desktop = (): DesktopAPI | null =>
  typeof window === 'undefined' ? null : (window.denKitShell ?? null);
