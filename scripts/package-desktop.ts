// Local test packages and the signed Windows release use the same NSIS target.
import { Arch, build, Platform, type Configuration } from 'electron-builder';

export function windowsTestConfig(name = 'den-kit-test'): Configuration {
  return {
    appId: `com.escentier.${name}`,
    productName: 'den-kit Test',
    extraMetadata: { name, denKitTestBuild: true },
    win: { forceCodeSigning: false, publish: { provider: 'generic', url: 'http://127.0.0.1:9/' } },
    nsis: { createDesktopShortcut: false, createStartMenuShortcut: false },
  };
}

export function windowsReleaseConfig(env: NodeJS.ProcessEnv): Configuration {
  const required = (key: string) => {
    const value = env[key]?.trim();
    if (!value) throw new Error(`Set ${key} in the release environment before signing.`);
    return value;
  };
  return {
    forceCodeSigning: true,
    win: {
      azureSignOptions: {
        publisherName: required('WINDOWS_PUBLISHER_NAME'),
        endpoint: required('AZURE_SIGNING_ENDPOINT'),
        codeSigningAccountName: required('AZURE_SIGNING_ACCOUNT'),
        certificateProfileName: required('AZURE_CERTIFICATE_PROFILE'),
      },
    },
  };
}

if (import.meta.main) {
  const mode = process.argv[2];
  if (!['dir', 'dist', 'windows-release'].includes(mode ?? ''))
    throw new Error('Choose dir, dist or windows-release.');
  const windows = process.platform === 'win32';
  if (!windows && (process.platform !== 'darwin' || mode === 'windows-release'))
    throw new Error('Build the app on its target OS.');
  const config = windows
    ? mode === 'windows-release'
      ? windowsReleaseConfig(process.env)
      : windowsTestConfig()
    : mode === 'dir'
      ? { mac: { identity: null } }
      : {};
  await build({
    targets: windows
      ? Platform.WINDOWS.createTarget(mode === 'dir' ? 'dir' : 'nsis', Arch.x64)
      : Platform.MAC.createTarget(mode === 'dir' ? 'dir' : undefined),
    config: { extends: './electron-builder.yml', ...config },
    publish: 'never',
  });
}
