import {
  AuthError,
  PolicyBlockedError,
  RateLimitError,
  ReconcileRequiredError,
  TransportError,
} from '../utils/errors.mjs';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isNonRetryableError(err) {
  return (
    err instanceof AuthError ||
    err instanceof PolicyBlockedError ||
    err instanceof RateLimitError ||
    err instanceof ReconcileRequiredError ||
    err?.noRetry === true
  );
}

export class TokenBucket {
  constructor(options = {}) {
    this.rate = options.rate ?? 1.5;
    this.minRate = options.minRate ?? 0.5;
    this.maxRate = options.maxRate ?? 2.0;
    this.burst = options.burst ?? 2;
    this.tokens = this.burst;
    this.now = options.now ?? (() => Date.now());
    this.sleepFn = options.sleepFn ?? sleep;
    this.lastRefillMs = this.now();
  }

  refill() {
    const current = this.now();
    const elapsedSec = Math.max(0, (current - this.lastRefillMs) / 1000);
    if (elapsedSec > 0) {
      this.tokens = Math.min(this.burst, this.tokens + elapsedSec * this.rate);
      this.lastRefillMs = current;
    }
  }

  onThrottle() {
    this.rate = Math.max(this.minRate, Number((this.rate * 0.5).toFixed(3)));
  }

  onSuccess() {
    this.rate = Math.min(this.maxRate, Number((this.rate + 0.1).toFixed(3)));
  }

  async acquire(signal) {
    while (true) {
      if (signal?.aborted) {
        throw new TransportError('请求被中止（AbortSignal 已触发）');
      }
      this.refill();
      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }
      const waitMs = Math.ceil(((1 - this.tokens) / this.rate) * 1000);
      await this.sleepFn(Math.max(1, waitMs));
    }
  }
}

export class Semaphore {
  constructor(permits = 1) {
    this.permits = Math.max(1, permits);
    this.active = 0;
    this.queue = [];
  }

  async run(fn) {
    await this.acquire();
    try {
      return await fn();
    } finally {
      this.release();
    }
  }

  acquire() {
    if (this.active < this.permits) {
      this.active++;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.queue.push(() => {
        this.active++;
        resolve();
      });
    });
  }

  release() {
    this.active = Math.max(0, this.active - 1);
    const next = this.queue.shift();
    if (next) next();
  }
}

export function parseRetryAfterMs(headerValue, nowMs = Date.now()) {
  if (!headerValue) return null;
  const trimmed = String(headerValue).trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    return Math.min(30_000, Math.max(0, Number(trimmed) * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.min(30_000, Math.max(0, dateMs - nowMs));
  }
  return null;
}

export function computeBackoffMs(attempt, options = {}) {
  const baseMs = options.baseMs ?? 1000;
  const maxMs = options.maxMs ?? 30_000;
  const randomFn = options.randomFn ?? Math.random;
  const exp = Math.min(maxMs, baseMs * Math.pow(2, attempt));
  const jitter = exp * 0.2 * randomFn();
  return Math.min(maxMs, Math.round(exp + jitter));
}

export class RateLimitedTransport {
  constructor(options = {}) {
    this.bucket = new TokenBucket({
      rate: options.rate ?? 1.5,
      burst: options.burst ?? 2,
      sleepFn: options.sleepFn,
    });
    this.writeSemaphore = new Semaphore(1);
    this.maxRetries = options.maxRetries ?? 3;
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.dryRun = options.dryRun !== false;
    this.sleepFn = options.sleepFn ?? sleep;
  }

  async execute(requestFn, { isWrite = false, signal } = {}) {
    const run = async () => {
      let lastErr = null;
      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        await this.bucket.acquire(signal);
        try {
          const res = await requestFn();
          if (res && (res.status === 429 || res.status >= 500)) {
            this.bucket.onThrottle();
            if (attempt < this.maxRetries) {
              const retryAfter = parseRetryAfterMs(res.headers?.get?.('retry-after'));
              await this.sleepFn(retryAfter ?? computeBackoffMs(attempt));
              continue;
            }
            if (res.status === 429) {
              throw new RateLimitError(`请求被限流（HTTP 429），已重试 ${this.maxRetries} 次`);
            }
            throw new TransportError(`请求在 ${this.maxRetries} 次重试后仍失败（HTTP ${res.status}）`);
          }
          this.bucket.onSuccess();
          return res;
        } catch (err) {
          lastErr = err;
          if (signal?.aborted) throw err;
          if (isNonRetryableError(err)) throw err;
          this.bucket.onThrottle();
          if (attempt < this.maxRetries) {
            await this.sleepFn(computeBackoffMs(attempt));
            continue;
          }
        }
      }
      throw lastErr instanceof Error
        ? lastErr
        : new TransportError(`请求失败：${String(lastErr)}`);
    };

    return isWrite ? this.writeSemaphore.run(run) : run();
  }
}
