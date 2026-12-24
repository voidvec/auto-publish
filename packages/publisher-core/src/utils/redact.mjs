const SENSITIVE_PATTERNS = [
  /(sessionid(?:_ss)?\s*=\s*)([^;\s"']+)/gi,
  /(sid_guard\s*=\s*)([^;\s"']+)/gi,
  /(uid_tt(?:_ss)?\s*=\s*)([^;\s"']+)/gi,
  /(passport_csrf_token\s*=\s*)([^;\s"']+)/gi,
  /(authorization\s*:\s*bearer\s+)([^\s"']+)/gi,
  /(cookie\s*[:=]\s*)([^\r\n]+)/gi,
  /(token\s*[:=]\s*["']?)([a-zA-Z0-9._\-]{8,})/gi,
];

export function redactSecrets(input) {
  if (typeof input !== 'string') return String(input ?? '');
  let out = input;
  for (const pattern of SENSITIVE_PATTERNS) {
    out = out.replace(pattern, '$1[REDACTED]');
  }
  return out;
}

export function maskSecret(value) {
  if (!value || typeof value !== 'string') return '';
  if (value.length <= 6) return '***';
  return `${value.slice(0, 2)}***${value.slice(-2)}`;
}
