// Launch the freshly built desktop app from staging with a dedicated recording profile.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const electron = createRequire(import.meta.url)('electron') as string;
const profile = resolve(
  process.env.KIT_DESKTOP_USER_DATA ||
    (process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Application Support', 'den-kit-timing')
      : join(homedir(), '.den-kit-timing')),
);
console.info('Recording folder:', join(profile, 'logs', 'ai-timing'));
const revision =
  spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout?.trim() ?? '';
const child = spawnSync(electron, [join(root, '.desktop-build', 'app')], {
  cwd: root,
  stdio: 'inherit',
  env: {
    ...process.env,
    KIT_AI_TIMING_REVISION: revision,
    KIT_AI_TIMING: '1',
    KIT_DESKTOP_USER_DATA: profile,
    KIT_DESKTOP_CHECK_PORT: process.env.KIT_DESKTOP_CHECK_PORT || '5299',
  },
});
if (child.error) throw child.error;
process.exitCode = child.status ?? 1;
