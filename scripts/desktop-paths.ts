import { join } from 'node:path';

/** Default electron-builder --dir --mac output for the host architecture. */
export function packagedMacApp(root: string, arch: NodeJS.Architecture = process.arch): string {
  return join(root, 'release', arch === 'arm64' ? 'mac-arm64' : 'mac', 'den-kit.app');
}

export interface PackagedApp {
  /** What the checks are given: the .app bundle on macOS, the unpacked folder on Windows. */
  app: string;
  executable: string;
  resources: string;
}

/** Where electron-builder puts the executable and Resources of an app or unpacked folder. */
export function packagedLayout(
  app: string,
  platform: NodeJS.Platform = process.platform,
): PackagedApp {
  return platform === 'win32'
    ? { app, executable: join(app, 'den-kit.exe'), resources: join(app, 'resources') }
    : {
        app,
        executable: join(app, 'Contents/MacOS/den-kit'),
        resources: join(app, 'Contents/Resources'),
      };
}

/** Default electron-builder --dir output for the host: release/<mac folder>/den-kit.app, or release/win-unpacked. */
export function packagedApp(
  root: string,
  platform: NodeJS.Platform = process.platform,
  arch: NodeJS.Architecture = platform === 'win32' ? 'x64' : process.arch,
): PackagedApp {
  return packagedLayout(
    platform === 'win32'
      ? join(root, 'release', arch === 'arm64' ? 'win-arm64-unpacked' : 'win-unpacked')
      : packagedMacApp(root, arch),
    platform,
  );
}
