import { expect, it, vi } from 'vite-plus/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCommit, gitEnvironment } from '../../scripts/build-commit.ts';

it('identifies a detached checkout and never claims the enclosing repository for an archive', () => {
  const root = mkdtempSync(join(tmpdir(), 'den-kit-commit-'));
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, env: gitEnvironment(), encoding: 'utf8' }).trim();
  try {
    git('init', '--quiet');
    expect(buildCommit(root)).toBeNull();
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--no-gpg-sign',
      '--quiet',
      '--allow-empty',
      '-m',
      'Test build',
    );
    const sha = git('rev-parse', 'HEAD');
    expect(buildCommit(root)).toBe(sha);
    git('checkout', '--quiet', '--detach', sha);
    vi.stubEnv('GIT_DIR', join(root, 'unrelated'));
    expect(buildCommit(root)).toBe(sha);
    const archive = join(root, 'archive');
    mkdirSync(archive);
    expect(buildCommit(archive)).toBeNull();
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
