// The preload bridge between the desktop app's main process and its page
// (desktop/preload.ts): what the page may ask the main process for.
import type { AppBuild, PageRect, UpdateStatus } from '../../src/host/index.ts';

export type { UpdateStatus };
export interface DesktopInfo {
  version: string;
  podConfigured: boolean;
  update: UpdateStatus;
}
export interface DesktopRuntime {
  build: AppBuild;
  token: string;
  apiKey: string | null;
}
export interface DesktopAPI {
  runtime: DesktopRuntime;
  capturePage(rect: PageRect): Promise<string>;
  info(): Promise<DesktopInfo>;
  checkForUpdates(): Promise<DesktopInfo>;
  /** Saves the work, then quits and installs the downloaded update. */
  installUpdate(): Promise<void>;
  /** The host's storage in the app's data folder (desktop/storage.ts). */
  storage(request: StorageRequest): Promise<unknown>;
  /** A file from a public URL (desktop/fetch.ts). */
  fetch(url: string, maxBytes: number): Promise<{ bytes: Uint8Array; type: string; url: string }>;
  /** Whether BrowserPod's start endpoint refuses the app's key (desktop/pod-key.ts). */
  podKeyRefused(): Promise<boolean>;
  /** Open or close a work's sandbox origin (desktop/sandbox.ts). */
  sandbox(request: SandboxRequest): Promise<void>;
  /** A work's code part tried to reach something it may not. */
  onSandboxRefused(
    listener: (refusal: { work: string; blocked: string; directive: string }) => void,
  ): () => void;
}
export type StorageRequest =
  | { op: 'read' | 'remove'; key: string }
  | { op: 'write'; key: string; value: string }
  | { op: 'keys'; prefix: string }
  | { op: 'readContent' | 'removeContent'; hash: string }
  | { op: 'writeContent'; hash: string; bytes: Uint8Array }
  | { op: 'listContents' };
export type SandboxRequest =
  | {
      op: 'open';
      work: string;
      settings: {
        portal: string | null;
        origins: string[];
        devices: string[];
        files: Record<string, { hash: string; type: string }>;
        build: Record<string, { hash: string; type: string }>;
      };
    }
  | { op: 'close'; work: string };

declare global {
  interface Window {
    denKitShell?: DesktopAPI;
  }
}
export const desktop = (): DesktopAPI | null =>
  typeof window === 'undefined' ? null : (window.denKitShell ?? null);
