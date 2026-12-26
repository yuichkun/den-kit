// A loopback Ollama fixture for the installed app. Only the external provider
// is scripted. Model discovery, Pi, storage and the editor still run in the app.
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { codeRequests, delayPrompt, screenPrompt, repairPrompt } from './code-requests.ts';

const model = 'den-kit-delay-test';
type Message = {
  role: string;
  content: string | { type: string; text?: string; image_url?: { url: string } }[];
};
function text(m: Message) {
  return typeof m.content === 'string' ? m.content : m.content.map(c => c.text ?? '').join('\n');
}

function reply(messages: Message[], tools: { function: { name: string } }[]) {
  const index = messages.findLastIndex(
    m =>
      m.role === 'user' &&
      [delayPrompt, screenPrompt, repairPrompt].some(prompt => text(m).endsWith(prompt)),
  );
  if (index === -1) return { content: 'Unknown request.' };
  const steps = codeRequests.get(text(messages[index]!).split('\n').at(-1)!)!;
  const results = messages.slice(index + 1).filter(m => m.role === 'tool');
  const expected = steps[results.length - 1]?.expect;
  if (expected && !expected.test(text(results.at(-1)!)))
    return { content: 'Unexpected tool result: ' + text(results.at(-1)!).slice(-800) };
  const next = steps[results.length];
  if (!next) return { content: 'Done.' };
  if (!tools.some(t => t.function.name === next.name)) return { content: 'Missing ' + next.name };
  return toolCall(next.name, next.args);
}

export function toolCall(name: string, args: object = {}) {
  return {
    tool_calls: [
      {
        index: 0,
        id: randomUUID(),
        type: 'function',
        function: { name, arguments: JSON.stringify(args) },
      },
    ],
  };
}

export function startDelayModel() {
  return startLocalModel(reply);
}

type Answer = ReturnType<typeof reply>;
export async function startLocalModel(
  respond: (...args: Parameters<typeof reply>) => Answer | Promise<Answer>,
  vision = false,
) {
  const server = createServer(async (request, response) => {
    try {
      response.setHeader('Content-Type', 'application/json');
      if (request.url === '/api/tags')
        return response.end(JSON.stringify({ models: [{ name: model }] }));
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (body.model !== model) return response.writeHead(404).end();
      if (request.url === '/api/show')
        return response.end(
          JSON.stringify({
            capabilities: vision ? ['tools', 'vision'] : ['tools'],
            model_info: { 'general.architecture': 'test', 'test.context_length': 131072 },
          }),
        );
      if (request.url !== '/v1/chat/completions') return response.writeHead(404).end();
      const answer = await respond(body.messages, body.tools);
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const id = randomUUID();
      const chunk = (delta: object, finish_reason: string | null) =>
        response.write(
          'data: ' +
            JSON.stringify({
              id,
              object: 'chat.completion.chunk',
              model,
              created: Math.floor(Date.now() / 1000),
              choices: [{ index: 0, delta, finish_reason }],
            }) +
            '\n\n',
        );
      chunk({ role: 'assistant', ...answer }, null);
      chunk({}, 'tool_calls' in answer ? 'tool_calls' : 'stop');
      response.end('data: [DONE]\n\n');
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
