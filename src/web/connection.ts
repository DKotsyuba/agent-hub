/** Service-wide Hub reachability: one health probe in flight, bounded recovery polling, and the loss/recovery decision. */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { HubHttpError } from './client';

/** Consecutive failed health probes that turn a hiccup into a confirmed server loss. */
export const LOSS_CONFIRMATIONS = 2;
/** Health polling while the server answers. */
export const HEALTHY_POLL_MS = 30_000;
/** Longest wait for one health answer; a silent server counts as unreachable. */
export const PROBE_TIMEOUT_MS = 8_000;
/** Recovery polling starts here, doubles per failed probe and never exceeds {@link RECOVERY_MAX_MS}. */
export const RECOVERY_MIN_MS = 1_000;
/** Upper bound of the wait between recovery probes. */
export const RECOVERY_MAX_MS = 10_000;

/** Gateway statuses that mean the Hub process behind a proxy does not answer. */
const GATEWAY_STATUSES = new Set([502, 503, 504]);

/** Wait before the next probe after `failures` consecutive failed probes: 1 s, 2 s, 4 s, 8 s, then 10 s. */
export function recoveryDelay(failures: number): number {
  return Math.min(RECOVERY_MAX_MS, RECOVERY_MIN_MS * 2 ** Math.max(0, failures - 1));
}

/**
 * True when a failed health probe proves the Hub itself is down: the connection failed or timed out, or a gateway answered
 * 502/503/504 (JSON or not). 401/403 and any other status are answers from a running server and never count.
 */
export function isServerLoss(error: unknown): boolean {
  return error instanceof HubHttpError && (error.code === 'network_unavailable' || GATEWAY_STATUSES.has(error.status));
}

/** Result of the latest probes as the interface reads it. */
export interface HealthState<T> {
  /** Last validated health answer, kept across failures. */
  value: T | null;
  /** Protocol code of the latest failure; null after a success. */
  error: string | null;
  /** No probe has finished yet. */
  loading: boolean;
  /** A probe is in flight right now. */
  checking: boolean;
  /** Consecutive server-loss failures. */
  failures: number;
}

/** Injected environment of the monitor; the defaults are the browser's. */
export interface MonitorOptions<T> {
  probe: (signal: AbortSignal) => Promise<T>;
  /** Reports whether the page is hidden; a hidden page defers probes until it is shown again. */
  hidden?: () => boolean;
  set?: (callback: () => void, ms: number) => unknown;
  clear?: (handle: unknown) => void;
  healthyMs?: number;
}

/** Loss-aware poller. Exactly one probe and at most one timer exist at any time; callers join the probe in flight. */
export function createHealthMonitor<T>(options: MonitorOptions<T>) {
  const { probe, hidden = () => document.hidden, set = (callback, ms) => setTimeout(callback, ms), clear = handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
    healthyMs = HEALTHY_POLL_MS } = options;
  let state: HealthState<T> = { value: null, error: null, loading: true, checking: false, failures: 0 };
  const listeners = new Set<() => void>();
  let timer: unknown;
  let running = false;
  let inflight: Promise<void> | null = null;
  let controller: AbortController | null = null;

  const publish = (next: Partial<HealthState<T>>) => { state = { ...state, ...next }; for (const listener of [...listeners]) listener(); };
  const cancelTimer = () => { if (timer !== undefined) clear(timer); timer = undefined; };
  /** Arms the single timer; a hidden page postpones the probe until `check` is called by its visibility event. */
  const schedule = (ms: number) => {
    cancelTimer();
    if (!running) return;
    timer = set(() => { timer = undefined; if (hidden()) schedule(ms); else void check(); }, ms);
  };

  /** Probes now, or joins the probe already in flight; resolves when that probe has settled. */
  function check(): Promise<void> {
    if (inflight) return inflight;
    cancelTimer();
    const mine = new AbortController();
    controller = mine;
    publish({ checking: true });
    inflight = (async () => {
      try {
        const value = await probe(mine.signal);
        if (mine.signal.aborted) return;
        publish({ value, error: null, loading: false, failures: 0 });
        schedule(healthyMs);
      } catch (error) {
        if (mine.signal.aborted) return;
        if (isServerLoss(error)) {
          const failures = state.failures + 1;
          publish({ error: 'network_unavailable', loading: false, failures });
          schedule(recoveryDelay(failures));
        } else {
          // An answer from a running server (for example 401/403): not a loss, polled at the normal rate.
          publish({ error: error instanceof HubHttpError && error.code !== 'http_error' ? error.code : 'invalid_projection', loading: false, failures: 0 });
          schedule(healthyMs);
        }
      } finally {
        // A probe aborted by `stop` must not clear one that a restart has begun since.
        if (controller === mine) { inflight = null; controller = null; publish({ checking: false }); }
      }
    })();
    return inflight;
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    check,
    /** Starts polling with an immediate probe; idempotent. */
    start() { if (running) return; running = true; void check(); },
    /** Stops polling and aborts the probe in flight; a later `start` begins again. */
    stop() { running = false; cancelTimer(); controller?.abort(); inflight = null; controller = null; publish({ checking: false }); },
  };
}

/** The shared health read: protocol failures stay codes, a silent server becomes `network_unavailable`. */
export function healthProbe<T>(load: (signal: AbortSignal) => Promise<T>) {
  return async (signal: AbortSignal): Promise<T> => {
    const limit = AbortSignal.timeout(PROBE_TIMEOUT_MS);
    try {
      return await load(AbortSignal.any([signal, limit]));
    } catch (error) {
      if (!signal.aborted && limit.aborted) throw new HubHttpError('network_unavailable', 0);
      throw error;
    }
  };
}

/**
 * Owns the monitor for one mounted application. `generation` (explicit refresh) and `streamConnection` (event stream
 * transitions) request an immediate probe; the browser's online/offline and visibility events do too.
 */
export function useServerHealth<T>(load: (signal: AbortSignal) => Promise<T>, generation: number, streamConnection: string) {
  const loader = useRef(load);
  loader.current = load;
  const monitor = useRef<ReturnType<typeof createHealthMonitor<T>>>(null);
  monitor.current ??= createHealthMonitor<T>({ probe: healthProbe(signal => loader.current(signal)) });
  const current = monitor.current;
  const state = useSyncExternalStore(current.subscribe, current.getState);
  useEffect(() => {
    current.start();
    const now = () => { void current.check(); };
    const show = () => { if (!document.hidden) now(); };
    window.addEventListener('online', now);
    window.addEventListener('offline', now);
    document.addEventListener('visibilitychange', show);
    return () => {
      window.removeEventListener('online', now);
      window.removeEventListener('offline', now);
      document.removeEventListener('visibilitychange', show);
      current.stop();
    };
  }, [current]);
  const first = useRef(true);
  useEffect(() => {
    // The first probe belongs to `start`; later refreshes and stream transitions join or follow it.
    if (first.current) { first.current = false; return; }
    void current.check();
  }, [current, generation, streamConnection]);
  /** Probes now (or joins the probe in flight) and resolves true when the server answered. */
  const retry = async () => { await current.check(); return current.getState().failures === 0; };
  return { ...state, retry, unreachable: state.failures >= LOSS_CONFIRMATIONS, suspected: state.failures > 0 };
}
