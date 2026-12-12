// Each musical section is a task-owned conversation. Cancelling the parent
// cancels its sections through the durable harness's ownership relation.
import { defineTool, AssistantEntry, UsageDoc } from '@earendil-works/pi-durable';
import type { TurnSink } from '../runtime.ts';
import { MAX_SECTIONS } from './limits.ts';
import { reportReply } from './reply.ts';
export function sectionTool(sink: TurnSink, stopped: () => boolean) {
  let count = 0;
  return defineTool({
    name: 'den_kit_section',
    description:
      'Delegate a sound or control section of this musical work. Describe its musical goal and scope.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', maxLength: 80 },
        task: { type: 'string', maxLength: 8000 },
      },
      required: ['name', 'task'],
      additionalProperties: false,
    },
    execute: async (args, api, context) => {
      if (stopped()) throw Error('Stopped.');
      if (count >= MAX_SECTIONS)
        return { output: [{ type: 'text', text: 'Four sections are already working.' }] };
      const { name, task } = args as { name: string; task: string };
      count++;
      let agent: string | undefined;
      let status: 'completed' | 'failed' | 'interrupted' = 'failed';
      try {
        const id = await api.commit(
          async tx =>
            (await tx.createConversation({ ownership: { kind: 'task', taskId: api.taskId } })).id,
          context,
        );
        const child = await api.conversation(id, context);
        if (!child) throw Error('The section could not start.');
        agent = String(id);
        sink.event({ kind: 'agent', state: 'started', agent, name }, agent);
        const result = await (
          await child.submit(
            { type: 'input', content: task, requestId: 'section-' + api.taskId },
            context,
          )
        ).wait(context);
        if (result.type !== 'input' || result.status !== 'done') throw Error('The section ended.');
        const answer = await api.commit(tx => tx.entry(AssistantEntry, result.answer), context);
        const text = reportReply(
          sink,
          answer,
          await api.snapshot(UsageDoc, id, context),
          null,
          agent,
        );
        status = 'completed';
        return { output: [{ type: 'text', text }] };
      } finally {
        count--;
        if (agent)
          sink.event(
            {
              kind: 'agent',
              state: 'ended',
              agent,
              name,
              status: stopped() ? 'interrupted' : status,
            },
            agent,
          );
      }
    },
  });
}
