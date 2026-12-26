// Loaded into the empty same-origin frame owned by framedWorkspace.
import { rememberDisk } from './project-disks.ts';
import { PodUnavailable } from '../src/workspace/pod-io.ts';
import { bootBrowserPod } from '../desktop/page/browserpod.ts';
import type { PodProcess, PodRunOptions } from '../src/host/workspace.ts';

window.addEventListener('message', async function connect(event: MessageEvent) {
  if (event.source !== parent || event.origin !== parent.location.origin || !event.ports.length)
    return;
  window.removeEventListener('message', connect);
  const port = event.ports[0]!;
  try {
    const host = await bootBrowserPod({
      work: event.data.work,
      log: text => port.postMessage({ progress: text }),
    });
    await rememberDisk(event.data.work).catch(() => {});
    const processes = new Map<number, PodProcess>();
    port.onmessage = async ({ data: { id, method, args } }) => {
      const options = (opts: PodRunOptions) => ({
        ...opts,
        onOutput: (output: string) => port.postMessage({ id, output }),
      });
      try {
        let result: unknown;
        switch (method) {
          case 'run':
            result = await host.run(args[0], options(args[1]));
            break;
          case 'start': {
            const proc = host.start(args[0], args[1], options(args[2]));
            processes.set(id, proc);
            try {
              await proc.done;
            } finally {
              processes.delete(id);
            }
            break;
          }
          case 'stop':
            await processes.get(args[0])?.stop();
            break;
          case 'stopAll':
            await host.stopAll();
            break;
          case 'writeFile':
            await host.writeFile(args[0], args[1]);
            break;
          case 'readFile':
            result = await host.readFile(args[0]);
            break;
          case 'settle':
            await host.settle?.();
            break;
          case 'network':
            await host.network(args[0]);
            break;
          default:
            throw Error('Unknown project operation.');
        }
        port.postMessage({ id, result });
      } catch (error) {
        port.postMessage({ id, error: String(error) });
      }
    };
    port.postMessage({ id: 0, result: { home: host.home } });
  } catch (error) {
    port.postMessage({
      id: 0,
      error: error instanceof Error ? error.message : String(error),
      fix: error instanceof PodUnavailable ? error.fix : undefined,
    });
  }
});
