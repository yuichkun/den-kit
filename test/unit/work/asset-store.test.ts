// The path a dropped file gets in the work: plain characters the work's paths take, its
// extension kept, so den-kit still knows what the file is.
import { describe, expect, it } from 'vite-plus/test';
import { assetName, freeAssetPath } from '../../../src/work/asset-store.ts';
import { checkPath, typeOfPath } from '../../../src/work/files.ts';

const paths = (names: string[]) => {
  const taken = new Set<string>();
  return names.map(name => {
    const path = freeAssetPath(name, p => taken.has(p));
    taken.add(path);
    return path;
  });
};

describe('the path of a dropped file', () => {
  it('keeps the extension of a name with no plain characters, so each file stays what it is', () => {
    expect(paths(['キック.wav', 'スネア.wav', '背景.png', '写真.png'])).toEqual([
      'assets/file.wav',
      'assets/file-2.wav',
      'assets/file.png',
      'assets/file-2.png',
    ]);
    expect(typeOfPath('assets/file-2.wav').as).toBe('audio');
    expect(typeOfPath('assets/file-2.png').as).toBe('image');
  });

  it('keeps the plain part of a name, without the characters left at its ends', () => {
    expect(assetName('ピクチャ 1.png')).toBe('1.png');
    expect(assetName('Kick キック.wav')).toBe('Kick.wav');
    expect(assetName('wood grain.JPG')).toBe('wood grain.JPG');
    expect(assetName('.hidden')).toBe('hidden');
    expect(assetName('曲.ワブ')).toBe('file');
  });

  it('gives a path the work accepts for a name starting with + and for a long name', () => {
    const long =
      'Old pier field recording - harbour on a rainy Sunday morning with two microphones - take 3.wav';
    for (const name of ['+12dB kick.wav', long, '-  - take.wav', `${'a'.repeat(200)}.flac`]) {
      const path = freeAssetPath(name, () => false);
      expect(checkPath(path), path).toBeNull();
      expect(path.endsWith(name.slice(name.lastIndexOf('.'))), path).toBe(true);
      expect(path.length).toBeLessThanOrEqual('assets/'.length + 80);
    }
    expect(assetName('+12dB kick.wav')).toBe('12dB kick.wav');
    expect(assetName(long).endsWith('two microphones - take 3.wav')).toBe(true);
  });
});
