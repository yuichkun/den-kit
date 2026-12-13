// The desktop and Vite loopback servers use the same work handler as the web bundle.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { answerWork, type WorkFiles } from './work.ts';
import { isWorkLabel } from './paths.ts';

export function isLocalWorkHost(host: string, port: string | number) {
  const suffix = '.localhost:' + port;
  return host.endsWith(suffix) && isWorkLabel(host.slice(0, -suffix.length));
}

export function workFiles(directory: string): WorkFiles {
  return {
    async file(path) {
      try {
        return new Response(await readFile(join(directory, path)));
      } catch {
        return null;
      }
    },
  };
}

export function nodeSandbox(files: WorkFiles, request: IncomingMessage, response: ServerResponse) {
  const port = request.socket.localPort!;
  if (!isLocalWorkHost(request.headers.host ?? '', port)) {
    response.writeHead(404).end();
    return;
  }
  const page = 'http://127.0.0.1:' + port;
  nodeFetch(req => answerWork(req, { page }, files), request, response);
}

export function nodeFetch(
  handle: (request: Request) => Promise<Response>,
  request: IncomingMessage,
  response: ServerResponse,
) {
  const init: RequestInit & { duplex?: 'half' } = {
    method: request.method,
    headers: request.headers as HeadersInit,
  };
  if (request.method !== 'HEAD' && request.method !== 'GET') {
    init.body = Readable.toWeb(request) as ReadableStream<Uint8Array>;
    init.duplex = 'half';
  }
  void (async () => {
    const reply = await handle(
      new Request('http://' + request.headers.host + (request.url ?? '/'), init),
    );
    response.writeHead(reply.status, Object.fromEntries(reply.headers));
    if (reply.body)
      await pipeline(
        Readable.fromWeb(reply.body as import('node:stream/web').ReadableStream<Uint8Array>),
        response,
      );
    else response.end();
  })().catch(() => {
    if (!response.headersSent) response.writeHead(400);
    response.end();
  });
}
