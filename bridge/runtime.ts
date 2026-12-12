// The bridge gives each request a sink scoped to its page. Runtime adapters
// own their conversations and model access. Credentials stay behind the adapter.
import type {
  AISettingsControl,
  AIWay,
  ConversationLine,
  LlmEvent,
  LlmStartOptions,
  RuntimeStatus,
  ToolOutput,
} from '../src/host/ai.ts';

export interface TurnRequest extends LlmStartOptions {
  id: string;
  text: string;
  instructions: string;
  thread?: string;
  workspace: boolean;
  /** The editor will replace the current work on the first accepted model response. */
  newWork?: boolean;
}

export interface SteerRequest extends LlmStartOptions {
  id: string;
  target: string;
  text: string;
}

export interface TurnSink {
  event(event: LlmEvent, agent?: string): void;
  /** The editor may retry delivery until the runtime's deadline (Unix milliseconds). */
  call(callId: string, tool: string, args: unknown, agent?: string, deadline?: number): void;
}

/** The editor can send this follow-up as a new request after the original finishes. */
export function steerAfterTurn(sink: TurnSink) {
  sink.event({
    kind: 'done',
    status: 'failed',
    ms: 0,
    error: { message: 'The request has ended.', code: 'not-steerable' },
  });
}

export interface AgentRuntime {
  readonly status: RuntimeStatus;
  onStatus(listener: (status: RuntimeStatus) => void): () => void;
  ways(): { ways: AIWay[]; using: string | null };
  use(way: string): Promise<void>;
  remove(way: string): Promise<void>;
  readonly settings: AISettingsControl;
  startTurn(request: TurnRequest, sink: TurnSink): void;
  steer(request: SteerRequest, sink: TurnSink): void;
  stopTurn(id: string): void;
  toolResult(id: string, callId: string, output: ToolOutput): void;
  conversation(thread: string): Promise<ConversationLine[] | null>;
  forget(thread: string): Promise<void>;
  restart(): Promise<void>;
  stop(): Promise<void>;
}
