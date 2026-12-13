/** Base delay for the first failed delivery attempt. */
export const OUTBOX_RETRY_BASE_MS = 15_000;

/** Upper bound so a dead partner is not retried days apart before the limit. */
export const OUTBOX_RETRY_CAP_MS = 60 * 60 * 1000;

/** Floor so a zero jitter draw still waits before the next claim. */
export const OUTBOX_RETRY_FLOOR_MS = 1_000;

export const OUTBOX_DEFAULT_MAX_ATTEMPTS = 8;

export const OUTBOX_STALE_LOCK_SECONDS = 90;

/**
 * Full jitter over an exponential delay.
 * `attempt` is 1-based (the attempt that just failed).
 * `random` is in [0, 1].
 */
export function retryDelayMs(attempt: number, random: number): number {
  const n = Math.max(1, Math.floor(attempt));
  const exp = Math.min(
    OUTBOX_RETRY_CAP_MS,
    OUTBOX_RETRY_BASE_MS * 2 ** (n - 1)
  );
  const unit = Math.min(1, Math.max(0, random));
  return Math.max(OUTBOX_RETRY_FLOOR_MS, Math.round(unit * exp));
}

export function isDeadLetter(attemptCount: number, maxAttempts: number): boolean {
  return attemptCount >= Math.max(1, maxAttempts);
}

/** 2xx and 409 are final. 408, 429, and 5xx retry. Other 4xx do not. */
export function classifyHttpStatus(
  status: number
): 'delivered' | 'retry' | 'terminal' {
  if (status >= 200 && status < 300) return 'delivered';
  if (status === 409) return 'delivered';
  if (status === 408 || status === 429 || status >= 500) return 'retry';
  if (status >= 300 && status < 500) return 'terminal';
  return 'retry';
}
