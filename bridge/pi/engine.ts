// One durable database per conversation. The harness schedules, compacts and aborts its own work.
import { randomUUID } from 'node:crypto';
import { mkdir, lstat, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BACKGROUND_CONTEXT as ctx, type Context } from '@earendil-works/chord/context';
import type { AssistantMessage, ModelThinkingLevel } from '@earendil-works/pi-ai';
import { createModels, type Models } from '@earendil-works/pi-ai/models';
import {
  AssistantEntry,
  ConversationIdle,
  GenerationTask,
  LiveDoc,
  ToolResultEntry,
  UsageDoc,
  hook,
  Harness,
  createRegistry,
  defineExtension,
  defineTool,
  type Conversation,
  type Cursor,
  type HarnessOptions,
  type ModelRef,
  type Submission,
  type ToolExecutionApi,
} from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { EDITOR_TOOL_MS, toolsFor, toolDeadlineMs, type ToolSpec } from '../../src/ai/llm-spec.ts';
import type {
  AISettings,
  ConversationLine,
  LlmEvent,
  PlanLimit,
  ToolOutput,
  LlmStartOptions,
} from '../../src/host/ai.ts';
import { steerAfterTurn, type TurnRequest, type TurnSink, type SteerRequest } from '../runtime.ts';
import { MAX_SECTIONS } from './limits.ts';
import { editFeedback, editRefusal, record } from './music-tools.ts';
import { watchProgress } from './progress.ts';
import { reportReply, textOf } from './reply.ts';
import { sectionTool } from './sections.ts';
import { connectionModels, supportsFastMode, type Connection, type Route } from './providers.ts';
import { requestFailure } from './request-failure.ts';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const database = 'conversation-v1.sqlite';
const noAuth = () =>
  createModels({ authContext: { env: async () => undefined, fileExists: async () => false } });
function missing(e: unknown) {
  return (e as NodeJS.ErrnoException)?.code === 'ENOENT';
}
async function openThread(path: string, options: HarnessOptions, existing: boolean) {
  if (existing) {
    // The storage adapter creates its schema even in a blank or unrelated SQLite file.
    // Check for a saved conversation before giving the adapter write access.
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      if (!db.prepare('SELECT 1 FROM conversations LIMIT 1').get())
        throw Error('Empty conversation.');
    } finally {
      db.close();
    }
  }
  const storage = await openNodeSqliteStorage(path);
  const harness = await Harness.open(storage, options, ctx).catch(async error => {
    await storage.close(ctx);
    throw error;
  });
  try {
    const root = await harness.root(ctx);
    if (existing && !options.readOnly) await root.abort(ctx);
    return { harness, root };
  } catch (error) {
    await harness.close(ctx);
    throw error;
  }
}
/**
 * Whether the conversation's last request was too long for this same model. The next one would
 * bring all of it again and fail again. Another model may have room for it.
 */
async function tooLongFor(model: ModelRef, route: Route, harness: Harness, root: Conversation) {
  const detail = (await harness.snapshot(LiveDoc, root.id, ctx))?.runFailure?.detail;
  if (!detail || requestFailure(detail, route).code !== 'context') return false;
  const last = (await root.agent(ctx)).model;
  return last?.provider === model.provider && last.modelId === model.modelId;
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

// A response can request edits, checks and completion in any order. Only
// wait within this conversation's current round. Checks can run together.
const checks = new Set(['kit_look', 'kit_listen', 'kit_view_picture']);
async function waitForEdits(tool: string, api: ToolExecutionApi, context: Context) {
  const finish = tool === 'kit_finish';
  if (!finish && !checks.has(tool)) return;
  const live = await api.snapshot(LiveDoc, api.conversationId, context);
  const required = live?.tools?.filter(
    t =>
      [
        'kit_apply_ops',
        'kit_write_codebox',
        'kit_import_asset',
        'kit_write_file',
        'kit_bash',
      ].includes(t.name) ||
      (finish && checks.has(t.name)),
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

export type PlanToken = { token: string } | { error: string };
export interface EngineSink extends TurnSink {
  planToken?: (rejected?: string) => Promise<PlanToken>;
}

class Turn {
  rateLimit?: PlanLimit;
  root?: Conversation;
  thread?: string;
  fresh: Extract<LlmEvent, { kind: 'thread' }>['fresh'] = false;
  /** Only a directory created for a new work that has not opened yet. */
  provisional?: string;
  stopped = false;
  readonly calls = new Map<string, (output: ToolOutput) => void>();
  finished?: Promise<void>;
  admitted!: (root?: Conversation) => void;
  readonly ready = new Promise<Conversation | undefined>(resolve => {
    this.admitted = resolve;
  });
  readonly steers: Promise<Submission | undefined>[] = [];
}
export class ConversationEngine {
  private readonly directory: string;
  private readonly models: typeof connectionModels;
  private readonly turns = new Map<string, Turn>();
  private readonly held = new Set<string>();
  constructor(directory: string, models = connectionModels) {
    this.directory = directory;
    this.models = models;
  }

  start(request: TurnRequest, connection: Connection, settings: AISettings, sink: EngineSink) {
    if (this.turns.has(request.id)) throw Error('Request already started.');
    const turn = new Turn();
    this.turns.set(request.id, turn);
    const start = Date.now();
    turn.finished = this.run(request, connection, settings, sink, turn)
      .then(
        () =>
          ({
            kind: 'done',
            status: turn.stopped ? 'interrupted' : 'completed',
            ms: Date.now() - start,
          }) as const,
        error =>
          turn.stopped
            ? ({ kind: 'done', status: 'interrupted', ms: Date.now() - start } as const)
            : ({
                kind: 'done',
                status: 'failed',
                ms: Date.now() - start,
                error: requestFailure(
                  error,
                  connection.route,
                  request.thread && !turn.fresh ? 'going-on' : 'new',
                ),
              } as const),
      )
      .then(async event => {
        turn.admitted(); // Release follow-ups if startup failed or was stopped.
        if (turn.provisional) {
          // No editor can resume this abandoned draft. Keep the provider error
          // actionable even if the filesystem will not release the database.
          await rm(join(this.directory, turn.provisional), {
            recursive: true,
            force: true,
            maxRetries: 3,
          }).catch(() => {});
        }
        this.turns.delete(request.id);
        if (turn.thread) this.held.delete(turn.thread);
        sink.event(turn.rateLimit ? { ...event, rateLimit: turn.rateLimit } : event);
      });
  }

  private async exists(id: string, operation: 'open' | 'forget') {
    if (!uuid.test(id)) return false;
    try {
      return (
        (await lstat(join(this.directory, id))).isDirectory() &&
        (await lstat(join(this.directory, id, database))).isFile()
      );
    } catch (e) {
      // Unreadable metadata can start a fresh conversation. A failed
      // deletion must still be reported to the caller.
      if (operation === 'open' || missing(e)) return false;
      throw e;
    }
  }
  private async run(
    request: TurnRequest,
    c: Connection,
    settings: AISettings,
    sink: EngineSink,
    turn: Turn,
  ) {
    if (request.newWork && request.thread) throw Error('A new work needs a new conversation.');
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const registry = createRegistry();
    const announce = () => {
      if (!turn.thread || turn.stopped) return;
      turn.provisional = undefined;
      sink.event({ kind: 'thread', thread: turn.thread, fresh: turn.fresh });
      sink.event({ kind: 'started', turn: request.id });
    };
    const call = (spec: ToolSpec) =>
      defineTool({
        name: spec.name,
        description: spec.description,
        parameters: spec.inputSchema,
        execute: async (args, api, context) => {
          // A recovered tool from an interrupted request must never reach the editor.
          if (!turn.root || turn.stopped) throw Error('Stopped.');
          await waitForEdits(spec.name, api, context);
          if (turn.stopped) throw Error('Stopped.');
          const refusal = spec.name === 'kit_apply_ops' ? editRefusal(args) : undefined;
          if (refusal) throw Error(editFeedback(refusal));
          const key = randomUUID();
          const output = await new Promise<ToolOutput>((resolve, reject) => {
            const timeout = toolDeadlineMs(spec.name, args, EDITOR_TOOL_MS);
            const deadline = Date.now() + timeout;
            const timer = setTimeout(() => {
              turn.calls.delete(key);
              reject(Error('The editor did not answer.'));
            }, timeout);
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
              deadline,
            );
          });
          if (!output.success) throw Error(output.text);
          return {
            output: contentOf({
              text: output.text,
              images: output.imageDataUrl ? [output.imageDataUrl] : undefined,
            }),
          };
        },
      });
    const tools = toolsFor({ workspace: request.workspace, subAgents: MAX_SECTIONS }).map(call);
    const music = [...tools, sectionTool(sink, () => !turn.root || turn.stopped)];
    const selected = c.catalog.find(m => m.id === settings.model);
    const tier =
      selected && supportsFastMode(c.route, selected)
        ? settings.speed === 'fast'
          ? 'fast'
          : c.route === 'openai'
            ? 'default'
            : undefined
        : undefined;
    // Anthropic reads a page only through web fetch. Its model list reports web search but not
    // web fetch, which every model supports, so both follow webSearch. The basic versions run no
    // code on Anthropic's side; a newer one can stop with pause_turn, which Pi takes as the end.
    const web =
      c.route === 'anthropic'
        ? [
            { type: 'web_search_20250305', name: 'web_search', max_uses: 3 },
            { type: 'web_fetch_20250910', name: 'web_fetch', max_uses: 5 },
          ]
        : [{ type: 'web_search' }];
    const credentials = new Set(c.credential ? [c.credential] : []);
    function redact(message: AssistantMessage) {
      if (message.errorMessage)
        for (const credential of credentials)
          message.errorMessage = message.errorMessage.replaceAll(credential, '[redacted]');
      return message;
    }
    const planToken = sink.planToken;
    const access =
      planToken &&
      (async (rejected?: string) => {
        const result = await planToken(rejected);
        if ('error' in result) throw Error(result.error);
        credentials.add(result.token);
        return result.token;
      });
    registry.install(
      defineExtension({
        name: 'den-kit',
        tools: music,
        hooks: [
          hook(GenerationTask, {
            beforeProviderRequest: ({ payload }) => {
              if ((!selected?.webSearch && !tier) || !record(payload)) return;
              return {
                payload: {
                  ...payload,
                  ...(tier ? { service_tier: tier } : {}),
                  ...(selected?.webSearch
                    ? { tools: [...(Array.isArray(payload.tools) ? payload.tools : []), ...web] }
                    : {}),
                },
              };
            },
            afterResponse: message => {
              // A provider may echo a rejected key. Remove it before Pi records the error.
              redact(message);
              // Pi can retry a failed or partial stream. Open a new work only on a
              // successful response, before the first tool can read or edit the work.
              if (turn.provisional && ['stop', 'length', 'toolUse'].includes(message.stopReason))
                announce();
            },
          }),
        ],
      }),
    );
    const { models, provider } = this.models(
      c,
      limit => {
        turn.rateLimit = limit;
      },
      access,
    );
    // Pi summarizes outside the generation hook and also records those errors.
    const complete = models.completeSimple.bind(models);
    models.completeSimple = async (...args) => redact(await complete(...args));
    // Withhold providers during recovery, including when aborting a crashed turn.
    let active = noAuth() as Models;
    const options = { models: () => active, registry, identity: { attribution: null } };
    const resume = request.thread && (await this.exists(request.thread, 'open'));
    let id = resume ? request.thread! : randomUUID();
    if (this.held.has(id)) throw Error('Conversation is busy.');
    this.held.add(id);
    turn.thread = id;
    let opened;
    if (resume) {
      try {
        opened = await openThread(join(this.directory, id, database), options, true);
      } catch {
        // Only opening an old conversation can fall back. Never repeat a model request or edit.
        if (turn.stopped) return;
        this.held.delete(id);
        id = randomUUID();
        this.held.add(id);
        turn.thread = id;
      }
    }
    if (!opened) {
      await mkdir(join(this.directory, id), { mode: 0o700 });
      if (request.newWork) turn.provisional = id;
      if (request.thread) turn.fresh = 'unopened';
      opened = await openThread(join(this.directory, id, database), options, false);
    }
    const { harness, root } = opened;
    let unwatch: (() => Promise<void>) | undefined;
    try {
      turn.root = root;
      if (turn.stopped) return;
      active = models;
      const model = { provider, modelId: settings.model };
      if (await tooLongFor(model, c.route, harness, root)) {
        // What was said stays in the conversation's history. Only the model starts without it.
        await root.reset(undefined, ctx);
        turn.fresh = 'too-long';
      }
      await root.configure(
        {
          model,
          // null clears the persisted override when the user chooses the model default.
          thinkingLevel: (settings.effort as ModelThinkingLevel) || null,
          instructions: request.instructions,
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
      if (!request.newWork) announce();
      const usedBefore = await harness.snapshot(UsageDoc, root.id, ctx);
      unwatch = await watchProgress(root, sink);
      if (turn.stopped) return;
      const sub = await root.submit(
        { type: 'input', content: contentOf(request), requestId: request.id },
        ctx,
      );
      turn.admitted(root);
      if (turn.stopped) await root.abort(ctx);
      let settled = await sub.wait(ctx);
      // A steer at a final-answer boundary can start another Pi run. Keep the same editor
      // request and Undo group open until the last admitted input has an answer. A run that
      // fails ends the request: Pi leaves the steers behind it queued, with no answer to wait
      // for, and openThread withdraws them before the next request.
      for (const pending of turn.steers) {
        const follow = await pending;
        if (follow && !turn.stopped && settled.status === 'done') settled = await follow.wait(ctx);
      }
      if (turn.stopped) return;
      if (settled.type !== 'input' || settled.status !== 'done')
        throw Error(typeof settled.detail === 'string' ? settled.detail : 'Model request failed.');
      const { answer } = settled;
      const line = await root.commit(tx => tx.entry(AssistantEntry, answer), ctx);
      reportReply(
        sink,
        line,
        await harness.snapshot(UsageDoc, root.id, ctx),
        selected?.contextWindow ?? null,
        undefined,
        usedBefore,
      );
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
    if (!turn || turn.stopped) return steerAfterTurn(sink);
    const pending = turn.ready.then(root => {
      if (!root || turn.stopped) throw Error('The request could not take this follow-up.');
      return root.submit(
        {
          type: 'input',
          content: contentOf(request),
          requestId: request.id,
          whenBusy: 'steer',
          whenIdle: 'reject',
        },
        ctx,
      );
    });
    turn.steers.push(pending.catch(() => undefined));
    try {
      await pending;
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
    if (!(await this.exists(id, 'open'))) return null;
    const opened = await openThread(
      join(this.directory, id, database),
      { models: noAuth(), registry: createRegistry(), readOnly: true },
      true,
    ).catch(() => null);
    if (!opened) return null;
    const { harness, root } = opened;
    try {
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
    if (!(await this.exists(id, 'forget'))) return;
    if (this.held.has(id)) throw Error('Conversation is busy.');
    this.held.add(id);
    try {
      await rm(join(this.directory, id), { recursive: true });
    } finally {
      this.held.delete(id);
    }
  }
}
