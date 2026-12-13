import { describe, expect, it, vi } from 'vite-plus/test';
import { shallowRef } from 'vue';
import { listAssets } from '../../../src/work/asset-list.ts';
import type { WorkFile } from '../../../src/work/files.ts';
import { partAssets } from '../../../src/screen/part-assets.ts';

describe("the code part's view of a work", () => {
  it('lists stored, shipped and text assets, with no project, host or source details', async () => {
    const files: Record<string, WorkFile> = {
      'assets/z/snare.wav': {
        type: 'audio/wav',
        bytes: 100,
        hash: 'private',
        source: { author: 'Musician', url: 'https://example.com/sound' },
      },
      'assets/notes.json': { text: '"🎶"' },
      'assets/a/snare.wav': { type: 'audio/wav', bytes: 10, hash: 'missing' },
      'assets/den-kit/wood.jpg': { type: 'image/jpeg', bytes: 1, url: '/showcase/wood.jpg' },
      'assets/title.woff': { type: 'font/woff', bytes: 2, hash: 'font' },
      'src/private.ts': { text: 'private' },
      'assets/../src/private.ts': { text: 'private' },
      '/home/me/file.txt': { text: 'private' },
      'package.json': { text: '{}' },
    };
    const duration = vi.fn(async () => 0.5);
    const assets = partAssets(
      () => files,
      () => ({
        'assets/z/snare.wav': 'blob:local',
        'assets/den-kit/wood.jpg': '/showcase/wood.jpg',
        'assets/title.woff': 'blob:font',
      }),
      duration,
    ).value;
    expect(listAssets(files).map(a => a.id)).toEqual(Object.keys(files).slice(0, 5));
    expect([...assets.values()].map(entry => entry.info)).toEqual([
      {
        path: 'assets/z/snare.wav',
        name: 'snare.wav',
        type: 'audio',
        mime: 'audio/wav',
        bytes: 100,
        available: true,
      },
      {
        path: 'assets/notes.json',
        name: 'notes.json',
        type: 'other',
        mime: 'application/json',
        bytes: 6,
        available: true,
      },
      {
        path: 'assets/a/snare.wav',
        name: 'snare.wav',
        type: 'audio',
        mime: 'audio/wav',
        bytes: 10,
        available: false,
      },
      {
        path: 'assets/den-kit/wood.jpg',
        name: 'wood.jpg',
        type: 'image',
        mime: 'image/jpeg',
        bytes: 1,
        available: true,
      },
      {
        path: 'assets/title.woff',
        name: 'title.woff',
        type: 'font',
        mime: 'font/woff',
        bytes: 2,
        available: true,
      },
    ]);
    expect(duration).not.toHaveBeenCalled();
    for (const entry of assets.values())
      if (entry.duration) expect(await entry.duration()).toBe(0.5);
    expect(duration).toHaveBeenCalledExactlyOnceWith('blob:local');
  });

  it('replaces only the changed entries, including equal byte lengths and late reads', () => {
    const wav = (hash: string) => ({ type: 'audio/wav', bytes: 10, hash });
    const files = shallowRef<Record<string, WorkFile>>({
      'assets/a.wav': wav('first'),
      'assets/b.json': { text: '[]' },
    });
    const urls = shallowRef<Record<string, string>>({});
    const assets = partAssets(
      () => files.value,
      () => urls.value,
      async () => null,
    );
    const initial = assets.value;
    files.value = { ...files.value, 'src/parts/slider.ts': { text: 'more' } };
    expect(assets.value).toBe(initial);
    files.value = { ...files.value, 'assets/a.wav': wav('other') };
    expect(assets.value.get('assets/a.wav')).not.toBe(initial.get('assets/a.wav'));
    urls.value = { 'assets/a.wav': 'blob:found' };
    const found = assets.value;
    expect(found.get('assets/a.wav')?.info.available).toBe(true);
    expect(found.get('assets/b.json')).toBe(initial.get('assets/b.json'));
    files.value = { ...files.value, 'assets/b.json': { text: '{}' } };
    expect(assets.value.get('assets/b.json')).not.toBe(initial.get('assets/b.json'));
    expect(assets.value.get('assets/a.wav')).toBe(found.get('assets/a.wav'));
    files.value = {};
    expect(assets.value.size).toBe(0);
  });
});
