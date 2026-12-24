import fs from 'node:fs/promises';
import path from 'node:path';
import { AuthError } from '../utils/errors.mjs';
import { expandHome } from '../utils/fs.mjs';
import { redactSecrets, maskSecret } from '../utils/redact.mjs';

export const STARTUP_PROBE_TIMEOUT_MS = 5000;
export const HEARTBEAT_INTERVAL_MS = 60_000;

function aliasToEnvSuffix(alias) {
  return String(alias || 'default')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_');
}

export async function checkCredentialFilePermissions(filePath) {
  const resolved = path.resolve(expandHome(filePath));
  const stat = await fs.stat(resolved);
  const modeBits = stat.mode & 0o777;
  const modeOctal = `0${modeBits.toString(8)}`;
  if (process.platform === 'win32') {
    return {
      ok: true,
      modeOctal,
      warning: 'Windows 环境无法严格校验 POSIX 0600 权限，请确保仅当前用户具备该文件读权限。',
    };
  }
  if ((modeBits & 0o077) !== 0) {
    throw new AuthError(`凭据文件权限过宽（当前 ${modeOctal}），必须设置为 0600：${resolved}`, {
      filePath: resolved,
      mode: modeOctal,
    });
  }
  return { ok: true, modeOctal };
}

/**
 * Load isolated credentials by env prefix + alias or 0600 credential file.
 */
export async function loadAccountCredentials(options = {}) {
  const prefix = String(options.envPrefix || 'AUTO_PUBLISH').toUpperCase();
  const alias = options.account || 'default';
  const env = options.env || process.env;
  const credentialsDir = expandHome(options.credentialsDir || `~/.${prefix.toLowerCase().replace(/_/g, '-')}/accounts`);
  const suffix = aliasToEnvSuffix(alias);

  const envCookie = env[`${prefix}_COOKIE_${suffix}`] || (alias === 'default' ? env[`${prefix}_COOKIE`] : '');
  const envToken = env[`${prefix}_TOKEN_${suffix}`] || (alias === 'default' ? env[`${prefix}_TOKEN`] : '');

  if (envCookie || envToken) {
    return {
      alias,
      source: env[`${prefix}_COOKIE_${suffix}`] || env[`${prefix}_TOKEN_${suffix}`]
        ? `env:${prefix}_*_${suffix}`
        : `env:${prefix}_*`,
      cookie: envCookie || '',
      token: envToken || '',
      configured: true,
      permissionWarning: null,
      summary() {
        return {
          alias,
          source: this.source,
          configured: true,
          cookiePreview: this.cookie ? maskSecret(this.cookie) : null,
          tokenPreview: this.token ? maskSecret(this.token) : null,
        };
      },
    };
  }

  const credFile = path.join(credentialsDir, `${alias}.json`);
  try {
    await fs.access(credFile);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      if (options.allowMissing) {
        return {
          alias,
          source: 'none',
          cookie: '',
          token: '',
          configured: false,
          permissionWarning: null,
          summary() {
            return { alias, source: 'none', configured: false, cookiePreview: null, tokenPreview: null };
          },
        };
      }
      throw new AuthError(`未找到账号 "${alias}" 的凭据（请配置环境变量 ${prefix}_COOKIE_${suffix} 或权限为 0600 的 ${credFile}）`);
    }
    throw err;
  }

  const perm = await checkCredentialFilePermissions(credFile);
  const data = JSON.parse(await fs.readFile(credFile, 'utf8'));
  const cookie = typeof data.cookie === 'string' ? data.cookie.trim() : '';
  const token = typeof data.token === 'string' ? data.token.trim() : '';
  if (!cookie && !token) {
    if (options.allowMissing) {
      return {
        alias,
        source: `file:${credFile}`,
        cookie: '',
        token: '',
        configured: false,
        permissionWarning: perm.warning || null,
        summary() {
          return { alias, source: this.source, configured: false, cookiePreview: null, tokenPreview: null };
        },
      };
    }
    throw new AuthError(`凭据文件缺少 cookie 或 token 字段：${credFile}`);
  }

  return {
    alias,
    source: `file:${credFile}`,
    cookie,
    token,
    configured: true,
    permissionWarning: perm.warning || null,
    summary() {
      return {
        alias,
        source: this.source,
        configured: true,
        cookiePreview: cookie ? maskSecret(cookie) : null,
        tokenPreview: token ? maskSecret(token) : null,
      };
    },
  };
}

export async function listAccounts(options = {}) {
  const prefix = String(options.envPrefix || 'AUTO_PUBLISH').toUpperCase();
  const env = options.env || process.env;
  const credentialsDir = expandHome(options.credentialsDir || `~/.${prefix.toLowerCase().replace(/_/g, '-')}/accounts`);
  const map = new Map();

  if (env[`${prefix}_COOKIE`] || env[`${prefix}_TOKEN`]) {
    map.set('default', { alias: 'default', source: 'env', status: 'configured' });
  }
  const envRe = new RegExp(`^${prefix}_(?:COOKIE|TOKEN)_([A-Z0-9_]+)$`);
  for (const key of Object.keys(env)) {
    const m = key.match(envRe);
    if (m && env[key]) {
      const alias = m[1].toLowerCase().replace(/_/g, '-');
      map.set(alias, { alias, source: `env:${key}`, status: 'configured' });
    }
  }

  try {
    const entries = await fs.readdir(credentialsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const alias = entry.name.slice(0, -5);
      if (!map.has(alias)) {
        map.set(alias, { alias, source: 'file', status: 'configured' });
      }
    }
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
  }

  return Array.from(map.values()).sort((a, b) => a.alias.localeCompare(b.alias));
}

export function buildAuthHeaders(creds, userAgent = 'auto-publish/0.1.0') {
  const headers = { 'User-Agent': userAgent };
  if (creds.cookie) headers.Cookie = creds.cookie;
  if (creds.token) headers.Authorization = `Bearer ${creds.token}`;
  return headers;
}

export async function probeSession(creds, options = {}) {
  if (options.skipNetwork) {
    return {
      ok: true,
      mode: 'skipped',
      alias: creds.alias || 'default',
      checkedAt: new Date().toISOString(),
    };
  }
  if (!creds || (!creds.cookie && !creds.token)) {
    throw new AuthError('未提供有效 Cookie/Token，启动探针已中止（Exit Code 2）');
  }
  if (!options.probeUrl) {
    throw new AuthError('未指定 probeUrl，启动探针无法执行');
  }

  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? STARTUP_PROBE_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (typeof timer.unref === 'function') timer.unref();

  try {
    const res = await fetchImpl(options.probeUrl, {
      method: 'GET',
      headers: buildAuthHeaders(creds, options.userAgent),
      signal: controller.signal,
    });
    if (res.status === 401 || res.status === 403) {
      throw new AuthError(`会话探针返回 HTTP ${res.status}，请重新登录更新凭据`);
    }
    if (!res.ok) {
      throw new AuthError(`会话探针异常状态码 HTTP ${res.status}`);
    }
    const data = await res.json().catch(() => null);
    if (data && typeof data.err_no === 'number' && data.err_no !== 0) {
      throw new AuthError(`会话未登录或已失效（err_no=${data.err_no}）`);
    }
    return {
      ok: true,
      mode: 'live',
      alias: creds.alias || 'default',
      userName: data?.data?.user_name || null,
      checkedAt: new Date().toISOString(),
    };
  } catch (err) {
    if (err instanceof AuthError) throw err;
    if (err && err.name === 'AbortError') {
      throw new AuthError(`会话探针超时（>${timeoutMs}ms），已触发 Exit Code 2 熔断`);
    }
    throw new AuthError(`会话探针失败：${redactSecrets(err?.message || String(err))}`);
  } finally {
    clearTimeout(timer);
  }
}

export class HeartbeatMonitor {
  constructor(creds, options = {}) {
    this.creds = creds;
    this.intervalMs = options.intervalMs ?? HEARTBEAT_INTERVAL_MS;
    this.timeoutMs = options.timeoutMs ?? STARTUP_PROBE_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl;
    this.probeUrl = options.probeUrl;
    this.onFailure = options.onFailure;
    this.abortController = new AbortController();
    this.timer = null;
    this.failedError = null;
  }

  get signal() {
    return this.abortController.signal;
  }

  start() {
    if (this.timer || !this.probeUrl) return this;
    this.timer = setInterval(async () => {
      try {
        await probeSession(this.creds, {
          fetchImpl: this.fetchImpl,
          probeUrl: this.probeUrl,
          timeoutMs: this.timeoutMs,
        });
      } catch (err) {
        const authErr = err instanceof AuthError ? err : new AuthError(redactSecrets(err?.message || String(err)));
        this.failedError = authErr;
        this.abortController.abort(authErr);
        this.stop();
        if (typeof this.onFailure === 'function') this.onFailure(authErr);
      }
    }, this.intervalMs);
    if (typeof this.timer.unref === 'function') this.timer.unref();
    return this;
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
