// A fresh frame owns each work's runtime and disk lock. Only den-kit's page
// holds the other end of the port. Removing the frame releases the runtime.
import { recordedDisks, pruneDisk } from './project-disks.ts';
import { withDeadline } from '../src/work/deadline.ts';
import runtime from './frame-runtime.ts?worker&url';
import type { PodFactory, PodHost, PodRunResult } from '../src/host/workspace.ts';
import { requireBrowserFeatures } from '../desktop/page/browserpod.ts';
import { keepEnd, PodUnavailable } from '../src/workspace/pod-io.ts';

async function create(work: string, progress?: (text: string) => void): Promise<PodHost> {
  // Diagnose the editor page, not the hidden about:blank frame it owns.
  await requireBrowserFeatures(import.meta.env.DEV ? 'developer' : 'user');
  const frame = document.createElement('iframe');
  frame.hidden = true;
  document.body.append(frame);
  const { port1, port2 } = new MessageChannel();
  const waits = new Map<
    number,
    { resolve(value: unknown): void; reject(error: Error): void; output?(text: string): void }
  >();
  let serial = 0;
  let closed = false;
  const dispose = () => {
    if (closed) return;
    closed = true;
    port1.close();
    frame.remove();
    for (const wait of waits.values()) wait.reject(new Error('The project was closed.'));
    waits.clear();
  };
  port1.onmessage = ({ data }) => {
    if (data.progress) {
      progress?.(data.progress);
      return;
    }
    const wait = waits.get(data.id);
    if (!wait) return;
    if (typeof data.output === 'string') {
      wait.output?.(data.output);
      return;
    }
    waits.delete(data.id);
    if (typeof data.error === 'string')
      wait.reject(data.fix ? new PodUnavailable(data.error, data.fix) : new Error(data.error));
    else wait.resolve(data.result);
  };
  const call = <T>(
    method: string,
    args: unknown[],
    output?: (text: string) => void,
    timeoutMs = 120_000,
  ) => {
    const id = ++serial;
    const reply = new Promise<T>((resolve, reject) => {
      if (closed) return reject(new Error('The project was closed.'));
      waits.set(id, { resolve: value => resolve(value as T), reject, output });
      port1.postMessage({ id, method, args });
    });
    // The builder's start call follows its whole lifetime. Its readiness has its own deadline.
    if (method === 'start') return reply;
    return withDeadline(timeoutMs, () => reply).catch(error => {
      if (error?.name !== 'TimeoutError') throw error;
      // An unacknowledged operation might still be writing or have network access.
      // Release the whole runtime before accepting another request on this disk.
      dispose();
      throw new PodUnavailable('Code tools did not respond in time.', 'Retry code tools.');
    });
  };
  try {
    const ready = new Promise<{ home: string; settleMs: number }>((resolve, reject) => {
      waits.set(0, {
        resolve: value => resolve(value as { home: string; settleMs: number }),
        reject,
      });
      const script = frame.contentDocument!.createElement('script');
      script.type = 'module';
      script.src = runtime;
      script.onload = () => frame.contentWindow?.postMessage({ work }, location.origin, [port2]);
      script.onerror = () =>
        reject(
          new PodUnavailable(
            'The project runtime could not load.',
            'Reload den-kit and try again.',
          ),
        );
      frame.contentDocument!.head.append(script);
    });
    const timer = setTimeout(
      () =>
        waits
          .get(0)
          ?.reject(
            new PodUnavailable(
              'The project took too long to start.',
              'Check the network connection and try again.',
            ),
          ),
      300_000,
    );
    const { home, settleMs } = await ready.finally(() => clearTimeout(timer));
    return {
      kind: 'browserpod',
      get closed() {
        return closed;
      },
      home,
      settleMs,
      dispose,
      run: (script, { onOutput, ...opts } = {}) =>
        call<PodRunResult>('run', [script, opts], onOutput, (opts.timeoutMs ?? 120_000) + 30_000),
      start(name, script, { onOutput, ...opts } = {}) {
        let running = true,
          out = '';
        const done = call<void>('start', [name, script, opts], text => {
          out = keepEnd(out + text);
          onOutput?.(text);
        }).finally(() => {
          running = false;
        });
        const id = serial;
        return {
          name,
          done,
          get running() {
            return running;
          },
          output: () => out,
          stop: () => call<void>('stop', [id]),
        };
      },
      readFile: path => call('readFile', [path]),
      writeFile: (path, content) => call('writeFile', [path, content]),
      network: open => call<void>('network', [open]),
      stopAll: () => call('stopAll', []),
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

export const framedWorkspace = {
  kind: 'browserpod',
  startEarly: true,
  create,
  staleDisks: recordedDisks,
  removeDisk: pruneDisk,
} satisfies PodFactory;
