// What code in a work keeps where it runs on den-kit's own origin: a canvas's drawing
// code (src/screen/canvas.worker.ts) and a codebox's code while the sound is built
// (src/sound/compile/compiler.worker.ts). Before that code loads, each worker calls
// lockDown, which removes every global name it does not list: storage (OPFS, storage
// buckets, IndexedDB, locks), every way to send or receive (sockets, streams, fetch),
// device APIs and anything a browser adds later. A list of what stays, not of what
// goes, so an API a browser adds is gone until someone lists it. `import()` is syntax
// and stays; the host's policy for each worker's script stops what it would load.

/** Globals of the language itself and plain computing, which reach nothing outside the worker. */
export const COMPUTE_GLOBALS = [
  // ECMAScript
  'globalThis',
  'Infinity',
  'NaN',
  'undefined',
  'eval',
  'isFinite',
  'isNaN',
  'parseFloat',
  'parseInt',
  'decodeURI',
  'decodeURIComponent',
  'encodeURI',
  'encodeURIComponent',
  'escape',
  'unescape',
  'Object',
  'Function',
  'Boolean',
  'Symbol',
  'Error',
  'AggregateError',
  'EvalError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'TypeError',
  'URIError',
  'SuppressedError',
  'Number',
  'BigInt',
  'Math',
  'Date',
  'String',
  'RegExp',
  'Array',
  'Int8Array',
  'Uint8Array',
  'Uint8ClampedArray',
  'Int16Array',
  'Uint16Array',
  'Int32Array',
  'Uint32Array',
  'Float16Array',
  'Float32Array',
  'Float64Array',
  'BigInt64Array',
  'BigUint64Array',
  'Map',
  'Set',
  'WeakMap',
  'WeakSet',
  'WeakRef',
  'FinalizationRegistry',
  'ArrayBuffer',
  'SharedArrayBuffer',
  'DataView',
  'Atomics',
  'JSON',
  'Promise',
  'Reflect',
  'Proxy',
  'Iterator',
  'Intl',
  'DisposableStack',
  'AsyncDisposableStack',
  'WebAssembly',
  // The worker itself, and computing that stays inside it
  'self',
  'location',
  'origin',
  'isSecureContext',
  'crossOriginIsolated',
  'postMessage',
  'onmessage',
  'onmessageerror',
  'onerror',
  'onunhandledrejection',
  'onrejectionhandled',
  'reportError',
  'console',
  'performance',
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  'queueMicrotask',
  'structuredClone',
  'atob',
  'btoa',
  'crypto',
  'Crypto',
  'SubtleCrypto',
  'CryptoKey',
  'TextEncoder',
  'TextDecoder',
  'TextEncoderStream',
  'TextDecoderStream',
  'URL',
  'URLSearchParams',
  'Blob',
  'File',
  'FileReader',
  'DOMException',
  'Event',
  'EventTarget',
  'ErrorEvent',
  'MessageEvent',
  'PromiseRejectionEvent',
  'MessageChannel',
  'MessagePort',
  'AbortController',
  'AbortSignal',
  'ReadableStream',
  'ReadableStreamDefaultReader',
  'ReadableStreamBYOBReader',
  'ReadableStreamDefaultController',
  'ReadableByteStreamController',
  'ReadableStreamBYOBRequest',
  'WritableStream',
  'WritableStreamDefaultWriter',
  'WritableStreamDefaultController',
  'TransformStream',
  'TransformStreamDefaultController',
  'ByteLengthQueuingStrategy',
  'CountQueuingStrategy',
  'CompressionStream',
  'DecompressionStream',
] as const;

/**
 * Removes every global the worker has, on itself and its prototypes, that `keep` does
 * not list; `navigator` and all it holds go with it unless kept. Call it before any code
 * in a work loads, and after the worker has what it needs of what goes.
 */
export function lockDown(keep: Iterable<string>): void {
  const kept = new Set<string>(keep);
  const global = globalThis as unknown as Record<string, unknown>;
  // The global object and its prototypes down to EventTarget, whose methods every event target shares.
  const owners: object[] = [];
  for (
    let o: object | null = global;
    o && o !== EventTarget.prototype && o !== Object.prototype;
    o = Object.getPrototypeOf(o)
  )
    owners.push(o);
  for (const name of new Set(owners.flatMap(o => Object.getOwnPropertyNames(o)))) {
    if (kept.has(name) || name === 'constructor') continue;
    for (const o of owners) {
      try {
        delete (o as Record<string, unknown>)[name];
      } catch {
        /* not ours to delete */
      }
    }
    // What would not delete is shadowed.
    if (name in global) {
      try {
        Object.defineProperty(global, name, {
          value: undefined,
          configurable: false,
          writable: false,
        });
      } catch {
        /* nothing more to do */
      }
    }
  }
}
