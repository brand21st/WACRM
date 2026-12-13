import { describe, expect, it } from 'vitest';

import {
  classifyHttpStatus,
  isDeadLetter,
  OUTBOX_RETRY_BASE_MS,
  OUTBOX_RETRY_CAP_MS,
  OUTBOX_RETRY_FLOOR_MS,
  retryDelayMs,
} from './backoff';

describe('retryDelayMs', () => {
  it('uses full jitter over an exponential delay and a one second floor', () => {
    expect(retryDelayMs(1, 0)).toBe(OUTBOX_RETRY_FLOOR_MS);
    expect(retryDelayMs(1, 1)).toBe(OUTBOX_RETRY_BASE_MS);
    expect(retryDelayMs(3, 1)).toBe(OUTBOX_RETRY_BASE_MS * 4);
    expect(retryDelayMs(20, 1)).toBe(OUTBOX_RETRY_CAP_MS);
    expect(retryDelayMs(2, 0.5)).toBe(OUTBOX_RETRY_BASE_MS);
  });
});

describe('delivery classification', () => {
  it('dead-letters only after the attempt limit', () => {
    expect(isDeadLetter(7, 8)).toBe(false);
    expect(isDeadLetter(8, 8)).toBe(true);
  });

  it('retries uncertain provider responses and stops on client errors', () => {
    expect(classifyHttpStatus(200)).toBe('delivered');
    expect(classifyHttpStatus(409)).toBe('delivered');
    expect(classifyHttpStatus(408)).toBe('retry');
    expect(classifyHttpStatus(429)).toBe('retry');
    expect(classifyHttpStatus(503)).toBe('retry');
    expect(classifyHttpStatus(302)).toBe('terminal');
    expect(classifyHttpStatus(400)).toBe('terminal');
  });
});
