/**
 * Per-adapter QPS rate limiter and abort/timeout helper.
 */

const adapterQueueTails = new Map<string, Promise<unknown>>();
const adapterLastCallAt = new Map<string, number>();

export function enqueueAdapterCall<T>(
  adapterId: string,
  qps: number,
  fn: () => Promise<T>
): Promise<T> {
  const minIntervalMs = qps > 0 ? Math.max(0, Math.floor(1000 / qps)) : 0;
  const prev = adapterQueueTails.get(adapterId) || Promise.resolve();

  const next = prev.then(async () => {
    if (minIntervalMs > 0) {
      const last = adapterLastCallAt.get(adapterId) || 0;
      const wait = minIntervalMs - (Date.now() - last);
      if (wait > 0) {
        await new Promise((r) => setTimeout(r, wait));
      }
    }
    adapterLastCallAt.set(adapterId, Date.now());
    return fn();
  });

  adapterQueueTails.set(
    adapterId,
    next.catch(() => undefined)
  );
  return next;
}

export async function fetchWithTimeout(
  url: string,
  options: {
    timeoutMs: number;
    parentSignal?: AbortSignal;
    headers?: Record<string, string>;
    fetchImpl?: typeof fetch;
  }
): Promise<{ response: Response | null; timedOut: boolean; error?: string }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  let timedOut = false;

  const onParentAbort = () => controller.abort();
  if (options.parentSignal) {
    if (options.parentSignal.aborted) {
      return { response: null, timedOut: true, error: 'aborted' };
    }
    options.parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs);

  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers: options.headers,
    });
    return { response, timedOut: false };
  } catch (err: any) {
    if (timedOut || err?.name === 'AbortError') {
      return { response: null, timedOut: true, error: 'timeout' };
    }
    return { response: null, timedOut: false, error: err?.message || 'network_error' };
  } finally {
    clearTimeout(timer);
    options.parentSignal?.removeEventListener('abort', onParentAbort);
  }
}
