// Hosts store work assets separately from the short-lived build kept in memory.
export interface StoredAsset {
  body(): Promise<ReadableStream<Uint8Array>>;
  remove(): Promise<void>;
}
export interface AssetStorage {
  put(bytes: ReadableStream<Uint8Array>): Promise<StoredAsset>;
}

/** Let storage consume precisely the registered size. An interrupted write never becomes visible. */
export function assetStream(source: ReadableStream<Uint8Array>, size: number, signal: AbortSignal) {
  let received = 0;
  return source.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        received += chunk.byteLength;
        if (received > size) throw new RangeError('Asset exceeds its registered size.');
        controller.enqueue(chunk);
      },
      flush() {
        if (received !== size) throw new Error('Incomplete asset.');
      },
    }),
    { signal },
  );
}
