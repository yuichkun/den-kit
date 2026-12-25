// The work file: what is written comes back as the same work; what is damaged,
// too large or not what it says is refused or left out with a reason, and the
// work still opens.
import { describe, expect, it, onTestFinished } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { applyIntents } from '../../../src/work/ops.ts';
import { documentHash } from '../../../src/work/persistence.ts';
import { WORK_LIMITS, sha256 } from '../../../src/work/files.ts';
import { starter } from '../../../src/work/starters.ts';
import {
  readWorkFile,
  workFileName,
  writeAutosaveCopy,
  writeWorkFile,
} from '../../../src/work/work-file.ts';
import { readZip, writeZip } from '../../../src/work/zip.ts';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2]);
const limits = { maxEntryBytes: 1e9, maxTotalBytes: 1e9, maxEntries: 1e5 };

async function work() {
  const hash = await sha256(PNG);
  const doc = applyIntents(
    starter('bass', catalog),
    [
      { op: 'setProjectFiles', files: { 'src/parts/meter.ts': 'export default 1;\n' } },
      {
        op: 'addAsset',
        asset: {
          id: 'assets/dot.png',
          name: 'dot.png',
          mime: 'image/png',
          bytes: PNG.length,
          hash,
        },
      },
      {
        op: 'addAsset',
        asset: {
          id: 'assets/den-kit/wood.jpg',
          name: 'wood.jpg',
          mime: 'image/jpeg',
          bytes: 100,
          url: '/showcase/wood.jpg',
        },
      },
      {
        op: 'addElement',
        element: {
          kind: 'image',
          asset: 'assets/dot.png',
          fit: 'cover',
          rect: { x: 0, y: 0, w: 9, h: 9 },
        },
      },
    ],
    catalog,
  ).doc;
  const contents = new Map([[hash, PNG]]);
  return { doc, hash, contents };
}

/** Read a work file of the bass starter whose playable build holds these files. */
async function readWithBuild(build: Record<string, Uint8Array>) {
  const written = await writeWorkFile(starter('bass', catalog), async () => null, build);
  const read = await readWorkFile(written.bytes, catalog);
  if (!read.ok) throw new Error(read.error);
  return read;
}
const PAGE = { 'index.html': new TextEncoder().encode('<!doctype html>') };
const PARTS_LEFT_OUT = [
  {
    severity: 'warning',
    code: 'dropped-built-parts',
    message:
      'The code parts as the work file has them built are more than a work may hold; left out. They show once the workspace builds them.',
  },
];

describe('the work file', () => {
  it('is named after the work, with letters and digits of any script kept', () => {
    expect(workFileName('ベース')).toBe('ベース.denkit');
    expect(workFileName('カッコいいリード v2')).toBe('カッコいいリード_v2.denkit');
    expect(workFileName('My Bass')).toBe('My_Bass.denkit');
    expect(workFileName('Café/Noir: take 2')).toBe('Café_Noir_take_2.denkit');
    expect(workFileName('♪ ♪')).toBe('work.denkit');
  });
  it('a written work file reads back as the same work, with its contents', async () => {
    const { doc, hash, contents } = await work();
    const bytes = (await writeWorkFile(doc, async h => contents.get(h) ?? null)).bytes;
    const read = await readWorkFile(bytes, catalog);
    if (!read.ok) throw new Error(read.error);
    expect(read.report).toEqual([]);
    expect(documentHash(read.doc)).toBe(documentHash(doc));
    expect(read.doc.files).toEqual(doc.files);
    expect(read.contents.get(hash)).toEqual(PNG);
    // Files den-kit ships are not carried: they are where they always are.
    expect(readZip(bytes, limits).map(e => e.path)).toEqual(['work.json', `contents/${hash}`]);
  });

  it('discards a design brief and underlay but keeps the picture and the rest of the work intact', async () => {
    const { doc, hash, contents } = await work();
    const get = async (id: string) => contents.get(id) ?? null;
    const entries = readZip((await writeWorkFile(doc, get)).bytes, limits);
    const record = entries.find(e => e.path === 'work.json')!;
    const saved = JSON.parse(new TextDecoder().decode(record.data));
    saved.document.ui.brief = 'Warm colours and a row of knobs.';
    saved.document.ui.underlay = { asset: 'assets/dot.png', opacity: 0.4, visible: true };
    record.data = new TextEncoder().encode(JSON.stringify(saved));

    const read = await readWorkFile(writeZip(entries), catalog);
    if (!read.ok) throw new Error(read.error);
    expect(read.report).toEqual([]);
    expect(read.doc.ui).not.toHaveProperty('brief');
    expect(read.doc.ui).not.toHaveProperty('underlay');
    expect(read.doc.files).toEqual(doc.files);
    expect(documentHash(read.doc)).toBe(documentHash(doc));
    expect(read.contents.get(hash)).toEqual(PNG);
    const exported = readZip((await writeWorkFile(read.doc, get)).bytes, limits);
    const json = exported.find(e => e.path === 'work.json')!;
    expect(JSON.parse(new TextDecoder().decode(json.data)).document.ui).toEqual(doc.ui);
    expect(exported.find(e => e.path === `contents/${hash}`)?.data).toEqual(PNG);
  });

  it('carries the playable build beside the record', async () => {
    const { doc, contents } = await work();
    const build = { 'index.html': new TextEncoder().encode('<!doctype html>') };
    const read = await readWorkFile(
      (await writeWorkFile(doc, async h => contents.get(h) ?? null, build)).bytes,
      catalog,
    );
    if (!read.ok) throw new Error(read.error);
    expect(read.build).toEqual(build);
  });

  it("a work whose text takes more than one file's limit in the record reads back, and so does its build's record", async () => {
    // JSON writes each backslash as two: 51 MB of them make a record of more than 100 MB.
    const files = Object.fromEntries(
      Array.from({ length: 51 }, (_, i) => [`src/data${i}.ts`, '\\'.repeat(WORK_LIMITS.textBytes)]),
    );
    const doc = applyIntents(
      starter('bass', catalog),
      [{ op: 'setProjectFiles', files }],
      catalog,
    ).doc;
    const bytes = (await writeWorkFile(doc, async () => null)).bytes;
    expect(readZip(bytes, limits)[0]!.data.length).toBeGreaterThan(WORK_LIMITS.fileBytes);
    const read = await readWorkFile(bytes, catalog);
    if (!read.ok) throw new Error(read.error);
    expect(read.doc.files).toEqual(doc.files);
    // A work file's build.json may hold the text files as well.
    const build = { 'build.json': new Uint8Array(WORK_LIMITS.fileBytes + 1) };
    const withBuild = await readWorkFile(
      (await writeWorkFile(starter('bass', catalog), async () => null, build)).bytes,
      catalog,
    );
    if (!withBuild.ok) throw new Error(withBuild.error);
    expect(withBuild.build['build.json']!.length).toBe(WORK_LIMITS.fileBytes + 1);
  }, 60_000);

  it("keeps a build's code parts while they are as many and as large as a work's files may be; past that, the work opens without them and says so once", async () => {
    const parts = (count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, i) => [`parts/p${i}.js`, new Uint8Array([i % 256])]),
      );
    const fits = await readWithBuild({ ...PAGE, ...parts(WORK_LIMITS.files) });
    expect(Object.keys(fits.build)).toHaveLength(1 + WORK_LIMITS.files);
    expect(fits.report).toEqual([]);
    const tooMany = await readWithBuild({ ...PAGE, ...parts(WORK_LIMITS.files + 1) });
    expect(Object.keys(tooMany.build)).toEqual(['index.html']);
    expect(tooMany.report).toEqual(PARTS_LEFT_OUT);
    // One file larger than a file may be: the other code parts are left out with it.
    const tooLarge = await readWithBuild({
      ...PAGE,
      ...parts(1),
      'parts/big.wasm': new Uint8Array(WORK_LIMITS.fileBytes + 1),
    });
    expect(Object.keys(tooLarge.build)).toEqual(['index.html']);
    expect(tooLarge.report).toEqual(PARTS_LEFT_OUT);
  }, 60_000);

  it("measures a build's code parts each and together, up to what a work's files may hold", async () => {
    // Small limits, in place of files of 100 MB and 500 MB.
    const { fileBytes, workBytes } = WORK_LIMITS;
    onTestFinished(() => {
      Object.assign(WORK_LIMITS, { fileBytes, workBytes });
    });
    Object.assign(WORK_LIMITS, { fileBytes: 1000, workBytes: 3000 });
    const full = {
      ...PAGE,
      'parts/a.js': new Uint8Array(1000),
      'parts/b.js': new Uint8Array(1000),
      'parts/c.js': new Uint8Array(1000),
    };
    const fits = await readWithBuild(full);
    expect(Object.keys(fits.build)).toEqual(Object.keys(full));
    expect(fits.report).toEqual([]);
    const tooLarge = await readWithBuild({ ...PAGE, 'parts/a.js': new Uint8Array(1001) });
    expect(Object.keys(tooLarge.build)).toEqual(['index.html']);
    expect(tooLarge.report).toEqual(PARTS_LEFT_OUT);
    const tooMuch = await readWithBuild({ ...full, 'parts/d.js': new Uint8Array(1) });
    expect(Object.keys(tooMuch.build)).toEqual(['index.html']);
    expect(tooMuch.report).toEqual(PARTS_LEFT_OUT);
  });

  it('leaves out the contents it cannot get, says which files they are, and still opens', async () => {
    const { doc } = await work();
    const written = await writeWorkFile(doc, async () => null);
    expect(written.missing).toEqual(['assets/dot.png']);
    expect(readZip(written.bytes, limits).map(e => e.path)).toEqual(['work.json']);
    const read = await readWorkFile(written.bytes, catalog);
    if (!read.ok) throw new Error(read.error);
    expect(read.doc.files['assets/dot.png']).toBeUndefined();
    expect(read.report.map(i => i.message)).toContain(
      'assets/dot.png: its contents are not in the work file; left out.',
    );
  });

  it('contents that do not hash to their name, or that are not what the file says, are left out with a reason', async () => {
    const { doc, hash, contents } = await work();
    const good = readZip(
      (await writeWorkFile(doc, async h => contents.get(h) ?? null)).bytes,
      limits,
    );
    // Damaged on the way: the bytes no longer match their hash.
    const damaged = good.map(e =>
      e.path === `contents/${hash}` ? { ...e, data: new Uint8Array([...PNG.slice(0, -1), 9]) } : e,
    );
    const r1 = await readWorkFile(writeZip(damaged), catalog);
    if (!r1.ok) throw new Error(r1.error);
    expect(r1.doc.files['assets/dot.png']).toBeUndefined();
    // Said once, for the file, as damaged: its contents are in the work file, but not as they were written.
    expect(r1.report.map(i => i.message)).toEqual([
      'assets/dot.png: its contents are damaged in the work file; left out.',
    ]);
    // Its picture element stays, pointing at a picture that is missing (it shows as a gap).
    expect(Object.values(r1.doc.ui.elements).some(e => e.kind === 'image')).toBe(true);
    // A "PNG" whose bytes are HTML: matching its hash, but not what it says.
    const html = new TextEncoder().encode('<script>alert(1)</script>');
    const htmlHash = await sha256(html);
    const record = JSON.parse(new TextDecoder().decode(good[0]!.data));
    record.document.files['assets/dot.png'] = {
      hash: htmlHash,
      bytes: html.length,
      type: 'image/png',
    };
    const r2 = await readWorkFile(
      writeZip([
        { path: 'work.json', data: new TextEncoder().encode(JSON.stringify(record)) },
        { path: `contents/${htmlHash}`, data: html },
      ]),
      catalog,
    );
    if (!r2.ok) throw new Error(r2.error);
    expect(r2.doc.files['assets/dot.png']).toBeUndefined();
    expect(r2.report.map(i => i.message)).toEqual([expect.stringMatching(/not image\/png/)]);
  });

  it('refuses what is not a work file, is damaged as a whole, or comes from a newer den-kit', async () => {
    const { doc, contents } = await work();
    const bytes = (await writeWorkFile(doc, async h => contents.get(h) ?? null)).bytes;
    expect(
      await readWorkFile(new TextEncoder().encode('{"schema":"den-kit/patch"}'), catalog),
    ).toMatchObject({
      ok: false,
      why: 'not-a-work',
    });
    // Cut short on the way (a download or a copy that did not finish): it may be a work file, only incomplete.
    const cut = bytes.slice(0, bytes.length - 30);
    expect(await readWorkFile(cut, catalog)).toEqual({
      ok: false,
      error:
        'This is not a den-kit work file, or it is incomplete (no archive directory at its end).',
      why: 'not-a-work',
    });
    const entries = readZip(bytes, limits);
    const record = JSON.parse(new TextDecoder().decode(entries[0]!.data));
    record.version = 99;
    const newer = writeZip([
      { path: 'work.json', data: new TextEncoder().encode(JSON.stringify(record)) },
      ...entries.slice(1),
    ]);
    expect(await readWorkFile(newer, catalog)).toEqual({
      ok: false,
      error: expect.stringMatching(/newer den-kit/),
      why: 'newer',
    });
    expect(
      await readWorkFile(writeZip([{ path: 'other.json', data: new Uint8Array() }]), catalog),
    ).toEqual({ ok: false, error: expect.stringMatching(/no work\.json/), why: 'not-a-work' });
  });
});

describe('exporting a damaged autosave', () => {
  const raw = (doc: unknown) => JSON.stringify({ text: JSON.stringify(doc), checksum: 'broken' });
  it('keeps the original document, even from another version, and includes local assets without a build', async () => {
    const { doc, hash, contents } = await work();
    const future = { ...doc, version: doc.version + 1, detail: 'keep this' };
    const copy = await writeAutosaveCopy(raw(future), async h => contents.get(h) ?? null);
    expect(copy?.incomplete).toBe(false);
    expect(copy?.missing).toEqual([]);
    const entries = readZip(copy!.bytes, limits);
    expect(entries.map(e => e.path)).toEqual(['work.json', `contents/${hash}`]);
    expect(JSON.parse(new TextDecoder().decode(entries[0]!.data)).document).toEqual(future);
    expect(entries[1]!.data).toEqual(PNG);
    expect(await readWorkFile(copy!.bytes, catalog)).toMatchObject({
      ok: false,
      error: expect.stringContaining('newer den-kit'),
    });
  });

  it('can be imported explicitly with a bad checksum and reports missing files without reading arbitrary paths', async () => {
    const { doc, hash } = await work();
    const files = { ...doc.files, bad: { hash: 'bad', type: 'image/png', bytes: 1 } };
    const reads: string[] = [];
    const copy = await writeAutosaveCopy(raw({ ...doc, files }), async id => {
      reads.push(id);
      return null;
    });
    expect(reads).toEqual([hash]);
    expect(copy?.incomplete).toBe(true);
    expect(copy?.missing).toEqual(['assets/dot.png']);
    const opened = await readWorkFile(copy!.bytes, catalog);
    if (!opened.ok) throw new Error(opened.error);
    expect(opened.doc.name).toBe(doc.name);
    expect(opened.doc.files['src/parts/meter.ts']).toEqual(doc.files['src/parts/meter.ts']);
    expect(opened.doc.files['assets/dot.png']).toBeUndefined();
  });

  it('keeps a valid file when a damaged entry names the same contents with the wrong size', async () => {
    const { doc, contents, hash } = await work();
    const files = { ...doc.files, 'assets/a.png': { ...doc.files['assets/dot.png'], bytes: 1 } };
    const copy = await writeAutosaveCopy(
      raw({ ...doc, files }),
      async h => contents.get(h) ?? null,
    );
    expect(copy?.missing).toEqual(['assets/a.png']);
    const read = await readWorkFile(copy!.bytes, catalog);
    if (!read.ok) throw new Error(read.error);
    expect(read.contents.get(hash)).toEqual(PNG);
    expect(read.doc.files['assets/dot.png']).toEqual(doc.files['assets/dot.png']);
    expect(read.doc.files['assets/a.png']).toBeUndefined();
  });

  it('leaves malformed records for text recovery', async () => {
    for (const value of ['{', '{}', '{"text":"x"}', raw({ name: 'lost' })])
      expect(await writeAutosaveCopy(value, async () => null)).toBeNull();
  });
});
