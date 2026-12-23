// A host or a shared service can ignore cancellation. Stop waiting as well as
// asking it to stop, so a late result cannot advance the publication.
export async function shareStep<T>(
  signal: AbortSignal | null | undefined,
  ms: number,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  signal?.throwIfAborted();
  const timeout = new AbortController();
  const current = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
  const timer = setTimeout(() => timeout.abort(new DOMException('Timed out', 'TimeoutError')), ms);
  let cancel: () => void;
  const stopped = new Promise<never>((_, reject) => {
    cancel = () => reject(current.reason);
    current.addEventListener('abort', cancel);
  });
  try {
    return await Promise.race([stopped, run(current)]);
  } finally {
    clearTimeout(timer);
    current.removeEventListener('abort', cancel!);
  }
}
