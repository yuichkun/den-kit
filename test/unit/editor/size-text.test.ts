import { expect, it } from 'vite-plus/test';
import { sizeText } from '../../../src/editor/size-text.ts';

it('writes a size in KB up to 1 MB and in MB from there', () => {
  expect(
    [0, 400, 1536, 92 * 1024, 1048575, 1048576, 1.26 * 1048576, 142 * 1048576].map(sizeText),
  ).toEqual(['1 KB', '1 KB', '2 KB', '92 KB', '1024 KB', '1.0 MB', '1.3 MB', '142.0 MB']);
});
