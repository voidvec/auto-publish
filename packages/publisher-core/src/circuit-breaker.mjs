export class CircuitBreaker {
  constructor({ threshold = 2, cooldownMs = 24 * 60 * 60 * 1000 } = {}) {
    this.threshold = threshold;
    this.cooldownMs = cooldownMs;
    this.riskFailures = 0;
    this.openUntil = 0;
  }
  isOpen(now = Date.now()) { return now < this.openUntil; }
  recordResult({ status, kind }, now = Date.now()) {
    if (this.openUntil > 0 && now >= this.openUntil) { this.riskFailures = 0; this.openUntil = 0; }
    if (status === 401 || kind === 'auth_expired') return { action: 'reauth_required', tripped: false };
    if (status === 403 || status === 429 || kind === 'captcha' || kind === 'rate_limit') {
      this.riskFailures += 1;
      if (this.riskFailures >= this.threshold) { this.openUntil = now + this.cooldownMs; return { action: 'circuit_open', tripped: true, openUntil: this.openUntil }; }
      return { action: 'risk_warn', tripped: false };
    }
    if (kind === 'non_idempotent_timeout') return { action: 'PENDING_RECONCILE', tripped: false };
    if (status >= 200 && status < 300) { this.riskFailures = 0; return { action: 'ok', tripped: false }; }
    return { action: 'error', tripped: false };
  }
}
