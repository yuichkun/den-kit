// The Content Security Policy every host that serves den-kit sends with the canvas
// worker's script (canvas.worker.ts). A canvas's drawing code runs in that worker on
// den-kit's own origin; under this policy the worker loads only its own scripts and the
// drawing code it makes into a blob, makes no code from text (eval, new Function,
// WebAssembly), and makes no other request, so the code reaches neither the network nor
// the rest of the host's server, such as the AI bridge.

/** Where a host serves the canvas worker's scripts: in a build, and on the development server. */
export const CANVAS_WORKER_SCRIPTS = {
  build: ['/assets/'],
  development: ['/src/screen/', '/src/work/lockdown.ts'],
} as const;

/** The policy for the canvas worker's script, from a server at `origin` that serves the worker's scripts at `paths`. */
export function canvasWorkerPolicy(origin: string, paths: readonly string[]): string {
  return `default-src 'none'; script-src ${paths.map(path => origin + path).join(' ')} blob:`;
}

/** Whether a request path is the canvas worker's script: its source in development, its build in the editor or player. */
export function isCanvasWorkerScript(path: string): boolean {
  return /^\/(?:src\/screen\/canvas\.worker\.ts|(?:assets|player)\/canvas\.worker-[\w-]+\.js)$/.test(
    path,
  );
}
