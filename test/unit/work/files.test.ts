import { describe, expect, it } from 'vite-plus/test';
import type { Issue } from '../../../src/work/issues.ts';
import {
  WORK_LIMITS,
  checkFile,
  checkPath,
  isText,
  partNames,
  plainFileName,
  readFiles,
  renamedFile,
  sha256,
  shippedPath,
  sniff,
  splitFileName,
  totalBytes,
} from '../../../src/work/files.ts';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const WAV = new Uint8Array(
  [...'RIFF']
    .map(c => c.charCodeAt(0))
    .concat(
      [0, 0, 0, 0],
      [...'WAVE'].map(c => c.charCodeAt(0)),
    ),
);
const text = (s: string) => new TextEncoder().encode(s);

describe("the work's files", () => {
  it('keeps text as text and other files by their SHA-256', async () => {
    const source = await checkFile('src/parts/meter.ts', text('export default 1;\n'), sha256);
    expect(source).toEqual({ ok: true, file: { text: 'export default 1;\n' } });
    const picture = await checkFile('assets/dot.png', PNG, sha256);
    expect(picture.ok).toBe(true);
    if (!picture.ok) return;
    expect(picture.file).toMatchObject({ bytes: PNG.length, type: 'image/png' });
    expect(isText(picture.file)).toBe(false);
    expect((picture.file as { hash: string }).hash).toBe(await sha256(PNG));
    expect(await sha256(new Uint8Array())).toBe(
      'sha256-e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });

  it('refuses a file that is not what its name says, for the kinds den-kit reads', async () => {
    const fake = await checkFile('assets/photo.png', text('<script>alert(1)</script>'), sha256);
    expect(fake).toEqual({ ok: false, reason: expect.stringMatching(/named as a PNG picture/) });
    const sound = await checkFile('assets/kick.wav', PNG, sha256);
    expect(sound.ok).toBe(false);
    expect((await checkFile('assets/kick.wav', WAV, sha256)).ok).toBe(true);
    // Files only code in the work reads are data: no check of their contents.
    expect((await checkFile('assets/scene.glb', text('anything'), sha256)).ok).toBe(true);
    expect((await checkFile('src/a.ts', new Uint8Array([0xff, 0xfe, 0]), sha256)).ok).toBe(false);
  });

  it('refuses a file over the size limit before hashing it', async () => {
    const huge = { length: WORK_LIMITS.fileBytes + 1 } as Uint8Array;
    let hashed = false;
    const r = await checkFile('assets/huge.bin', huge, async () => {
      hashed = true;
      return 'x';
    });
    expect(r).toEqual({ ok: false, reason: expect.stringMatching(/at most 100 MB/) });
    expect(hashed).toBe(false);
  });

  it('refuses a text file over 1 MB, and keeps one of 1 MB as text', async () => {
    const mb = 1024 * 1024;
    expect(await checkFile('src/data.json', text('a'.repeat(mb)), sha256)).toMatchObject({
      ok: true,
      file: { text: expect.any(String) },
    });
    expect(await checkFile('src/data.json', text('a'.repeat(mb + 1)), sha256)).toEqual({
      ok: false,
      reason: expect.stringMatching(/a text file may hold at most 1 MB/),
    });
  });

  it('knows file formats by their first bytes', () => {
    expect(sniff(PNG)).toContain('image/png');
    expect(sniff(WAV)).toContain('audio/wav');
    expect(
      sniff(text('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>')),
    ).toContain('image/svg+xml');
    expect(sniff(text('hello'))).toEqual([]);
  });

  it('takes an SVG with a DOCTYPE and its entities before <svg (as Illustrator writes it)', async () => {
    const entities = Array.from(
      { length: 8 },
      (_, i) => `\t<!ENTITY ns_${i} "http://ns.adobe.com/Example${i}/1.0/">\n`,
    ).join('');
    const svg = text(
      '<?xml version="1.0" encoding="utf-8"?>\n' +
        '<!-- Generator: Adobe Illustrator 16.0.0, SVG Export Plug-In . SVG Version: 6.00 Build 0)  -->\n' +
        '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [\n' +
        entities +
        ']>\n' +
        '<!-- a comment after the DOCTYPE -->\n' +
        '<svg version="1.1" xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>\n',
    );
    expect(svg.length).toBeGreaterThan(512);
    expect((await checkFile('assets/logo.svg', svg, sha256)).ok).toBe(true);
    expect(sniff(text('<!DOCTYPE html [ <!ENTITY a "b"> ]>\n<svg></svg>'))).toEqual([]);
  });

  it('reads a head of many comments in one pass', () => {
    const started = performance.now();
    expect(sniff(text(`${'<!---->'.repeat(30)}<html>`))).toEqual([]);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('takes an OpenType font named .otf or .ttf, whichever outlines it has', async () => {
    const trueType = new Uint8Array([0x00, 0x01, 0x00, 0x00, 0x00, 0x0a]);
    const cff = text('OTTO\u0000\u000a');
    for (const font of [trueType, cff])
      for (const path of ['assets/display.otf', 'assets/display.ttf'])
        expect((await checkFile(path, font, sha256)).ok).toBe(true);
    expect((await checkFile('assets/display.otf', PNG, sha256)).ok).toBe(false);
  });

  it('keeps paths plain and inside the work', () => {
    expect(checkPath('assets/wood grain.jpg')).toBeNull();
    for (const bad of [
      '../x',
      '/abs',
      'a/../b',
      'node_modules/x/index.js',
      'src/kit/controls.ts',
      '',
    ])
      expect(checkPath(bad), bad).not.toBeNull();
  });

  it('drops broken entries of a record with a reason and keeps the rest', () => {
    const report: Issue[] = [];
    const hash = `sha256-${'a'.repeat(64)}`;
    const files = readFiles(
      {
        'src/parts/a.ts': { text: 'export {}' },
        'assets/a.png': { hash, bytes: 10, type: 'image/png', width: 4, height: 4 },
        'assets/b.png': { hash: 'md5-x', bytes: 10, type: 'image/png' },
        '../escape': { text: 'x' },
        'assets/c.bin': {
          hash,
          bytes: WORK_LIMITS.fileBytes + 1,
          type: 'application/octet-stream',
        },
      },
      report,
    );
    expect(Object.keys(files)).toEqual(['assets/a.png', 'src/parts/a.ts']);
    expect(report.map(r => r.message)).toEqual([
      expect.stringMatching(/^\.\.\/escape/),
      expect.stringMatching(/^assets\/b\.png: its contents are missing/),
      expect.stringMatching(/^assets\/c\.bin: its size/),
    ]);
    expect(partNames(files)).toEqual(['a']);
    expect(totalBytes(files)).toBe(10 + 'export {}'.length);
  });

  it('keeps files in path order at the limit and reports later paths together', () => {
    const raw = Object.fromEntries(
      Array.from({ length: WORK_LIMITS.files }, (_, i) => [
        `src/part-${WORK_LIMITS.files - i}.ts`,
        { text: '' },
      ]),
    );
    const paths = Object.keys(raw).sort((a, b) => a.localeCompare(b));
    const report: Issue[] = [];
    expect(Object.keys(readFiles(raw, report))).toEqual(paths);
    expect(report).toEqual([]);

    const files = readFiles(
      { ...raw, 'a.ts': { text: 'a' }, 'src/kit/controls.ts': { text: '' } },
      report,
    );
    expect(Object.keys(files)).toEqual(paths);
    expect(report).toEqual([
      {
        severity: 'warning',
        code: 'dropped-file',
        message: `2 files were left out: a work holds at most ${WORK_LIMITS.files} files.`,
      },
    ]);
  });

  it('skips invalid paths when choosing entries and reports broken entries it reads', () => {
    const raw = Object.fromEntries(
      Array.from({ length: WORK_LIMITS.files - 1 }, (_, i) => [`src/f${i}.ts`, { text: '' }]),
    );
    const report: Issue[] = [];
    const files = readFiles(
      { 'src/kit/controls.ts': { text: '' }, 'broken.txt': {}, ...raw, 'a.txt': { text: '' } },
      report,
    );
    expect(files).toEqual(raw);
    expect(report.map(issue => issue.message)).toEqual([
      expect.stringMatching(/^src\/kit\/controls\.ts: .*made by den-kit/),
      expect.stringMatching(/^broken\.txt: its contents are missing/),
      `1 file was left out: a work holds at most ${WORK_LIMITS.files} files.`,
    ]);
  });

  it('counts contents once however many paths hold them, as a work file keeps them', () => {
    const report: Issue[] = [];
    const big = {
      hash: `sha256-${'b'.repeat(64)}`,
      bytes: WORK_LIMITS.fileBytes,
      type: 'application/octet-stream',
    };
    const paths = [1, 2, 3, 4, 5, 6].map(n => `assets/copy${n}.bin`);
    const files = readFiles(Object.fromEntries(paths.map(p => [p, big])), report);
    expect(Object.keys(files)).toEqual(paths);
    expect(report).toEqual([]);
    expect(totalBytes(files)).toBe(WORK_LIMITS.fileBytes);
  });

  it('applies the total byte limit in path order for a work within the file count', () => {
    const assets = Object.fromEntries(
      Array.from({ length: WORK_LIMITS.workBytes / WORK_LIMITS.fileBytes }, (_, i) => [
        `assets/f${i}.bin`,
        {
          hash: `sha256-${i.toString(16).padStart(64, '0')}`,
          type: 'application/octet-stream',
          bytes: WORK_LIMITS.fileBytes,
        },
      ]),
    );
    const report: Issue[] = [];
    expect(readFiles({ 'z.txt': { text: 'z' }, ...assets }, report)).toEqual(assets);
    expect(report.map(issue => issue.message)).toEqual([
      expect.stringMatching(/^z\.txt: the work's files may hold at most/),
    ]);
  });

  it("takes a file den-kit ships only at a path on den-kit's own origin, never another host", () => {
    const report: Issue[] = [];
    const files = readFiles(
      {
        'assets/wood.jpg': { url: '/showcase/wood.jpg', bytes: 10, type: 'image/jpeg' },
        'assets/far.png': { url: '//attacker.example/probe.png', bytes: 10, type: 'image/png' },
        'assets/away.png': { url: 'https://attacker.example/a.png', bytes: 10, type: 'image/png' },
        'assets/up.png': { url: '/showcase/../secret.png', bytes: 10, type: 'image/png' },
      },
      report,
    );
    expect(Object.keys(files)).toEqual(['assets/wood.jpg']);
    expect(report).toHaveLength(3);
    expect(shippedPath('showcase/wood.jpg')).toBe('/showcase/wood.jpg');
    for (const url of ['//attacker.example/probe.png', '/\\attacker.example/x', 'http://x/y'])
      expect(shippedPath(url), url).toBeNull();
  });

  it('a rename keeps what the extension says the file is, and mends a name that says another type', () => {
    expect(splitFileName('tone.wav', 'audio/wav')).toEqual({ stem: 'tone', ext: '.wav' });
    expect(splitFileName('README', 'application/octet-stream')).toEqual({
      stem: 'README',
      ext: '',
    });
    expect(renamedFile('tone.wav', 'kick', 'audio/wav')).toBe('kick.wav');
    expect(renamedFile('tone.wav', 'kick.WAV', 'audio/wav')).toBe('kick.WAV');
    expect(renamedFile('a.jpg', 'b.jpeg', 'image/jpeg')).toBe('b.jpeg');
    expect(renamedFile('tone.wav', 'kick.png', 'audio/wav')).toBeNull();
    expect(renamedFile('notes.md', 'todo', 'text/plain')).toBe('todo.md');
    // A file den-kit does not read keeps its extension too.
    expect(renamedFile('table.bin', 'lookup', 'application/octet-stream')).toBe('lookup.bin');
    expect(renamedFile('font.sf2', 'piano', 'application/octet-stream')).toBe('piano.sf2');
    expect(renamedFile('README', 'NOTES', 'application/octet-stream')).toBe('NOTES');
    // A name whose extension does not say its type gets the type's own.
    expect(splitFileName('kick', 'audio/wav')).toEqual({ stem: 'kick', ext: '.wav' });
    expect(renamedFile('kick', 'kick', 'audio/wav')).toBe('kick.wav');
    expect(splitFileName('pic.wav', 'image/png')).toEqual({ stem: 'pic.wav', ext: '.png' });
    expect(renamedFile('pic.wav', 'pic', 'image/png')).toBe('pic.png');
  });

  it('keeps from a name what a file name can keep, its extension apart', () => {
    expect(plainFileName(' Kick キック.wav ')).toEqual({ stem: 'Kick', ext: '.wav' });
    expect(plainFileName('kick v1.2')).toEqual({ stem: 'kick v1', ext: '.2' });
    expect(plainFileName('../../evil.wav')).toEqual({ stem: 'evil', ext: '.wav' });
    expect(plainFileName('a/b\\c')).toEqual({ stem: 'a-b-c', ext: '' });
    // Nothing to keep: a name only in Japanese, or only dots.
    expect(plainFileName('キック.wav')).toEqual({ stem: '', ext: '.wav' });
    expect(plainFileName('🥁')).toEqual({ stem: '', ext: '' });
    expect(plainFileName('..')).toEqual({ stem: '', ext: '' });
    // At most 80 characters with the extension, the end of the name kept.
    const long = plainFileName(`${'a'.repeat(100)} take 3.wav`);
    expect(long.stem.length + long.ext.length).toBe(80);
    expect(long.stem.endsWith('take 3')).toBe(true);
  });
});
