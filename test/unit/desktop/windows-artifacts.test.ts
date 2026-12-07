import { afterEach, expect, it } from 'vite-plus/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkWindowsArtifacts, peArch } from '../../../scripts/check-desktop-artifacts.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const temp = () => {
  const root = mkdtempSync(join(tmpdir(), 'den-kit-windows-artifacts-'));
  roots.push(root);
  return root;
};

/** The start of a PE file: the DOS header pointing at the PE signature and the machine type. */
function pe(machine: number): Buffer {
  const bytes = Buffer.alloc(0x90);
  bytes.write('MZ', 0, 'latin1');
  bytes.writeUInt32LE(0x80, 0x3c);
  bytes.writeUInt32LE(0x00004550, 0x80);
  bytes.writeUInt16LE(machine, 0x84);
  return bytes;
}

it('reads the machine type of a Windows executable', () => {
  const root = temp();
  const files = { x64: pe(0x8664), arm64: pe(0xaa64), i386: pe(0x14c), text: Buffer.from('MZ') };
  for (const [name, bytes] of Object.entries(files)) writeFileSync(join(root, name), bytes);
  expect(peArch(join(root, 'x64'))).toBe('x64');
  expect(peArch(join(root, 'arm64'))).toBe('arm64');
  expect(peArch(join(root, 'i386'))).toBeNull();
  expect(peArch(join(root, 'text'))).toBeNull();
});

/** electron-builder's Windows output: the installer and win-unpacked. */
function layout(root: string, options: { codex?: Buffer; locales?: string[] } = {}) {
  writeFileSync(join(root, 'den-kit-1.2.3-win-x64.exe'), 'installer');
  const app = join(root, 'win-unpacked');
  mkdirSync(join(app, 'resources/codex/bin'), { recursive: true });
  mkdirSync(join(app, 'locales'));
  writeFileSync(join(app, 'den-kit.exe'), pe(0x8664));
  writeFileSync(join(app, 'resources/codex/bin/codex.exe'), options.codex ?? pe(0x8664));
  for (const locale of options.locales ?? ['en-US.pak'])
    writeFileSync(join(app, 'locales', locale), '');
  writeFileSync(join(app, 'resources/operator.json'), JSON.stringify({ browserPodKey: 'key' }));
  writeFileSync(
    join(app, 'resources/licenses.html'),
    ['den-kit', 'Codex CLI', 'Electron', 'electron-updater', 'typescript']
      .map(name => `<a href="#x">${name}</a>`)
      .join(''),
  );
  writeFileSync(join(app, 'resources/LICENSES.chromium.html'), '');
}

it('accepts the x64 installer and its app', () => {
  const root = temp();
  layout(root);
  expect(() => checkWindowsArtifacts(root, { version: '1.2.3' })).not.toThrow();
});

it('refuses a missing installer, a Codex CLI for another architecture and other languages', () => {
  const missing = temp();
  layout(missing);
  expect(() => checkWindowsArtifacts(missing, { version: '1.2.4' })).toThrow(
    'den-kit-1.2.4-win-x64.exe is missing.',
  );
  const arm = temp();
  layout(arm, { codex: pe(0xaa64) });
  expect(() => checkWindowsArtifacts(arm, { version: '1.2.3' })).toThrow(/Codex CLI/);
  const japanese = temp();
  layout(japanese, { locales: ['en-US.pak', 'ja.pak'] });
  expect(() => checkWindowsArtifacts(japanese, { version: '1.2.3' })).toThrow(/only English/);
});
