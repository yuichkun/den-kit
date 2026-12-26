// The Electron test page publishes two copies of the fixture with different grants.
import { workSandbox } from '../../sandbox/page.ts';
import { framePolicy } from '../../src/host/part-frame.ts';
import { desktopStorage } from '../../desktop/page/storage.ts';
import type { Sandbox } from '../../src/host/index.ts';

const shell = window.denKitShell!;
const build = (window as unknown as { build: Parameters<Sandbox['open']>[1]['build'] }).build;
const sandbox = workSandbox(
  label => `http://${label}.localhost:${location.port}`,
  desktopStorage(shell),
  shell.workPermissions,
);
const refused: Array<{ work: string; blocked: string }> = [];
const results: Record<string, unknown> = {};
Object.assign(window, { results, refused, sandbox, rebuild });
sandbox.onRefused(r => refused.push(r));
const query = new URLSearchParams(location.search);
async function show(work: string, files: typeof build) {
  document.getElementById(work)?.remove();
  const allowed = work === 'allowed';
  await sandbox.open(work, {
    build: files,
    origins: allowed ? [`https://allowed.test:${query.get('record')}`] : [],
    devices: allowed ? ['camera'] : ['microphone', 'midi'],
    files: allowed ? { 'assets/kick.wav': { hash: 'kick', type: 'audio/wav' } } : {},
  });
  const frame = document.createElement('iframe');
  const origin = sandbox.origin(work);
  frame.id = work;
  // Both frames can ask for the camera. The window must still enforce each work's grant.
  frame.allow = allowed ? "camera 'src'" : "microphone 'src'; camera 'src'; midi 'src'";
  frame.sandbox.add('allow-scripts', 'allow-same-origin');
  frame.setAttribute('csp', framePolicy(origin));
  const url = new URL('/part.html', origin);
  url.search = query.toString();
  url.searchParams.set('work', work);
  url.searchParams.set('asset', sandbox.fileUrl(work, 'assets/kick.wav')!);
  frame.src = url.href;
  addEventListener('message', event => {
    if (
      event.source === frame.contentWindow &&
      event.origin === origin &&
      event.data?.work === work
    )
      results[work] = event.data;
  });
  document.body.appendChild(frame);
}

// A video of the window, asked for by the page itself after a click, as a recording asks.
const video = document.createElement('button');
video.id = 'own-video';
video.textContent = 'Video of the window';
video.onclick = async () => {
  (window as unknown as { ownVideo: string }).ownVideo = await navigator.mediaDevices
    .getDisplayMedia({ video: true, audio: false })
    .then(
      stream => {
        const surface = stream.getVideoTracks()[0]?.getSettings().displaySurface;
        stream.getTracks().forEach(track => track.stop());
        return surface ?? 'no track';
      },
      error => `refused: ${error.name}`,
    );
};
document.body.append(video);

async function rebuild() {
  await show('allowed', { ...build, 'part.html': { hash: 'changed', type: 'text/html' } });
}

await show('allowed', build);
await show('devices', build);
