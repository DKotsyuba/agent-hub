/** Visibility-scoped finite polling for the process list and selected output tail. */
export const PROCESS_LIST_MS = 5_000;
/** Minimum delay after a completed tail read. */
export const PROCESS_TAIL_MS = 2_000;

/** Supplies a cancellable source value or a user-facing, producer-independent failure. */
export type ProcessRead<T> = { value: T } | { error: 'unsupported' | 'denied' | 'stale' | 'unavailable' };

/** The viewer owns one subscription per visible selection and disposes it on navigation. */
export type Subscribe<T> = (accept: (read: ProcessRead<T>) => void) => () => void;

/** Cancels in-flight browser requests, drops obsolete results, and backs off up to a minute. */
export function pollProcess<T>(
  read: (signal: AbortSignal) => Promise<ProcessRead<T>>, interval: number,
  accept: (result: ProcessRead<T>) => void,
): () => void {
  const operation = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  let delay = interval;
  /** Schedules only after settlement, so slow reads cannot overlap. */
  async function tick() {
    const result = await read(operation.signal).catch(() => ({ error: 'unavailable' as const }));
    if (operation.signal.aborted) return;
    accept(result);
    if (operation.signal.aborted) return;
    delay = 'error' in result ? Math.min(delay * 2, 60_000) : interval;
    timer = setTimeout(tick, delay);
  }
  void tick();
  return () => { operation.abort(); clearTimeout(timer); };
}
