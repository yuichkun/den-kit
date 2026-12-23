import { describe, expect, it } from 'vite-plus/test';
import { crc32, readZip, safePath, writeZip, ZipError } from '../../../src/work/zip.ts';

const limits = { maxEntryBytes: 1024, maxTotalBytes: 4096, maxEntries: 10 };
const text = (s: string) => new TextEncoder().encode(s);
/** Where the directory entry at `index` starts (writeZip writes no extra fields or comments). */
function directoryEntry(zip: Uint8Array, index: number) {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let at = view.getUint32(zip.length - 22 + 16, true);
  for (let i = 0; i < index; i++) at += 46 + view.getUint16(at + 28, true);
  return { view, at };
}
/** Make the directory entry at `index` say its file starts at another offset. */
function pointAt(zip: Uint8Array, index: number, offset: number) {
  const { view, at } = directoryEntry(zip, index);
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

  it('says what is wrong with what it refuses: no work file, a damaged one, or one that holds too much', () => {
    const why = (bytes: Uint8Array) => {
      try {
        readZip(bytes, limits);
      } catch (error) {
        return error instanceof ZipError ? error.why : error;
      }
      return null;
    };
    expect(why(text('short'))).toBe('not-a-work');
    expect(why(text('not a zip at all, just some text'))).toBe('not-a-work');
    const zip = writeZip([{ path: 'a.txt', data: text('hello') }]);
    const flipped = zip.slice();
    flipped[30 + 'a.txt'.length] ^= 0xff;
    expect(why(flipped)).toBe('damaged');
    expect(why(writeZip([{ path: '../evil', data: text('') }]))).toBe('damaged');
    expect(why(writeZip([{ path: 'big.bin', data: new Uint8Array(2000) }]))).toBe('too-large');
    const many = Array.from({ length: 5 }, (_, i) => ({
      path: `f${i}`,
      data: new Uint8Array(1000),
    }));
    expect(why(writeZip(many))).toBe('too-large');
    const count = Array.from({ length: 11 }, (_, i) => ({ path: `f${i}`, data: text('') }));
    expect(why(writeZip(count))).toBe('too-large');
  });

  it('an entry with a limit of its own may hold more than the others', () => {
    const zip = writeZip([
      { path: 'work.json', data: new Uint8Array(2000) },
      { path: 'big.bin', data: new Uint8Array(2000) },
    ]);
    const own = (...paths: string[]) => ({
      ...limits,
      maxBytesOf: (path: string) => (paths.includes(path) ? 3000 : undefined),
    });
    expect(() => readZip(zip, own('work.json'))).toThrow(/big\.bin is .* at most/);
    expect(readZip(zip.slice(), own('work.json', 'big.bin'))).toHaveLength(2);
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

  it('reads no byte of the archive into two entries, so the entries hold no more than the archive does', () => {
    const zip = writeZip([
      { path: 'a', data: text('same') },
      { path: 'b', data: text('same') },
    ]);
    expect(readZip(zip, limits).map(e => e.path)).toEqual(['a', 'b']);
    // Two directory entries for one stored file.
    const shared = zip.slice();
    pointAt(shared, 1, 0);
    expect(() => readZip(shared, limits)).toThrow(/b is out of order or overlaps another file/);
    // A file stored inside the data of another, under its own header and name.
    const inner = writeZip([{ path: 'b', data: text('two') }]).subarray(0, 30 + 1 + 3);
    const nested = writeZip([
      { path: 'a', data: inner },
      { path: 'b', data: text('two') },
    ]);
    expect(readZip(nested, limits)).toHaveLength(2);
    pointAt(nested, 1, 30 + 1);
    expect(() => readZip(nested, limits)).toThrow(/b is out of order or overlaps another file/);
    // The same two files, listed in the directory in the other order.
    const swapped = writeZip([
      { path: 'a', data: text('one') },
      { path: 'b', data: text('two') },
    ]);
    const first = directoryEntry(swapped, 0).at;
    const second = directoryEntry(swapped, 1).at;
    const entry = swapped.slice(first, second);
    swapped.copyWithin(first, second, second + entry.length);
    swapped.set(entry, second);
    expect(() => readZip(swapped, limits)).toThrow(/a is out of order or overlaps another file/);
  });

  it('reads an entry only where its own header gives it the name the directory does', () => {
    const zip = writeZip([{ path: 'a.txt', data: text('hello') }]);
    expect(readZip(zip, limits)).toHaveLength(1);
    const renamed = zip.slice();
    renamed[30] = 'b'.charCodeAt(0); // the first letter of the name in the file's own header
    expect(() => readZip(renamed, limits)).toThrow(/a\.txt is not where the directory says/);
    // A shorter name of its own, with the rest counted as an extra field: the data starts where it did.
    const shorter = zip.slice();
    const view = new DataView(shorter.buffer);
    view.setUint16(26, 'a.tx'.length, true);
    view.setUint16(28, 1, true);
    expect(() => readZip(shorter, limits)).toThrow(/a\.txt is not where the directory says/);
  });
});
