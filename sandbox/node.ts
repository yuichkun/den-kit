// Connect's adapter for the Fetch sandbox. Only loopback development uses it.
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
export function nodeSandbox(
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
