import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vite-plus/test';
import { dataList } from '../../scripts/data-list.ts';

it('leads to a file of the version being built, in the repository package.json names', () => {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const { version, repository } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const [address, file] = dataList(root).split(`/blob/v${version}/`);
  expect(repository.url).toBe(`git+${address}.git`);
  expect(existsSync(join(root, file!))).toBe(true);
});
