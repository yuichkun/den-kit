// Stop waiting even if a host cannot cancel the work. Only consume the result
// returned here; a late operation must not change the caller's state.
export type DeadlineTask<T> = (
  signal: AbortSignal,
  /** Restart the wait from this point. Omit the duration to use the original limit. */
  restart: (ms?: number) => void,
) => Promise<T>;

export async function withDeadline<T>(ms: number, run: DeadlineTask<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      const expired = () => {
        const reason = new DOMException('Timed out', 'TimeoutError');
        reject(reason);
        controller.abort(reason);
      };
      timer = setTimeout(expired, ms);
      run(controller.signal, (wait = ms) => {
        if (timer === undefined || controller.signal.aborted) return;
        clearTimeout(timer);
        timer = setTimeout(expired, wait);
      }).then(resolve, reject);
    });
  } finally {
    clearTimeout(timer);
    timer = undefined;
  }
}
