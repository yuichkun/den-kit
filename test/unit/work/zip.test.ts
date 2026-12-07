import { describe, expect, it } from 'vite-plus/test';
import { crc32, readZip, safePath, writeZip, ZipError } from '../../../src/work/zip.ts';

const limits = { maxEntryBytes: 1024, maxTotalBytes: 4096, maxEntries: 10 };
const text = (s: string) => new TextEncoder().encode(s);
/** Point the directory entry at `index` at another offset (writeZip writes no extra fields). */
function pointAt(zip: Uint8Array, index: number, offset: number) {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let at = view.getUint32(zip.length - 22 + 16, true);
  for (let i = 0; i < index; i++) at += 46 + view.getUint16(at + 28, true);
  view.setUint32(at + 42, offset, true);
}

describe('the work file container', () => {
  it('reads back exactly what it wrote, in order', () => {
    const entries = [
      { path: 'work.json', data: text('{"a":1}') },
      { path: 'contents/sha256-x', data: new Uint8Array([0, 1, 2, 255]) },
      { path: 'build/index.html', data: text('<!doctype html>') },
    ];
    const back = readZip(writeZip(entries), limits);
    expect(back.map(e => e.path)).toEqual(entries.map(e => e.path));
    back.forEach((e, i) => expect(e.data).toEqual(entries[i]!.data));
  });

  it('computes the standard CRC-32', () => {
    expect(crc32(text('123456789'))).toBe(0xcbf43926);
  });

  it('refuses what is not an archive, or a damaged one', () => {
    expect(() => readZip(text('not a zip at all, just some text'), limits)).toThrow(ZipError);
    const zip = writeZip([{ path: 'a.txt', data: text('hello') }]);
    const flipped = zip.slice();
    flipped[30 + 'a.txt'.length] ^= 0xff; // one byte of the data
    expect(() => readZip(flipped, limits)).toThrow(/does not check out/);
    expect(() => readZip(zip.slice(0, zip.length - 5), limits)).toThrow(ZipError);
  });

  it('refuses entries over the limits before reading them', () => {
    const big = writeZip([{ path: 'big.bin', data: new Uint8Array(2000) }]);
    expect(() => readZip(big, limits)).toThrow(/at most 0 MB|at most/);
    const many = writeZip(
      Array.from({ length: 5 }, (_, i) => ({ path: `f${i}`, data: new Uint8Array(1000) })),
    );
    expect(() => readZip(many, limits)).toThrow(/larger than/);
    const count = writeZip(
      Array.from({ length: 11 }, (_, i) => ({ path: `f${i}`, data: text('') })),
    );
    expect(() => readZip(count, limits)).toThrow(/at most 10/);
  });

  it('an entry with a limit of its own may hold more than the others', () => {
    const zip = writeZip([
      { path: 'work.json', data: new Uint8Array(2000) },
      { path: 'big.bin', data: new Uint8Array(2000) },
    ]);
    const own = { ...limits, maxBytesOf: { 'work.json': 3000 } };
    expect(() => readZip(zip, own)).toThrow(/big\.bin is .* at most/);
    expect(
      readZip(zip.slice(), { ...own, maxBytesOf: { 'work.json': 3000, 'big.bin': 3000 } }),
    ).toHaveLength(2);
  });

  it('refuses paths that leave the archive or appear twice', () => {
    expect(() => readZip(writeZip([{ path: '../evil', data: text('') }]), limits)).toThrow(
      /outside the work/,
    );
    expect(() => readZip(writeZip([{ path: '/etc/passwd', data: text('') }]), limits)).toThrow(
      /outside the work/,
    );
    const twice = writeZip([
      { path: 'a', data: text('1') },
      { path: 'a', data: text('2') },
    ]);
    expect(() => readZip(twice, limits)).toThrow(/twice/);
    expect(safePath('assets/wood.jpg')).toBe(true);
    for (const bad of ['', 'a//b', 'a/./b', 'a\\b', 'a/\u0001'])
      expect(safePath(bad), JSON.stringify(bad)).toBe(false);
  });

  it('reads each byte of the archive into one entry at most, so the entries hold no more than the archive', () => {
    const zip = writeZip([
      { path: 'a', data: text('same') },
      { path: 'b', data: text('same') },
    ]);
    expect(readZip(zip, limits).map(e => e.path)).toEqual(['a', 'b']);
    // Two directory entries for one stored file.
    const shared = zip.slice();
    pointAt(shared, 1, 0);
    expect(() => readZip(shared, limits)).toThrow(/b is out of order or overlaps another file/);
    // A file stored inside the data of another, header and all.
    const inner = writeZip([{ path: 'b', data: text('two') }]).subarray(0, 30 + 1 + 3);
    const nested = writeZip([
      { path: 'a', data: inner },
      { path: 'b', data: text('two') },
    ]);
    expect(readZip(nested, limits)).toHaveLength(2);
    pointAt(nested, 1, 30 + 1);
    expect(() => readZip(nested, limits)).toThrow(/b is out of order or overlaps another file/);
  });

  it('reads an entry only where its own header gives the name the directory gives it', () => {
    const zip = writeZip([{ path: 'a.txt', data: text('hello') }]);
    expect(readZip(zip, limits)).toHaveLength(1);
    const renamed = zip.slice();
    renamed[30] = 'b'.charCodeAt(0); // the first letter of the name in the local header
    expect(() => readZip(renamed, limits)).toThrow(/a\.txt is not where the directory says/);
  });
});
