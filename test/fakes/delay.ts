// A loopback Ollama fixture for the installed app. Only the external provider
// is scripted. Model discovery, Pi, storage and the editor still run in the app.
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { codeRequests, delayPrompt, screenPrompt, repairPrompt } from './code-requests.ts';

const model = 'den-kit-delay-test';
type Content = string | { type: string; text?: string }[];
type Input =
  | { role: string; content: Content }
  | { type: 'function_call' }
  | { type: 'function_call_output'; output: Content };
function text(content: Content) {
  return typeof content === 'string' ? content : content.map(c => c.text ?? '').join('\n');
}

function reply(input: Input[], tools: { name: string }[]) {
  const index = input.findLastIndex(
    m =>
      'role' in m &&
      m.role === 'user' &&
      [delayPrompt, screenPrompt, repairPrompt].some(prompt => text(m.content).endsWith(prompt)),
  );
  const request = input[index];
  if (!request || !('role' in request)) return 'Unknown request.';
  const steps = codeRequests.get(text(request.content).split('\n').at(-1)!)!;
  const results = input.slice(index + 1).filter(m => 'output' in m);
  const expected = steps[results.length - 1]?.expect;
  if (expected && !expected.test(text(results.at(-1)!.output)))
    return 'Unexpected tool result: ' + text(results.at(-1)!.output).slice(-800);
  const next = steps[results.length];
  if (!next) return 'Done.';
  if (!tools.some(t => t.name === next.name)) return 'Missing ' + next.name;
  return {
    type: 'function_call',
    id: 'fc_' + randomUUID(),
    call_id: randomUUID(),
    name: next.name,
    arguments: JSON.stringify(next.args),
  };
}

export async function startDelayModel() {
  const server = createServer(async (request, response) => {
    try {
      response.setHeader('Content-Type', 'application/json');
      if (request.url === '/api/version')
        return response.end(JSON.stringify({ version: '0.40.22' }));
      if (request.url === '/api/tags')
        return response.end(JSON.stringify({ models: [{ name: model }] }));
      if (request.url === '/api/ps')
        return response.end(JSON.stringify({ models: [{ name: model, context_length: 131072 }] }));
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (body.model !== model) return response.writeHead(404).end();
      if (request.url === '/api/show')
        return response.end(
          JSON.stringify({
            capabilities: ['tools'],
            model_info: { 'general.architecture': 'test', 'test.context_length': 131072 },
          }),
        );
      if (request.url === '/api/chat')
        return response.end(JSON.stringify({ model, done: true, done_reason: 'load' }));
      if (request.url !== '/v1/responses') return response.writeHead(404).end();
      const answer = reply(body.input, body.tools);
      const item =
        typeof answer === 'string'
          ? {
              type: 'message',
              id: 'msg_' + randomUUID(),
              role: 'assistant',
              content: [{ type: 'output_text', text: answer }],
            }
          : answer;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const send = (event: object) => response.write('data: ' + JSON.stringify(event) + '\n\n');
      send({ type: 'response.output_item.added', output_index: 0, item });
      send({ type: 'response.output_item.done', output_index: 0, item });
      send({
        type: 'response.completed',
        response: { id: 'resp_' + randomUUID(), model, status: 'completed', output: [item] },
      });
      response.end();
    } catch {
      response.writeHead(400).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(11434, '127.0.0.1', resolve);
  });
  return {
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close(error => (error ? reject(error) : resolve())),
      ),
  };
}
