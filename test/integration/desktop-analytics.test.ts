// The desktop app's usage records on the wire (desktop/usage/sender.ts, desktop/analytics.ts),
// to a local server standing in for the receiver: one JSON POST for a launch's records with
// only den-kit's own headers, no redirect followed, the records kept while the receiver cannot
// be reached, and the request to forget an install.
import { mkdtempSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { DesktopAnalytics } from '../../desktop/analytics.ts';
import { postJson } from '../../desktop/usage/sender.ts';
import { batchProblem, type UsageRecord } from '../../src/host/usage-batch.ts';

const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise(r => s.close(r));
});
async function serve(
  reply: (
    req: IncomingMessage,
    body: string,
  ) => { status: number; headers?: Record<string, string> },
) {
  const seen: Array<{
    method: string;
    url: string;
    headers: IncomingMessage['headers'];
    body: string;
  }> = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => (body += chunk));
    req.on('end', () => {
      seen.push({ method: req.method!, url: req.url!, headers: req.headers, body });
      const r = reply(req, body);
      res.writeHead(r.status, r.headers).end();
    });
  });
  servers.push(server);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  return { seen, origin: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
}
async function until(done: () => boolean) {
  for (let tries = 0; !done() && tries < 500; tries++) await new Promise(r => setTimeout(r, 10));
  expect(done()).toBe(true);
}

const RUN = '0b7d8a52-33f4-4e0b-9c44-1f1f6f0f2a10';
const record = (seq: number, more: Partial<UsageRecord> = {}): UsageRecord => ({
  seq,
  name: 'edit',
  at: '2026-12-01T10:23:00.000Z',
  props: {},
  ...more,
});

describe('usage records on the wire', () => {
  it('posts JSON with no cookies and no headers that tell about the person', async () => {
    const receiver = await serve(() => ({ status: 204 }));
    expect(
      await postJson(`${receiver.origin}/v1/batch`, '{"records":[]}', AbortSignal.timeout(5000)),
    ).toEqual({ status: 204, retryAfterMs: undefined });
    const [request] = receiver.seen;
    expect(request).toMatchObject({ method: 'POST', url: '/v1/batch', body: '{"records":[]}' });
    expect(request!.headers['content-type']).toBe('application/json');
    expect(request!.headers['user-agent']).toBe('den-kit');
    expect(request!.headers.cookie).toBeUndefined();
    expect(request!.headers.referer).toBeUndefined();
  });

  it('reads how long the receiver asks to wait', async () => {
    const receiver = await serve(() => ({ status: 429, headers: { 'retry-after': '120' } }));
    expect(
      await postJson(`${receiver.origin}/v1/batch`, '{"records":[]}', AbortSignal.timeout(5000)),
    ).toEqual({ status: 429, retryAfterMs: 120_000 });
  });

  it('does not follow a redirect', async () => {
    const elsewhere = await serve(() => ({ status: 204 }));
    const receiver = await serve(() => ({
      status: 307,
      headers: { location: `${elsewhere.origin}/collect` },
    }));
    await expect(
      postJson(`${receiver.origin}/v1/batch`, '{"records":[]}', AbortSignal.timeout(5000)),
    ).rejects.toThrow();
    expect(elsewhere.seen).toEqual([]);
  });

  it('sends what waits before quitting, keeps it while the receiver cannot be reached, and asks to forget', async () => {
    const receiver = await serve(() => ({ status: 204 }));
    const directory = mkdtempSync(join(tmpdir(), 'den-kit-analytics-'));
    const built = 'https://usage.example.com/v1';
    let target = `${receiver.origin}/v1`;
    const options = {
      directory,
      usageUrl: built,
      contact: 'privacy@example.com',
      version: '1.0.0',
      os: 'macOS 26.2',
      arch: 'arm64',
      // The build's https address stands for the local server here.
      post: (url: string, body: string, signal: AbortSignal) =>
        postJson(url.replace(built, target), body, signal),
    };
    const analytics = new DesktopAnalytics(options);
    analytics.choose({ usage: true });
    const install = analytics.installId();
    analytics.record(RUN, record(0));
    analytics.record(RUN, record(1, { name: 'ai.request' }), true);
    await analytics.flush(5000);
    expect(receiver.seen.map(r => r.url)).toEqual(['/v1/batch']);
    const batch = JSON.parse(receiver.seen[0]!.body);
    expect(batchProblem(batch)).toBeNull();
    expect(batch).toMatchObject({
      install,
      run: RUN,
      app: { version: '1.0.0', os: 'macOS 26.2', arch: 'arm64', host: 'desktop' },
      // What began and did not end goes as it is when den-kit closes.
      records: [record(0), record(1, { name: 'ai.request' })],
    });

    target = 'http://127.0.0.1:9/v1'; // nothing listens there
    analytics.record(RUN, record(2));
    await analytics.flush(5000);
    analytics.dispose();
    target = `${receiver.origin}/v1`;
    const next = new DesktopAnalytics(options);
    await next.flush(5000);
    expect(receiver.seen.map(r => r.url)).toEqual(['/v1/batch', '/v1/batch']);
    expect(JSON.parse(receiver.seen[1]!.body)).toMatchObject({
      install,
      run: RUN,
      records: [record(2)],
    });

    next.choose({ usage: false });
    await until(() => receiver.seen.length === 3);
    expect(receiver.seen[2]).toMatchObject({
      method: 'POST',
      url: '/v1/forget',
      body: JSON.stringify({ v: 1, install }),
    });
    next.dispose();
  });
});
