// `vp run dev`: the local AI bridge (127.0.0.1:5181) and the Vite dev server
// for the editor (127.0.0.1:5180), in one process. The bridge starts first and the
// page reads its per-launch token from the bridge (GET /__kit/token through Vite).
import { createServer } from 'vite';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { loadEnvFile, maskSecret } from '../bridge/env.ts';
import { createBridge } from '../bridge/server.ts';
import { Telemetry } from '../bridge/telemetry.ts';
import { CodexClient } from '../bridge/codex/client.ts';
import { SandboxServer } from '../desktop/sandbox.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
loadEnvFile(join(root, '.env'));
const port = Number(process.env.KIT_PORT ?? 5180);
const bridgePort = Number(process.env.KIT_BRIDGE_PORT ?? 5181);

const telemetry = new Telemetry(join(root, '.logs'));
/** The development host's sandbox: a browser cannot add the secret header, and its contents stay in the page. */
const devSandbox = () =>
  new SandboxServer({
    port: 0,
    requireSecret: false,
    content: () => null,
    refused: () => undefined,
  });
// The LLM path: the pinned Codex app-server (KIT_CODEX=off to run without it).
const codex =
  process.env.KIT_CODEX === 'off'
    ? undefined
    : new CodexClient({
        kitRoot: root,
        model: process.env.KIT_CODEX_MODEL,
        effort: process.env.KIT_CODEX_EFFORT,
        speed: process.env.KIT_CODEX_SPEED,
        telemetry,
        log: line => console.log(`  [bridge] ${line}`),
      });

let bridge;
try {
  bridge = await createBridge({
    port: bridgePort,
    token: randomBytes(24).toString('base64url'),
    origins: [`http://127.0.0.1:${port}`],
    telemetry,
    codex,
    // The works' code parts load from the bridge's port under each work's own host name.
    sandbox: devSandbox(),
    sandboxControl: true,
    // Settings in the page chooses the model, effort and speed until dev stops; each start uses .env.
    settingsControl: {
      note: 'A choice here lasts until `vp run dev` stops. To keep it, set KIT_CODEX_MODEL, KIT_CODEX_EFFORT or KIT_CODEX_SPEED in .env.',
    },
    log: line => console.log(`  [bridge] ${line}`),
  });
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(
    /EADDRINUSE/.test(message)
      ? `Bridge port ${bridgePort} is busy (another dev?). Stop it or run with KIT_BRIDGE_PORT=5191 vp run dev.`
      : `Could not start the AI bridge: ${message}`,
  );
  process.exit(1);
}
process.env.KIT_BRIDGE_TOKEN = bridge.token;
process.env.KIT_BRIDGE_PORT = String(bridge.port);

try {
  const server = await createServer({
    root,
    configFile: `${root}/vite.config.ts`,
    server: { port, strictPort: true, host: '127.0.0.1' },
  });
  await server.listen();
  console.log(
    `\n  den-kit  →  ${server.resolvedUrls?.local[0] ?? `http://127.0.0.1:${port}/`}\n  (Chrome recommended; audio must run at 48 kHz)`,
  );
  console.log(`  AI bridge → 127.0.0.1:${bridge.port}  ·  logs .logs`);
  // The pod boots in the page (BrowserPod runs in the browser tab); its key goes to the page.
  console.log(
    `  Pod → ${process.env.BROWSERPOD_API_KEY ? `BrowserPod, key ${maskSecret(process.env.BROWSERPOD_API_KEY)} (starts in the page when a work needs it)` : 'off (put BROWSERPOD_API_KEY in .env to give the AI a pod: bash, git, Node, npm)'}`,
  );
  if (process.env.KIT_HOST_AUDIO)
    console.log(
      `  Host audio → ${process.env.KIT_HOST_AUDIO} (the sound runs inside this module's audio)`,
    );
  if (codex) {
    // Start Codex after the editor is up; its state shows in the editor (and here).
    let last = '';
    codex.onStatus(s => {
      const { effort, speed } = codex.choice;
      const line =
        s.state === 'ok'
          ? `LLM ready: ${s.model ?? 'Codex'}${s.plan ? ` (ChatGPT ${s.plan})` : ''} · effort ${effort} · speed ${speed}`
          : s.state === 'login'
            ? `LLM: Codex is not signed in → ${s.fix ?? ''}`
            : s.state === 'error'
              ? `LLM error: ${s.detail ?? ''}${s.fix ? ` → ${s.fix}` : ''}`
              : '';
      if (line && line !== last) {
        last = line;
        console.log(`  [bridge] ${line}`);
      }
    });
    void codex.start();
  } else console.log('  LLM off (KIT_CODEX=off)');
  console.log('');
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await Promise.allSettled([server.close(), bridge.close()]);
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
} catch (error) {
  await bridge.close();
  const message = error instanceof Error ? error.message : String(error);
  console.error(
    /EADDRINUSE|already in use/i.test(message)
      ? `Port ${port} is busy. Stop the other process or run with KIT_PORT=5190 vp run dev.`
      : message,
  );
  process.exit(1);
}
