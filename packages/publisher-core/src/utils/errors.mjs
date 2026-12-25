export const EXIT_CODES = Object.freeze({
  OK: 0,
  ERROR: 1,
  AUTH_FAILED: 2,
  POLICY_BLOCKED: 3,
  RATE_LIMITED: 4,
  RECONCILE_REQUIRED: 5,
});

export class PublishCoreError extends Error {
  /**
   * @param {string} message
   * @param {{ code?: string, exitCode?: number, details?: unknown }} [options]
   */
  constructor(message, options = {}) {
    super(message);
    this.name = this.constructor.name;
    this.code = options.code || 'INTERNAL_ERROR';
    this.exitCode = options.exitCode ?? EXIT_CODES.ERROR;
    this.details = options.details ?? null;
  }
}

export class AuthError extends PublishCoreError {
  constructor(message, details = null) {
    super(message, {
      code: details?.code || 'AUTH_FAILED',
      exitCode: EXIT_CODES.AUTH_FAILED,
      details,
    });
  }
}

export class PolicyBlockedError extends PublishCoreError {
  constructor(message, issues = []) {
    super(message, {
      code: 'POLICY_BLOCKED',
      exitCode: EXIT_CODES.POLICY_BLOCKED,
      details: { issues },
    });
    this.issues = issues;
  }
}

export class RateLimitError extends PublishCoreError {
  constructor(message, details = null) {
    super(message, {
      code: 'RATE_LIMITED',
      exitCode: EXIT_CODES.RATE_LIMITED,
      details,
    });
  }
}

export class ReconcileRequiredError extends PublishCoreError {
  constructor(message, details = null) {
    super(message, {
      code: details?.code || 'RECONCILE_REQUIRED',
      exitCode: EXIT_CODES.RECONCILE_REQUIRED,
      details,
    });
  }
}

export class TransportError extends PublishCoreError {
  constructor(message, details = null) {
    super(message, {
      code: 'TRANSPORT_ERROR',
      exitCode: EXIT_CODES.ERROR,
      details,
    });
  }
}

export class BrowserSecurityError extends PublishCoreError {
  constructor(message, details = null) {
    super(message, {
      code: 'BROWSER_SECURITY_ERROR',
      exitCode: EXIT_CODES.POLICY_BLOCKED,
      details,
    });
  }
}
