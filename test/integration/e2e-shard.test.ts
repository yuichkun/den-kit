// Exercise the CI entry point with tiny files instead of opening Chromium.
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const runner = fileURLToPath(new URL('../../scripts/e2e-shard.ts', import.meta.url));

describe('browser test shards', () => {
  let cwd: string;
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'den-kit-shard-'));
    mkdirSync(join(cwd, 'test/e2e'), { recursive: true });
  });
  afterEach(() => rmSync(cwd, { recursive: true, force: true }));

  function run(shard: string) {
    const result = spawnSync(process.execPath, [runner, shard], { cwd, encoding: 'utf8' });
    if (result.error) throw result.error;
    return result;
  }

  it('runs each test file once, including new files without an estimate', () => {
    const files = ['editor', 'player', 'engine', 'theme', 'new-one', 'new-two'];
    for (const name of files)
      writeFileSync(
        join(cwd, 'test/e2e', name + '.test.ts'),
        `import { appendFileSync } from 'node:fs'; appendFileSync('ran', '${name}\\n');`,
      );
    writeFileSync(join(cwd, 'test/e2e/helper.ts'), 'throw new Error("not a test")');
    for (const shard of ['1/3', '2/3', '3/3']) {
      const { status, stderr, stdout } = run(shard);
      expect(status, stderr + stdout).toBe(0);
    }
    expect(readFileSync(join(cwd, 'ran'), 'utf8').trim().split('\n').sort()).toEqual(files.sort());
  });

  it('rejects malformed, out-of-range and empty shards', () => {
    writeFileSync(join(cwd, 'test/e2e/example.test.ts'), '');
    for (const shard of ['invalid', '0/1', '1/0', '2/1', '1/2']) {
      expect(run(shard).status, shard).toBe(1);
    }
  });

  it('fails the job when a test fails', () => {
    writeFileSync(join(cwd, 'test/e2e/example.test.ts'), 'throw new Error("marker failure")');
    const { status, stdout, stderr } = run('1/1');
    expect(stdout + stderr).toContain('marker failure');
    expect(status).toBe(1);
  });
});
