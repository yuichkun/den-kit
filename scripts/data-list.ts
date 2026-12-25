// Where people read what the version being built sends (docs/usage-data.md): in the repository
// package.json names, at the tag a release of that version gets (RELEASE.md).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function dataList(root: string): string {
  const { version, repository } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  return `${repository.url.replace(/^git\+|\.git$/g, '')}/blob/v${version}/docs/usage-data.md`;
}
