import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { packagedApp } from './desktop-paths.ts';
const root = fileURLToPath(new URL('..', import.meta.url));
const app = packagedApp(root);
if (!['darwin', 'win32'].includes(process.platform) || !existsSync(app.executable))
  throw new Error('Build the desktop app first: vp run desktop:package');
// Keep the launcher alive until the app quits.
if (process.platform === 'darwin')
  execFileSync('/usr/bin/open', ['-W', app.app], { stdio: 'inherit' });
else execFileSync(app.executable, { stdio: 'inherit' });
