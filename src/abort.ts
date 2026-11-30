/** Stop waiting even if a provider/tool forgets to honor the signal. */
export async function withAbort<T>(operation: () => T | PromiseLike<T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  if (!signal) return operation();
  let onAbort: () => void = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  const pending = Promise.resolve().then(() => {
    signal.throwIfAborted();
    return operation();
  });
  // Attach no-op handlers so a late rejection on the losing branch never triggers unhandledRejection.
  pending.catch(() => {});
  aborted.catch(() => {});
  try {
    return await Promise.race([aborted, pending]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
