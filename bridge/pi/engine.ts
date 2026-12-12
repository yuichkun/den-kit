// One durable database per conversation. The harness schedules, compacts and aborts its own work.
import { observeModelRequests } from './model-timing.ts';
import { randomUUID } from 'node:crypto';
import { mkdir, lstat, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT as ctx, type Context } from '@earendil-works/chord/context';
import { createModels, type Models } from '@earendil-works/pi-ai/models';
import {
  AssistantEntry,
  ConversationIdle,
  GenerationTask,
  LiveDoc,
  ToolResultEntry,
  hook,
  Harness,
  createRegistry,
  defineExtension,
  defineTool,
  type Conversation,
  type Cursor,
  type EntryRecord,
  type ToolExecutionApi,
} from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { toolDeadlineMs, type ToolSpec } from '../../src/ai/llm-spec.ts';
import type {
  AISettings,
  ConversationLine,
  LlmEvent,
  ToolOutput,
  LlmStartOptions,
} from '../../src/host/ai.ts';
import { steerAfterTurn, type TurnRequest, type TurnSink, type SteerRequest } from '../runtime.ts';
import { MAX_SECTIONS } from './limits.ts';
import { musicTools, editFeedback, editRefusal, record } from './music-tools.ts';
import { watchProgress } from './progress.ts';
import { sectionTool } from './sections.ts';
import { connectionModels, supportsFastMode, type Connection } from './providers.ts';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const database = 'conversation-v1.sqlite';
const noAuth = () =>
  createModels({ authContext: { env: async () => undefined, fileExists: async () => false } });
function missing(e: unknown) {
  return (e as NodeJS.ErrnoException)?.code === 'ENOENT';
}
function textOf(record: EntryRecord | undefined) {
  const content = record?.model?.[0]?.content;
  return typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.flatMap(x => (x.type === 'text' ? [x.text] : [])).join('')
      : '';
}
function contentOf(input: LlmStartOptions & { text: string }) {
  const text = input.text;
  const content: Array<
    { type: 'text'; text: string } | { type: 'image'; mimeType: string; data: string }
  > = [];
  if (input.context) content.push({ type: 'text', text: input.context });
  content.push({ type: 'text', text });
  for (const url of input.images ?? []) {
    const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(url);
    if (match) content.push({ type: 'image', mimeType: match[1], data: match[2] });
  }
  return content;
}

// A single response can request edits, both checks and completion in any order.
// Wait only within this conversation's current round. The two checks can run together.
async function waitForEdits(tool: string, api: ToolExecutionApi, context: Context) {
  const finish = tool === 'kit_finish';
  if (!finish && tool !== 'kit_look' && tool !== 'kit_listen') return;
  const live = await api.snapshot(LiveDoc, api.conversationId, context);
  const required = live?.tools?.filter(
    t =>
      t.name === 'kit_apply_ops' || (finish && (t.name === 'kit_look' || t.name === 'kit_listen')),
  );
  if (!required?.length) return;
  for (const slot of required) {
    if (slot.taskId && slot.status !== 'done') await api.waitForTask(slot.taskId, context);
  }
  // Even a refused edit can complete its task. Check the result before reading the live patch.
  const failed = await api.commit(async tx => {
    const slots = (await tx.doc(LiveDoc, api.conversationId)).tools;
    for (const slot of required) {
      const id = slots?.find(t => t.taskId === slot.taskId)?.entry;
      const message = id && (await tx.entry(ToolResultEntry, id))?.model?.[0];
      if (message?.role !== 'toolResult' || message.isError) return slot.name;
    }
  }, context);
  if (failed) throw Error(`Skipped ${tool}. Resolve the ${failed} error first.`);
}

interface Turn {
  root?: Conversation;
  thread?: string;
  stopped: boolean;
  calls: Map<string, (output: ToolOutput) => void>;
  finished?: Promise<void>;
}
export class ConversationEngine {
  private readonly directory: string;
  private readonly models: (c: Connection) => { models: Models; provider: string };
  private readonly turns = new Map<string, Turn>();
  private readonly held = new Set<string>();
  constructor(directory: string, models = connectionModels) {
    this.directory = directory;
    this.models = models;
  }

  start(request: TurnRequest, connection: Connection, settings: AISettings, sink: TurnSink) {
    if (this.turns.has(request.id)) throw Error('Request already started.');
    const turn: Turn = { stopped: false, calls: new Map() };
    this.turns.set(request.id, turn);
    const start = Date.now();
    turn.finished = this.run(request, connection, settings, sink, turn)
      .then(
        () =>
          ({
            kind: 'done',
            status: turn.stopped ? 'interrupted' : 'completed',
            ms: Date.now() - start,
          }) as LlmEvent,
        () =>
          turn.stopped
            ? ({ kind: 'done', status: 'interrupted', ms: Date.now() - start } as const)
            : ({
                kind: 'done',
                status: 'failed',
                ms: Date.now() - start,
                error: {
                  message: 'The request could not finish.',
                  fix: 'Check the connection in Settings and try again.',
                },
              } as const),
      )
      .then(event => {
        this.turns.delete(request.id);
        if (turn.thread) this.held.delete(turn.thread);
        sink.event(event);
      });
  }

  private async exists(id: string) {
    if (!uuid.test(id)) return false;
    try {
      return (
        (await lstat(join(this.directory, id))).isDirectory() &&
        (await lstat(join(this.directory, id, database))).isFile()
      );
    } catch (e) {
      if (missing(e)) return false;
      throw e;
    }
  }
  private async run(
    request: TurnRequest,
    c: Connection,
    settings: AISettings,
    sink: TurnSink,
    turn: Turn,
  ) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const resume = request.thread && (await this.exists(request.thread));
    const id = resume ? request.thread! : randomUUID();
    if (this.held.has(id)) throw Error('Conversation is busy.');
    this.held.add(id);
    turn.thread = id;
    if (!resume) await mkdir(join(this.directory, id), { mode: 0o700 });
    const registry = createRegistry();
    const call = (spec: ToolSpec) =>
      defineTool({
        name: spec.name,
        description: spec.description,
        parameters: spec.inputSchema,
        execute: async (args, api, context) => {
          if (turn.stopped) throw Error('Stopped.');
          await waitForEdits(spec.name, api, context);
          if (turn.stopped) throw Error('Stopped.');
          const refusal = spec.name === 'kit_apply_ops' ? editRefusal(args) : undefined;
          if (refusal) {
            timing?.finish(api.conversationId, api.callId, 'host_rejected', refusal);
            throw Error(editFeedback(refusal));
          }
          const key = randomUUID();
          const output = await new Promise<ToolOutput>((resolve, reject) => {
            const timer = setTimeout(
              () => {
                turn.calls.delete(key);
                timing?.finish(api.conversationId, api.callId, 'editor_timeout');
                reject(Error('The editor did not answer.'));
              },
              toolDeadlineMs(spec.name, args, 30000),
            );
            turn.calls.set(key, result => {
              clearTimeout(timer);
              turn.calls.delete(key);
              resolve(result);
            });
            sink.call(
              key,
              spec.name,
              args,
              api.conversationId === turn.root?.id ? undefined : String(api.conversationId),
            );
          });
          timing?.finish(
            api.conversationId,
            api.callId,
            turn.stopped ? 'interrupted' : output.success ? 'editor_success' : 'editor_rejected',
          );
          if (!output.success) throw Error(output.text);
          return {
            output: contentOf({
              text: output.text,
              images: output.imageDataUrl ? [output.imageDataUrl] : undefined,
            }),
          };
        },
      });
    const tools = musicTools(MAX_SECTIONS).map(call);
    const music = [...tools, sectionTool(sink, () => turn.stopped)];
    const selected = c.catalog.find(m => m.id === settings.model);
    const tier = supportsFastMode(c.route, settings.model)
      ? settings.speed === 'fast'
        ? 'fast'
        : 'default'
      : undefined;
    const search =
      c.route === 'anthropic'
        ? { type: 'web_search_20250305', name: 'web_search', max_uses: 3 }
        : { type: 'web_search' };
    registry.install(
      defineExtension({
        name: 'den-kit',
        tools: music,
        hooks:
          selected?.webSearch || tier
            ? [
                hook(GenerationTask, {
                  beforeProviderRequest: ({ payload }) =>
                    record(payload)
                      ? {
                          payload: {
                            ...payload,
                            ...(tier ? { service_tier: tier } : {}),
                            ...(selected?.webSearch
                              ? {
                                  tools: [
                                    ...(Array.isArray(payload.tools) ? payload.tools : []),
                                    search,
                                  ],
                                }
                              : {}),
                          },
                        }
                      : undefined,
                }),
              ]
            : [],
      }),
    );
    const { models, provider } = this.models(c);
    const timing = sink.modelTiming && observeModelRequests(models, sink.modelTiming);
    if (timing) registry.install(defineExtension({ name: 'den-kit-timing', hooks: timing.hooks }));
    const storage = await openNodeSqliteStorage(join(this.directory, id, database));
    // Withhold providers during recovery, including when aborting a crashed turn.
    let active = noAuth() as Models;
    const harness = await Harness.open(
      storage,
      { models: () => active, registry, identity: { attribution: null } },
      ctx,
    ).catch(async e => {
      await storage.close(ctx);
      throw e;
    });
    let unwatch: (() => Promise<void>) | undefined;
    try {
      const root = await harness.root(ctx);
      turn.root = root;
      if (resume) await root.abort(ctx);
      if (turn.stopped) return;
      active = models;
      await root.configure(
        {
          model: { provider, modelId: settings.model },
          thinkingLevel: (settings.effort as 'low' | 'medium' | 'high') || undefined,
          instructions:
            request.instructions +
            '\nUse the tools declared on this connection. It supports synthesis modules, parts, stacks, cables and control layout. Project files and custom code are managed in the editor.',
          tools: music,
          // Leave room for a reply and retain recent musical decisions on smaller local models.
          compaction: selected
            ? {
                reserveTokens: Math.min(16384, Math.floor(selected.contextWindow / 4)),
                keepRecentTokens: Math.min(20000, Math.floor(selected.contextWindow / 4)),
                backgroundTokens: Math.min(32768, Math.floor(selected.contextWindow / 8)),
              }
            : undefined,
        },
        ctx,
      );
      if (turn.stopped) return;
      sink.event({ kind: 'thread', thread: id, fresh: !!request.thread && !resume });
      sink.event({ kind: 'started', turn: request.id });
      unwatch = await watchProgress(root, sink);
      if (turn.stopped) return;
      const sub = await root.submit(
        { type: 'input', content: contentOf(request), requestId: request.id },
        ctx,
      );
      if (turn.stopped) await root.abort(ctx);
      const settled = await sub.wait(ctx);
      if (turn.stopped) return;
      if (settled.type !== 'input' || settled.status !== 'done')
        throw Error('The model did not answer.');
      const line = await root.commit(tx => tx.entry(AssistantEntry, settled.answer), ctx);
      const text = textOf(line);
      if (text) sink.event({ kind: 'message', text });
      const last = line?.model?.[0];
      if (last?.role === 'assistant') {
        const all = await harness.usage(ctx);
        const totals = { input: 0, cached: 0, output: 0, reasoning: 0, total: 0 };
        for (const u of Object.values(all.models)) {
          totals.input += u.input;
          totals.cached += u.cacheRead;
          totals.output += u.output;
          totals.reasoning += u.reasoning ?? 0;
          totals.total += u.totalTokens;
        }
        const u = last.usage;
        sink.event({
          kind: 'usage',
          total: totals,
          last: {
            input: u.input,
            cached: u.cacheRead,
            output: u.output,
            reasoning: u.reasoning ?? 0,
            total: u.totalTokens,
          },
          window: selected?.contextWindow ?? null,
        });
      }
    } finally {
      await unwatch?.();
      await harness.close(ctx);
    }
  }
  result(id: string, call: string, output: ToolOutput) {
    this.turns.get(id)?.calls.get(call)?.(output);
  }
  async steer(request: SteerRequest, sink: TurnSink) {
    const turn = this.turns.get(request.target);
    if (!turn?.root || turn.stopped) return steerAfterTurn(sink);
    try {
      await turn.root.submit(
        {
          type: 'input',
          content: contentOf(request),
          requestId: request.id,
          whenBusy: 'steer',
          whenIdle: 'reject',
        },
        ctx,
      );
    } catch (error) {
      if (error instanceof ConversationIdle || turn.stopped) return steerAfterTurn(sink);
      throw error;
    }
    sink.event({ kind: 'steered', target: request.target });
  }
  async stop(id: string) {
    const turn = this.turns.get(id);
    if (!turn) return;
    turn.stopped = true;
    const abort = turn.root?.abort(ctx);
    for (const finish of turn.calls.values()) finish({ success: false, text: 'Stopped.' });
    await abort;
    await turn.finished;
  }
  async close() {
    await Promise.all([...this.turns.keys()].map(id => this.stop(id)));
  }
  async conversation(id: string): Promise<ConversationLine[] | null> {
    if (!(await this.exists(id))) return null;
    const storage = await openNodeSqliteStorage(join(this.directory, id, database));
    const harness = await Harness.open(
      storage,
      { models: noAuth(), registry: createRegistry(), readOnly: true },
      ctx,
    ).catch(async e => {
      await storage.close(ctx);
      throw e;
    });
    try {
      const root = await harness.root(ctx);
      const lines: ConversationLine[] = [];
      let cursor: Cursor | undefined;
      do {
        const page = await root.entries({ order: 'ascending' }, 100, cursor, ctx);
        for (const entry of page.items) {
          if (entry.kind !== 'pi.user' && entry.kind !== 'pi.assistant') continue;
          const raw = entry.model?.[0]?.content;
          const text =
            entry.kind === 'pi.user' && Array.isArray(raw)
              ? (raw.filter(block => block.type === 'text').at(-1)?.text ?? '')
              : textOf(entry);
          if (text) lines.push({ who: entry.kind === 'pi.user' ? 'person' : 'ai', text });
        }
        cursor = page.next;
      } while (cursor);
      return lines;
    } finally {
      await harness.close(ctx);
    }
  }
  async forget(id: string) {
    if (!(await this.exists(id))) return;
    if (this.held.has(id)) throw Error('Conversation is busy.');
    this.held.add(id);
    try {
      await rm(join(this.directory, id), { recursive: true });
    } finally {
      this.held.delete(id);
    }
  }
}
