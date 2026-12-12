// The deep check uses the development host's connection and model selection.
// No editor or project is attached. Only synthetic read results go to the model.
import { randomBytes, randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import type { AgentRuntime } from '../bridge/runtime.ts';
import { developmentAI, developmentData } from '../web/ai.ts';

type Report = (
  status: 'PASS' | 'WARN' | 'FAIL' | 'SKIP',
  name: string,
  detail: string,
  fix?: string,
) => void;

export async function checkDevelopmentAI(env: NodeJS.ProcessEnv, report: Report) {
  const dir = await mkdtemp(join(tmpdir(), 'den-kit-doctor-'));
  try {
    // Keep diagnostics out of saved conversations without changing the selected model.
    await copyFile(join(developmentData(), 'models.json'), join(dir, 'models.json')).catch(e => {
      if (e.code !== 'ENOENT') throw e;
    });
    const runtime = await developmentAI(env, dir);
    try {
      await checkAI(runtime, report);
    } finally {
      await runtime.stop();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A one-colour PNG (the picture check). */
function solidPng([r, g, b]: [number, number, number], size = 32): string {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 2; // 8-bit RGB
  const row = Buffer.alloc(1 + size * 3);
  for (let i = 0; i < size; i++) row.set([r, g, b], 1 + i * 3);
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: size }, () => row)))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

export async function checkAI(runtime: AgentRuntime, report: Report, timeoutMs = 120_000) {
  const status = runtime.status;
  if (status.state !== 'ok') {
    report(
      'FAIL',
      'AI connection',
      'No model available.',
      'Set KIT_AI_ROUTE and, for an API route, KIT_AI_API_KEY. Check that a model with tools is available.',
    );
    return;
  }

  const images = status.capabilities.images;
  const id = randomUUID();
  const lead = randomBytes(6).toString('hex');
  const helper = randomBytes(6).toString('hex');
  const started = new Set<string>();
  const completed = new Set<string>();
  const readers = new Set<string>();
  let read = false;
  let steered = false;
  let thread = '';
  let answer = '';
  let tokens = 0;
  const text = [
    'Run a read-only connection check. First call kit_get_patch once and keep its code.',
    'Then call den_kit_section once. Name it Bass and give it this task exactly:',
    '"Read the bass with kit_get_patch once and reply with the code in the result. Do not delegate."',
    'Reply with your code and the Bass code exactly as returned.',
    images ? 'Also name the solid color in each picture, in order, including the follow-up.' : '',
  ].join(' ');

  const ok = await new Promise<boolean>(resolve => {
    const timer = setTimeout(() => {
      resolve(false);
      runtime.stopTurn(id);
    }, timeoutMs);
    const finish = (success: boolean) => {
      clearTimeout(timer);
      resolve(success);
    };
    try {
      runtime.startTurn(
        {
          id,
          instructions: 'Use only the tools requested. Do not make changes or search the web.',
          workspace: true,
          text,
          images: images ? [solidPng([255, 0, 0])] : undefined,
        },
        {
          event(event, agent) {
            if (event.kind === 'agent') {
              if (event.state === 'started') started.add(event.agent);
              else if (event.status === 'completed') completed.add(event.agent);
            }
            if (agent) return;
            if (event.kind === 'thread') thread = event.thread;
            if (event.kind === 'message') answer = event.text.toLowerCase();
            if (event.kind === 'usage') tokens = event.total.total;
            if (event.kind === 'done') finish(event.status === 'completed');
          },
          call(key, tool, _args, agent) {
            if (tool !== 'kit_get_patch') {
              runtime.toolResult(id, key, {
                success: false,
                text: 'Only kit_get_patch is available in this check.',
              });
              return;
            }
            const reply = () =>
              runtime.toolResult(id, key, {
                success: true,
                text: 'Synthetic bass. Code=' + (agent ? helper : lead),
              });
            if (agent) readers.add(agent);
            if (!agent && !read && images) {
              // Hold the first read open until the runtime has accepted the second picture.
              read = true;
              runtime.steer(
                {
                  id: randomUUID(),
                  target: id,
                  text: 'Here is the second picture. Include both colors after the two codes.',
                  images: [solidPng([0, 0, 255])],
                },
                {
                  event(event) {
                    if (event.kind !== 'steered' && event.kind !== 'done') return;
                    steered = event.kind === 'steered';
                    reply();
                  },
                  call() {},
                },
              );
              return;
            }
            if (!agent) read = true;
            reply();
          },
        },
      );
    } catch {
      finish(false);
    }
  });
  if (!ok) {
    report(
      'FAIL',
      'AI connection',
      'The diagnostic request did not complete.',
      'Check the development connection, model and usage limits.',
    );
    return;
  }
  report('PASS', 'AI connection', 'The selected model replied.');
  const check = (pass: boolean, name: string, yes: string, no: string) =>
    report(
      pass ? 'PASS' : 'FAIL',
      name,
      pass ? yes : no,
      pass ? undefined : 'Check the selected model and retry the diagnostic.',
    );
  check(
    read && answer.includes(lead),
    'AI tools',
    'The model read the synthetic patch.',
    'The patch code was missing.',
  );
  check(
    [...readers].some(a => started.has(a) && completed.has(a)) && answer.includes(helper),
    'AI delegation',
    'A section read the patch and returned its own code.',
    'No completed section returned its patch code.',
  );
  if (images) {
    check(
      steered && /\bred\b[\s\S]*\bblue\b/.test(answer),
      'AI images',
      'Both pictures were identified in order.',
      'The initial or follow-up picture was not identified.',
    );
  } else {
    report('SKIP', 'AI images', 'The selected model does not accept images.');
  }
  report(
    tokens > 0 ? 'PASS' : 'WARN',
    'AI usage',
    tokens > 0 ? 'The runtime reported token usage.' : 'No token count was reported.',
  );
  const lines = thread && (await runtime.conversation(thread).catch(() => null));
  check(
    !!lines &&
      lines.some(l => l.who === 'person' && l.text === text) &&
      lines.some(l => l.who === 'ai' && l.text.toLowerCase() === answer),
    'AI history',
    'Read back the diagnostic conversation.',
    'Could not read back the request and reply.',
  );
}
