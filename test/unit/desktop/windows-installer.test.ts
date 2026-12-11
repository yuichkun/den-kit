import { afterEach, expect, it } from 'vite-plus/test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkWindowsArtifacts } from '../../../scripts/check-desktop-artifacts.ts';
import { windowsReleaseConfig, windowsTestConfig } from '../../../scripts/package-desktop.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('checks the installer and blockmap against the Windows update feed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'installer-fixture-'));
  dirs.push(dir);
  const resources = join(dir, 'win-unpacked/resources');
  mkdirSync(resources, { recursive: true });
  const version = '1.2.3';
  const filename = `den-kit-${version}-win-x64.exe`;
  const data = Buffer.from('packaging fixture');
  writeFileSync(join(dir, filename), data);
  writeFileSync(join(dir, filename + '.blockmap'), 'fixture');
  writeFileSync(join(dir, 'win-unpacked/den-kit.exe'), data);
  writeFileSync(join(dir, 'win-unpacked/LICENSES.chromium.html'), '<p>Notices</p>');
  writeFileSync(
    join(resources, 'licenses.html'),
    '<a href="../LICENSES.chromium.html">Notices</a>',
  );
  writeFileSync(join(resources, 'app-update.yml'), 'provider: generic\nurl: http://127.0.0.1:9/\n');
  const digest = createHash('sha512').update(data).digest('base64');
  writeFileSync(
    join(dir, 'latest.yml'),
    [
      `version: ${version}`,
      'files:',
      `  - url: ${filename}`,
      `    sha512: ${digest}`,
      `    size: ${data.length}`,
      '',
    ].join('\r\n'),
  );
  expect(() => checkWindowsArtifacts(dir, version)).not.toThrow();
  writeFileSync(join(dir, filename), Buffer.alloc(data.length));
  expect(() => checkWindowsArtifacts(dir, version)).toThrow('checksum');
});

it('requires an explicit stable publisher for release packages and isolates test installers', () => {
  expect(() => windowsReleaseConfig({})).toThrow('WINDOWS_PUBLISHER_NAME');
  const release = windowsReleaseConfig({
    WINDOWS_PUBLISHER_NAME: 'Example Publisher',
    AZURE_SIGNING_ENDPOINT: 'https://signing.example.invalid',
    AZURE_SIGNING_ACCOUNT: 'fixture',
    AZURE_CERTIFICATE_PROFILE: 'fixture',
  });
  expect(release.forceCodeSigning).toBe(true);
  expect(release.win?.azureSignOptions?.publisherName).toBe('Example Publisher');
  expect(windowsTestConfig()).toMatchObject({
    appId: 'com.escentier.den-kit-test',
    extraMetadata: { name: 'den-kit-test' },
    win: { publish: { provider: 'generic', url: 'http://127.0.0.1:9/' } },
  });
});
