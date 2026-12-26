// Checks the packages and their update feed before publication. Signed release builds also verify the OS signatures.
import assert from 'node:assert/strict';
import { extractFile, listPackage } from '@electron/asar';
import { blake2b } from '@noble/hashes/blake2b.js';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataSettings } from '../consent/settings.ts';
import { MAC_ARCHES, machoArch, type MacArch } from './mac-arch.ts';
import { describeFailure, withNetworkRetries } from './notarize.ts';
import { windowsSigning } from './package-desktop.ts';
import { debugIdOf } from './source-maps.ts';

const yaml = createRequire(import.meta.url)('js-yaml');
const { parse: parsePlist } = createRequire(import.meta.url)('plist');

export interface UpdateFile {
  url: string;
  sha512: string;
  size: number;
}
export interface UpdateInfo {
  version: string;
  files: UpdateFile[];
}

/** Reads the subset of update metadata written by electron-builder that the updater depends on. */
export function parseUpdateInfo(text: string): UpdateInfo {
  const { version, files, path, sha512, packages } = yaml.load(text);
  assert.ok(Array.isArray(files) && files.length > 0);
  assert.equal(path, files[0].url);
  assert.equal(sha512, files[0].sha512);
  assert.equal(packages, undefined, 'Updates must use the complete installer.');
  return { version, files };
}

function checkGithubFeed(config: Record<string, unknown>) {
  assert.equal(config.provider, 'github');
  assert.equal(config.owner, 'yuichkun');
  assert.equal(config.repo, 'den-kit');
  assert.equal(config.host ?? 'github.com', 'github.com');
  assert.equal(config.protocol ?? 'https', 'https');
  assert.equal(config.url, undefined);
  assert.equal(config.channel ?? 'latest', 'latest');
}

export const packageNames = (version: string) =>
  MAC_ARCHES.flatMap(arch => [`den-kit-${version}-${arch}.dmg`, `den-kit-${version}-${arch}.zip`]);
/** electron-builder's unpacked app directory for each architecture. */
export const appDirectory = (arch: MacArch) => (arch === 'arm64' ? 'mac-arm64' : 'mac');

/** codesign and spctl report on stderr, stapler on stdout. */
function report(command: string, args: string[]) {
  const run = spawnSync(command, args, { encoding: 'utf8' });
  if (run.status !== 0) throw new Error(describeFailure(`${command} ${args.join(' ')}`, run));
  return `${run.stdout}${run.stderr}`;
}

function plist(app: string, key: string) {
  return execFileSync(
    '/usr/libexec/PlistBuddy',
    ['-c', `Print :${key}`, join(app, 'Contents/Info.plist')],
    { encoding: 'utf8' },
  ).trim();
}

export function checkKeylessResources(resources: string) {
  const files = [
    ...readdirSync(resources, { recursive: true, encoding: 'utf8' }),
    ...listPackage(join(resources, 'app.asar'), { isPack: false }),
  ];
  assert.ok(
    !files.some(file => /(?:^|[\\/])operator\.json$/i.test(file)),
    'The desktop package must not contain operator.json.',
  );
}

/**
 * What a package holds for crash reports (scripts/debug-ids.ts): the app's own code carries its debug
 * IDs, its main process runs in strict mode, and no source map ships.
 */
export function checkDebugIds(resources: string) {
  const archive = join(resources, 'app.asar');
  assert.ok(
    !listPackage(archive, { isPack: false }).some(file => file.endsWith('.map')),
    'The desktop package must not contain source maps.',
  );
  const read = (...path: string[]) => extractFile(archive, join(...path)).toString();
  const main = read('main.cjs');
  assert.ok(main.startsWith('"use strict";'), 'main.cjs must run in strict mode.');
  const page = [
    ...read('renderer', 'desktop.html').matchAll(/<script type="module"[^>]* src="\/([^"]+)"/g),
  ].map(([, src]) => ['renderer', ...src.split('/')]);
  assert.ok(page.length > 0, 'desktop.html loads no script.');
  for (const [name, code] of [
    ['main.cjs', main],
    ...page.map(path => [path.join('/'), read(...path)]),
  ])
    assert.ok(debugIdOf(code), `${name} carries no debug ID for crash reports.`);
}

export function checkMacEntitlements(bundle: string, xml: string) {
  const entitlements = parsePlist(xml);
  for (const key of [
    'com.apple.security.cs.allow-jit',
    'com.apple.security.device.audio-input',
    'com.apple.security.device.camera',
  ])
    assert.equal(entitlements[key], true, `${bundle} must grant ${key}.`);
  for (const key of [
    'com.apple.security.cs.allow-unsigned-executable-memory',
    'com.apple.security.cs.disable-library-validation',
  ])
    assert.ok(!Object.hasOwn(entitlements, key), `${bundle} must not grant ${key}.`);
}

async function checkApp(
  app: string,
  arch: MacArch,
  version: string,
  options: { signed: boolean; notarized: boolean; team?: string },
) {
  assert.equal(
    machoArch(join(app, 'Contents/MacOS/den-kit')),
    arch,
    `${app} is not a ${arch} app.`,
  );
  assert.equal(plist(app, 'CFBundleShortVersionString'), version);
  assert.doesNotMatch(
    plist(app, 'NSMicrophoneUsageDescription'),
    /voice/i,
    'den-kit does not offer voice input.',
  );
  assert.ok(plist(app, 'NSCameraUsageDescription'), `${app} must explain camera access.`);
  assert.equal(
    plist(app, 'CFBundleDocumentTypes:0:CFBundleTypeExtensions:0'),
    'denkit',
    'Finder must open work files with den-kit.',
  );
  // English variants only (en_GB, Chromium's gendered en_* packs); macOS and Chromium would otherwise use the system language.
  for (const resources of [
    join(app, 'Contents/Resources'),
    join(app, 'Contents/Frameworks/Electron Framework.framework/Resources'),
  ]) {
    const localizations = readdirSync(resources).filter(name => name.endsWith('.lproj'));
    assert.ok(
      localizations.includes('en.lproj'),
      `${resources} is missing the English localization.`,
    );
    assert.deepEqual(
      localizations.filter(name => !/^en(_[A-Z]+)*\.lproj$/.test(name)),
      [],
      `${resources} must contain only English localizations.`,
    );
  }
  const feed = readFileSync(join(app, 'Contents/Resources/app-update.yml'), 'utf8');
  checkGithubFeed(yaml.load(feed));
  checkKeylessResources(join(app, 'Contents/Resources'));
  checkDebugIds(join(app, 'Contents/Resources'));
  // Help → Licenses (scripts/licenses.ts), and Electron's notices that it links to.
  const licenses = readFileSync(join(app, 'Contents/Resources/licenses.html'), 'utf8');
  for (const name of ['den-kit', 'Electron', 'electron-updater', 'typescript'])
    assert.ok(licenses.includes(`">${name}</a>`), `licenses.html does not list ${name}.`);
  assert.ok(
    existsSync(join(app, 'Contents/Resources/LICENSES.chromium.html')),
    "Electron's notices for Chromium are missing.",
  );
  if (!options.signed) return;
  report('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app]);
  const details = report('codesign', ['-dv', '--verbose=4', app]);
  assert.match(
    details,
    /Authority=Developer ID Application: /,
    `${app} is not signed with a Developer ID Application identity.`,
  );
  assert.match(
    details,
    /flags=0x10000\(runtime\)/,
    `${app} is not signed with the hardened runtime.`,
  );
  if (options.team)
    assert.match(
      details,
      new RegExp(`TeamIdentifier=${options.team}\\b`),
      `${app} is signed by another team.`,
    );
  const frameworks = join(app, 'Contents/Frameworks');
  const helpers = readdirSync(frameworks).filter(
    name => name.includes(' Helper') && name.endsWith('.app'),
  );
  assert.ok(helpers.length, `${app} has no Electron helpers.`);
  for (const bundle of [app, ...helpers.map(name => join(frameworks, name))]) {
    const xml = execFileSync('codesign', ['-d', '--entitlements', '-', '--xml', bundle], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    checkMacEntitlements(bundle, xml);
  }
  if (!options.notarized) return;
  // stapler compares the stapled ticket with the one at Apple's ticket service, so a dropped connection is retried.
  await withNetworkRetries(`xcrun stapler validate -v ${app}`, () =>
    spawnSync('xcrun', ['stapler', 'validate', '-v', app], { encoding: 'utf8' }),
  );
  assert.match(
    report('spctl', ['--assess', '--type', 'execute', '-vv', app]),
    /source=Notarized Developer ID/,
    `${app} is not accepted as a notarized Developer ID app.`,
  );
}

function verifyFeedFiles(dir: string, info: UpdateInfo) {
  for (const file of info.files) {
    const path = join(dir, file.url);
    assert.ok(existsSync(path), `${file.url} from the update feed is missing.`);
    assert.equal(
      statSync(path).size,
      file.size,
      `${file.url} does not match its size in the update feed.`,
    );
    assert.equal(
      createHash('sha512').update(readFileSync(path)).digest('base64'),
      file.sha512,
      `${file.url} does not match its checksum in the update feed.`,
    );
  }
}

// electron-builder emits a gzip-compressed version 2 blockmap with BLAKE2b-144 chunk digests.
function verifyBlockmap(path: string) {
  const bytes = readFileSync(path);
  const map = JSON.parse(gunzipSync(readFileSync(path + '.blockmap')).toString());
  assert.equal(map.version, '2');
  assert.equal(map.files.length, 1);
  const [{ offset, sizes, checksums }] = map.files;
  assert.equal(offset, 0);
  assert.equal(sizes.length, checksums.length);
  let start = 0;
  for (const [index, size] of sizes.entries()) {
    assert.ok(Number.isSafeInteger(size) && size > 0 && start + size <= bytes.length);
    const digest = blake2b(bytes.subarray(start, start + size), { dkLen: 18 });
    assert.equal(
      Buffer.from(digest).toString('base64'),
      checksums[index],
      'Incorrect blockmap checksum.',
    );
    start += size;
  }
  assert.equal(start, bytes.length, 'The blockmap must cover the whole file.');
}

type WindowsPackage =
  | { kind: 'test'; publisher?: string }
  | { kind: 'unsigned' }
  | { kind: 'signed'; publisher: string };

export function checkWindowsArtifacts(
  dir: string,
  version: string,
  expected: WindowsPackage = { kind: 'test' },
) {
  const exe = `den-kit-${version}-win-x64.exe`;
  const info = parseUpdateInfo(readFileSync(join(dir, 'latest.yml'), 'utf8'));
  assert.equal(info.version, version);
  assert.deepEqual(
    info.files.map(file => file.url),
    [exe],
  );
  verifyFeedFiles(dir, info);
  verifyBlockmap(join(dir, exe));
  const app = join(dir, 'win-unpacked');
  const resources = join(app, 'resources');
  const binary = join(app, 'den-kit.exe');
  assert.ok(statSync(binary).size > 0);
  assert.ok(statSync(join(app, 'LICENSES.chromium.html')).size > 0);
  assert.match(
    readFileSync(join(resources, 'licenses.html'), 'utf8'),
    /href="\.\.\/LICENSES\.chromium\.html"/,
  );
  assert.ok(!existsSync(join(resources, 'codex')), 'The installer must not bundle the native CLI.');
  checkKeylessResources(resources);
  checkDebugIds(resources);
  const metadata = JSON.parse(extractFile(join(resources, 'app.asar'), 'package.json').toString());
  assert.equal(metadata.version, version);
  const config = yaml.load(readFileSync(join(resources, 'app-update.yml'), 'utf8'));
  assert.equal(config.updaterCacheDirName, metadata.name + '-updater');
  const publisher = expected.kind === 'unsigned' ? undefined : expected.publisher;
  assert.deepEqual(config.publisherName, publisher ? [publisher] : undefined);
  if (expected.kind === 'test') {
    assert.match(metadata.name, /^den-kit-test(?:-|$)/);
    assert.equal(metadata.denKitAppName, 'den-kit Test');
    assert.equal(metadata.denKitDataFolder, 'den-kit-test');
    assert.equal(metadata.denKitUpdates, false);
    assert.equal(config.provider, 'generic');
    assert.equal(config.url, 'http://127.0.0.1:9/');
  } else {
    assert.equal(metadata.name, 'den-kit');
    assert.equal(metadata.denKitAppName, 'den-kit');
    assert.equal(metadata.denKitDataFolder, 'den-kit');
    assert.ok(!Object.hasOwn(metadata, 'denKitUpdates'));
    checkGithubFeed(config);
    if (expected.kind === 'signed')
      assert.ok(publisher?.trim(), 'Signed checks require WINDOWS_PUBLISHER_NAME.');
    const verify = [
      "$ErrorActionPreference='Stop'",
      '$v = (Get-Item -LiteralPath $env:CHECK_FILE).VersionInfo',
      "$version = '{0}.{1}.{2}' -f $v.ProductMajorPart,$v.ProductMinorPart,$v.ProductBuildPart",
      "if ($version -cne $env:CHECK_VERSION -or $v.ProductName -cne 'den-kit') { throw 'Unexpected version or product name.' }",
    ];
    if (expected.kind === 'signed')
      verify.push(
        '$sig = Get-AuthenticodeSignature -LiteralPath $env:CHECK_FILE',
        "if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.GetNameInfo('SimpleName',$false) -cne $env:CHECK_PUBLISHER) { throw 'Invalid signature or unexpected publisher.' }",
      );
    for (const path of [binary, join(dir, exe)]) {
      execFileSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', verify.join('; ')],
        {
          env: {
            ...process.env,
            CHECK_FILE: path,
            CHECK_VERSION: version,
            CHECK_PUBLISHER: publisher,
          },
          stdio: 'inherit',
        },
      );
    }
  }
}

/** A release carries the account service and the web origin of share links it was given (RELEASE.md). */
export function checkAccount(metadata: Record<string, unknown>) {
  for (const key of ['denKitAccountApi', 'denKitWebOrigin']) {
    const value = metadata[key];
    assert.ok(
      typeof value === 'string' && URL.parse(value)?.origin === value && value.startsWith('https:'),
      `The package has no ${key}. Set KIT_ACCOUNT_API and KIT_WEB_ORIGIN when building a release.`,
    );
  }
}

/** A release carries who receives usage data and crash reports, their privacy policy, and where crash reports go as which environment (RELEASE.md). */
export function checkData(metadata: Record<string, unknown>) {
  const data = dataSettings({
    receiver: metadata.denKitDataReceiver,
    contact: metadata.denKitDataContact,
    policy: metadata.denKitDataPolicy,
    crashReports: metadata.denKitCrashReports,
    crashEnvironment: metadata.denKitCrashEnvironment,
  });
  assert.ok(
    data?.crashReports,
    'The package does not say who receives usage data and crash reports. Set KIT_DATA_RECEIVER, KIT_DATA_CONTACT, KIT_DATA_POLICY, KIT_CRASH_REPORTS and KIT_CRASH_ENVIRONMENT when building a release.',
  );
}

export async function checkArtifacts(
  dir: string,
  options: { signed: boolean; notarized: boolean; team?: string; version: string },
) {
  for (const name of packageNames(options.version))
    assert.ok(existsSync(join(dir, name)), `${name} is missing.`);
  const info = parseUpdateInfo(readFileSync(join(dir, 'latest-mac.yml'), 'utf8'));
  assert.equal(info.version, options.version, 'latest-mac.yml describes another version.');
  const zips = MAC_ARCHES.map(arch => `den-kit-${options.version}-${arch}.zip`);
  assert.deepEqual(
    info.files
      .map(file => file.url)
      .filter(url => url.endsWith('.zip'))
      .sort(),
    zips.sort(),
    'latest-mac.yml must list the zip of each architecture.',
  );
  verifyFeedFiles(dir, info);
  for (const zip of zips) verifyBlockmap(join(dir, zip));
  for (const arch of MAC_ARCHES)
    await checkApp(join(dir, appDirectory(arch), 'den-kit.app'), arch, options.version, options);
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    const dir = resolve(args.find(arg => !arg.startsWith('--')) ?? 'release');
    const team = args.find(arg => arg.startsWith('--team='))?.slice('--team='.length);
    const root = fileURLToPath(new URL('..', import.meta.url));
    const version = JSON.parse(readFileSync(join(root, '.desktop-build/app/package.json'), 'utf8'))
      .version as string;
    // Verify what ships, including both Mac architectures, against the checkout requested by Actions,
    // with --account, that it carries the release's account service, and with --data, that it says who
    // receives usage data and crash reports.
    const account = args.includes('--account');
    const data = args.includes('--data');
    if (process.env.GITHUB_SHA || account || data) {
      const resources =
        process.platform === 'win32'
          ? [join(dir, 'win-unpacked/resources')]
          : MAC_ARCHES.map(arch => join(dir, appDirectory(arch), 'den-kit.app/Contents/Resources'));
      for (const path of resources) {
        const pkg = JSON.parse(extractFile(join(path, 'app.asar'), 'package.json').toString());
        if (process.env.GITHUB_SHA)
          assert.equal(pkg.denKitCommit, process.env.GITHUB_SHA, 'Unexpected packaged commit.');
        if (account) checkAccount(pkg);
        if (data) checkData(pkg);
      }
    }
    if (process.platform === 'win32') {
      const release = args.includes('--windows-release');
      const signed =
        args.includes('--signed') || (release && windowsSigning(process.env) === 'azure');
      const publisher = process.env.WINDOWS_PUBLISHER_NAME?.trim();
      if (signed && !publisher) throw new Error('Signed checks require WINDOWS_PUBLISHER_NAME.');
      checkWindowsArtifacts(
        dir,
        version,
        signed
          ? { kind: 'signed', publisher: publisher! }
          : { kind: release ? 'unsigned' : 'test' },
      );
      console.log(
        `den-kit ${version} Windows x64 installer and update feed passed${signed ? ' signing' : ''} checks.`,
      );
    } else {
      await checkArtifacts(dir, {
        signed: args.includes('--signed') || args.includes('--notarized'),
        notarized: args.includes('--notarized'),
        team,
        version,
      });
      console.log(
        `den-kit ${version} packages for ${MAC_ARCHES.join(' and ')} passed${args.includes('--notarized') ? ' signing and notarization' : args.includes('--signed') ? ' signing' : ''} checks.`,
      );
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
