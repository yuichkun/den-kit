import { afterEach, expect, it, vi } from 'vite-plus/test';
import { blake2b } from '@noble/hashes/blake2b.js';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  checkAccount,
  checkData,
  checkWindowsArtifacts,
} from '../../../scripts/check-desktop-artifacts.ts';
import { packApp } from '../../helpers/app-archive.ts';
import { windowsReleaseConfig, windowsTestConfig } from '../../../scripts/package-desktop.ts';

vi.mock('node:child_process', async importOriginal => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFileSync: vi.fn(),
}));

const dirs: string[] = [];
afterEach(() => {
  vi.resetAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const version = '1.2.3';
const filename = `den-kit-${version}-win-x64.exe`;
const publisher = 'Example Publisher';
const signed = { kind: 'signed', publisher } as const;
const unsigned = { kind: 'unsigned' } as const;
const data = Buffer.from('packaging fixture');
const digest = createHash('sha512').update(data).digest('base64');
const prod = { provider: 'github', owner: 'yuichkun', repo: 'den-kit' };
const local = { provider: 'generic', url: 'http://127.0.0.1:9/' };

async function fixture(test = false) {
  const dir = mkdtempSync(join(tmpdir(), 'installer-fixture-'));
  dirs.push(dir);
  const resources = join(dir, 'win-unpacked/resources');
  mkdirSync(resources, { recursive: true });
  const source = join(dir, 'app');
  mkdirSync(source);
  const name = test ? 'den-kit-test' : 'den-kit';
  writeFileSync(
    join(source, 'package.json'),
    JSON.stringify({
      name,
      version,
      denKitAppName: test ? 'den-kit Test' : 'den-kit',
      denKitDataFolder: test ? 'den-kit-test' : 'den-kit',
      denKitUpdates: test ? false : undefined,
    }),
  );
  // The app's own code, marked for crash reports (scripts/debug-ids.ts).
  const marked = '"use strict";\n//# debugId=0b9a44f0-5e5b-4b5b-9c3a-0e3f7a1d2c4b\n';
  writeFileSync(join(source, 'main.cjs'), marked);
  mkdirSync(join(source, 'renderer'));
  writeFileSync(join(source, 'renderer/page.js'), marked);
  writeFileSync(
    join(source, 'renderer/desktop.html'),
    '<script type="module" src="/page.js"></script>',
  );
  await packApp(source, join(resources, 'app.asar'));
  const exe = join(dir, filename);
  writeFileSync(exe, data);
  const checksums = [Buffer.from(blake2b(data, { dkLen: 18 })).toString('base64')];
  const blockmap = (checksum = checksums[0]) =>
    writeFileSync(
      exe + '.blockmap',
      gzipSync(
        JSON.stringify({
          version: '2',
          files: [{ name: 'file', offset: 0, sizes: [data.length], checksums: [checksum] }],
        }),
      ),
    );
  blockmap();
  writeFileSync(join(dir, 'win-unpacked/den-kit.exe'), data);
  writeFileSync(join(dir, 'win-unpacked/LICENSES.chromium.html'), '<p>Notices</p>');
  writeFileSync(
    join(resources, 'licenses.html'),
    '<a href="../LICENSES.chromium.html">Notices</a>',
  );
  const feed = (values: object) =>
    writeFileSync(
      join(resources, 'app-update.yml'),
      JSON.stringify({ updaterCacheDirName: name + '-updater', ...values }),
    );
  feed(test ? local : prod);
  const yaml = createRequire(import.meta.url)('js-yaml');
  const update = (values: object) =>
    writeFileSync(
      join(dir, 'latest.yml'),
      yaml
        .dump({
          version,
          path: filename,
          sha512: digest,
          files: [{ url: filename, sha512: digest, size: data.length }],
          ...values,
        })
        .replaceAll('\n', '\r\n'),
    );
  update({});
  return { dir, exe, feed, update, blockmap };
}

it('requires the exact Windows installer version, filename, size, checksum and blockmap', async () => {
  const { dir, exe, update, blockmap } = await fixture();
  const check = () => checkWindowsArtifacts(dir, version, unsigned);
  expect(check).not.toThrow();
  expect(execFileSync).toHaveBeenCalledTimes(2);
  for (const [, args, options] of vi.mocked(execFileSync).mock.calls) {
    expect(args).toEqual(expect.arrayContaining([expect.stringContaining('ProductName')]));
    expect(args).not.toEqual(
      expect.arrayContaining([expect.stringContaining('Get-AuthenticodeSignature')]),
    );
    expect(options).toMatchObject({ env: { CHECK_VERSION: version } });
  }
  update({ packages: { x64: { path: 'https://example.invalid' } } });
  expect(check).toThrow('complete installer');
  update({ version: '1.2.2' });
  expect(check).toThrow();
  update({ path: 'setup.exe' });
  expect(check).toThrow();
  update({ files: [{ url: 'setup.exe', sha512: digest, size: data.length }] });
  expect(check).toThrow();
  update({ sha512: 'bad' });
  expect(check).toThrow();
  update({});
  blockmap('bad');
  expect(check).toThrow('blockmap checksum');
  blockmap();
  writeFileSync(exe, Buffer.alloc(data.length - 1));
  expect(check).toThrow('size');
  writeFileSync(exe, Buffer.alloc(data.length));
  expect(check).toThrow('checksum');
});

it('rejects operator credentials in a Windows package', async () => {
  const { dir } = await fixture();
  writeFileSync(
    join(dir, 'win-unpacked/resources/operator.json'),
    JSON.stringify({ browserPodKey: 'fixture' }),
  );
  expect(() => checkWindowsArtifacts(dir, version, unsigned)).toThrow('operator.json');
});

it('keeps test metadata and local or substituted feeds out of both production modes', async () => {
  const test = await fixture(true);
  expect(() => checkWindowsArtifacts(test.dir, version)).not.toThrow();
  test.feed(prod);
  expect(() => checkWindowsArtifacts(test.dir, version, unsigned)).toThrow();
  test.feed({ ...prod, publisherName: [publisher] });
  expect(() => checkWindowsArtifacts(test.dir, version, signed)).toThrow();
  const { dir, feed } = await fixture();
  for (const config of [
    local,
    { ...prod, owner: 'other' },
    { ...prod, repo: 'other' },
    { ...prod, host: 'example.invalid' },
    { ...prod, protocol: 'http' },
    { ...prod, url: local.url },
  ]) {
    feed(config);
    expect(() => checkWindowsArtifacts(dir, version, unsigned)).toThrow();
    feed({ ...config, publisherName: [publisher] });
    expect(() => checkWindowsArtifacts(dir, version, signed)).toThrow();
  }
  expect(execFileSync).not.toHaveBeenCalled();
});

it('rejects unsigned releases on the signed path and checks both Authenticode signatures', async () => {
  const { dir, exe, feed } = await fixture();
  const check = () => checkWindowsArtifacts(dir, version, signed);
  expect(check).toThrow();
  feed({ ...prod, publisherName: ['Different publisher'] });
  expect(check).toThrow();
  feed({ ...prod, publisherName: [publisher] });
  expect(() => checkWindowsArtifacts(dir, version, unsigned)).toThrow();
  expect(execFileSync).not.toHaveBeenCalled();
  check();
  expect(execFileSync).toHaveBeenCalledTimes(2);
  for (const path of [join(dir, 'win-unpacked/den-kit.exe'), exe])
    expect(execFileSync).toHaveBeenCalledWith(
      'powershell.exe',
      expect.arrayContaining([expect.stringContaining('Get-AuthenticodeSignature')]),
      expect.objectContaining({
        env: expect.objectContaining({ CHECK_FILE: path, CHECK_PUBLISHER: publisher }),
      }),
    );
  vi.mocked(execFileSync).mockImplementationOnce(() => {
    throw Error('Invalid application signature');
  });
  expect(check).toThrow('Invalid application signature');
  vi.mocked(execFileSync)
    .mockImplementationOnce(() => Buffer.alloc(0))
    .mockImplementationOnce(() => {
      throw Error('Invalid installer signature');
    });
  expect(check).toThrow('Invalid installer signature');
});

it('builds a per-user x64 release without Azure while keeping test installers isolated', () => {
  const base = createRequire(import.meta.url)('js-yaml').load(
    readFileSync('electron-builder.yml', 'utf8'),
  );
  expect(base).toMatchObject({
    appId: 'com.escentier.den-kit',
    productName: 'den-kit',
    executableName: 'den-kit',
    win: { target: [{ target: 'nsis', arch: ['x64'] }] },
    nsis: { oneClick: true, perMachine: false },
    publish: prod,
  });
  expect(windowsReleaseConfig({})).toEqual({
    win: {
      forceCodeSigning: false,
      signExecutable: false,
      signtoolOptions: { publisherName: null },
    },
  });
  expect(windowsReleaseConfig({ WINDOWS_SIGNING: 'unsigned' })).toEqual(windowsReleaseConfig({}));
  expect(windowsTestConfig()).toMatchObject({
    appId: 'com.escentier.den-kit-test',
    extraMetadata: {
      name: 'den-kit-test',
      denKitAppName: 'den-kit Test',
      denKitDataFolder: 'den-kit-test',
      denKitUpdates: false,
    },
    win: { publish: local },
  });
  expect(
    windowsTestConfig('den-kit-test-next', publisher).win?.signtoolOptions?.publisherName,
  ).toBe(publisher);
});

it('requires a release to carry the account service it was given', () => {
  const values = { denKitAccountApi: 'https://account.test', denKitWebOrigin: 'https://page.test' };
  expect(() => checkAccount(values)).not.toThrow();
  for (const bad of [
    {},
    { ...values, denKitAccountApi: '' },
    { ...values, denKitWebOrigin: 'http://page.test' },
    { ...values, denKitAccountApi: 'https://account.test/v1' },
  ])
    expect(() => checkAccount(bad)).toThrow('Set KIT_ACCOUNT_API and KIT_WEB_ORIGIN');
});

it('requires a release to say who receives usage data and crash reports, and as which environment', () => {
  const values = {
    denKitDataReceiver: 'Example Studio',
    denKitDataContact: 'privacy@example.com',
    denKitDataPolicy: 'https://example.com/privacy',
    denKitCrashReports: 'https://key@reports.test/7',
    denKitCrashEnvironment: 'production',
  };
  expect(() => checkData(values)).not.toThrow();
  for (const bad of [
    {},
    { ...values, denKitDataReceiver: '' },
    { ...values, denKitDataContact: 'not an address' },
    { ...values, denKitDataPolicy: 'http://example.com/privacy' },
    { ...values, denKitCrashReports: undefined },
    { ...values, denKitCrashReports: 'https://reports.test/7' },
    { ...values, denKitCrashEnvironment: undefined },
    { ...values, denKitCrashEnvironment: 'pre view' },
  ])
    expect(() => checkData(bad)).toThrow(
      'Set KIT_DATA_RECEIVER, KIT_DATA_CONTACT, KIT_DATA_POLICY, KIT_CRASH_REPORTS and KIT_CRASH_ENVIRONMENT',
    );
});

it('never falls back to unsigned when signing was requested or misconfigured', () => {
  expect(() => windowsReleaseConfig({ WINDOWS_SIGNING: 'typo' })).toThrow('WINDOWS_SIGNING');
  const env = {
    WINDOWS_SIGNING: 'azure',
    WINDOWS_PUBLISHER_NAME: publisher,
    AZURE_SIGNING_ENDPOINT: 'https://signing.example.invalid',
    AZURE_SIGNING_ACCOUNT: 'fixture',
    AZURE_CERTIFICATE_PROFILE: 'fixture',
    AZURE_TENANT_ID: 'fixture',
    AZURE_CLIENT_ID: 'fixture',
    AZURE_CLIENT_SECRET: 'fixture-secret',
  };
  for (const key of Object.keys(env).filter(key => key !== 'WINDOWS_SIGNING'))
    expect(() => windowsReleaseConfig({ ...env, [key]: '' })).toThrow(key);
  const release = windowsReleaseConfig(env);
  expect(release.forceCodeSigning).toBe(true);
  expect(release.win?.forceCodeSigning).toBe(true);
  expect(release.win?.azureSignOptions?.publisherName).toBe(publisher);
  expect(JSON.stringify(release)).not.toContain(env.AZURE_CLIENT_SECRET);
});
