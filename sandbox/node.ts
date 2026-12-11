// Connect's adapter for the Fetch sandbox. Only loopback development uses it.
import { Readable } from 'node:stream';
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
    response.end(Buffer.from(await reply.arrayBuffer()));
  })().catch(() => {
    if (!response.headersSent) response.writeHead(400);
    response.end();
  });
}
