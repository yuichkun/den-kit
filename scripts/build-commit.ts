import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

// Git hooks can export paths to a different repository, overriding the working directory.
export function gitEnvironment() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
}

/** Identify this checkout, including a detached HEAD or a linked worktree. A source archive
 * unpacked inside some other repository must not pick up the enclosing project's commit. */
export function buildCommit(root: string): string | null {
  if (!existsSync(join(root, '.git'))) return null;
  const result = spawnSync('git', ['rev-parse', '--verify', 'HEAD'], {
    cwd: root,
    env: gitEnvironment(),
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0) return null;
  const sha = result.stdout.trim();
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha) ? sha : null;
}
