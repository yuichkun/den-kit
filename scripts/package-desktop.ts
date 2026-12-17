// Test installers have their own identity, data folder and feed, and do not update. Both release modes
// inherit the release settings in electron-builder.yml.
import { Arch, build, Platform, type Configuration } from 'electron-builder';

const unsigned = {
  forceCodeSigning: false,
  signExecutable: false,
  signtoolOptions: { publisherName: null },
};

export function windowsTestConfig(name = 'den-kit-test', publisher?: string): Configuration {
  return {
    appId: `com.escentier.${name}`,
    productName: 'den-kit Test',
    extraMetadata: {
      name,
      denKitAppName: 'den-kit Test',
      denKitDataFolder: 'den-kit-test',
      denKitUpdates: false,
    },
    win: {
      ...unsigned,
      signtoolOptions: { publisherName: publisher ?? null },
      publish: { provider: 'generic', url: 'http://127.0.0.1:9/' },
    },
    nsis: { createDesktopShortcut: false, createStartMenuShortcut: false },
  };
}

export function windowsSigning(env: NodeJS.ProcessEnv) {
  const mode = env.WINDOWS_SIGNING || 'unsigned';
  if (mode !== 'azure' && mode !== 'unsigned')
    throw new Error('WINDOWS_SIGNING must be unsigned or azure.');
  return mode;
}

export function windowsReleaseConfig(env: NodeJS.ProcessEnv): Configuration {
  if (windowsSigning(env) === 'unsigned') return { win: unsigned };
  const required = (key: string) => {
    const value = env[key]?.trim();
    if (!value) throw new Error(`Set ${key} in the release environment before signing.`);
    return value;
  };
  const publisherName = required('WINDOWS_PUBLISHER_NAME');
  // The signing provider reads these from the environment. Keep them out of the builder configuration.
  for (const key of ['AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET']) required(key);
  return {
    forceCodeSigning: true,
    win: {
      forceCodeSigning: true,
      signExecutable: true,
      azureSignOptions: {
        publisherName,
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
