export class SyncTimeoutError extends Error {
  constructor(message = 'The sync server did not answer in time') {
    super(message);
    this.name = 'SyncTimeoutError';
  }
}

/**
 * Runs an async operation with an AbortController and a hard timeout race.
 * Rejects with SyncTimeoutError even if the callee ignores the AbortSignal.
 */
export async function withTimeout<T>(
  ms: number,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new SyncTimeoutError());
    }, ms);
  });

  try {
    const runPromise = run(controller.signal);
    runPromise.catch(() => undefined);
    return await Promise.race([runPromise, timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}
