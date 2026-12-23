// Stop waiting even if a host cannot cancel the work. Only consume the result
// returned here; a late operation must not change the caller's state.
export async function withDeadline<T>(
  ms: number,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      timer = setTimeout(() => {
        const reason = new DOMException('Timed out', 'TimeoutError');
        reject(reason);
        controller.abort(reason);
      }, ms);
      run(controller.signal).then(resolve, reject);
    });
  } finally {
    clearTimeout(timer);
  }
}
