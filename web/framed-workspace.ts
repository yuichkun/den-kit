import { recordedDisks, pruneDisk } from './project-disks.ts';
// A fresh frame owns each work's runtime and disk lock. Only den-kit's page
// holds the other end of the port. Removing the frame releases the runtime.
import runtime from './frame-runtime.ts?worker&url';
import type { PodFactory, PodHost, PodRunResult } from '../src/host/workspace.ts';
import { keepEnd } from '../src/workspace/pod-io.ts';

async function create(work: string, progress?: (text: string) => void): Promise<PodHost> {
  const frame = document.createElement('iframe');
  frame.hidden = true;
  document.body.append(frame);
  const { port1, port2 } = new MessageChannel();
  const waits = new Map<
    number,
    { resolve(value: unknown): void; reject(error: Error): void; output?(text: string): void }
  >();
  let serial = 0;
  const dispose = () => {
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
    if (data.error) wait.reject(new Error(data.error));
    else wait.resolve(data.result);
  };
  const call = <T>(method: string, args: unknown[], output?: (text: string) => void) => {
    const id = ++serial;
    return new Promise<T>((resolve, reject) => {
      waits.set(id, { resolve: value => resolve(value as T), reject, output });
      port1.postMessage({ id, method, args });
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
      script.onload = () => frame.contentWindow!.postMessage({ work }, location.origin, [port2]);
      script.onerror = () => reject(new Error('The project runtime could not load.'));
      frame.contentDocument!.head.append(script);
    });
    const timer = setTimeout(
      () => waits.get(0)?.reject(new Error('The project took too long to start.')),
      300_000,
    );
    const { home, settleMs } = await ready.finally(() => clearTimeout(timer));
    return {
      kind: 'browserpod',
      home,
      settleMs,
      dispose,
      run: (script, { onOutput, ...opts } = {}) =>
        call<PodRunResult>('run', [script, opts], onOutput),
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
      network: open => {
        void call('network', [open]).catch(() => {});
      },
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
