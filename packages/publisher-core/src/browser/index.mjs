import path from 'node:path';
import { BrowserSecurityError } from '../utils/errors.mjs';
import { expandHome } from '../utils/fs.mjs';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/**
 * Strictly validate that a CDP / Playwright remote debugging endpoint binds ONLY to loopback (127.0.0.1 / localhost).
 * Rejects 0.0.0.0, LAN IPs, or public URLs to enforce the security redline.
 *
 * @param {string} endpointOrHost
 * @returns {{ ok: true, host: string, port: number | null, endpoint: string }}
 */
export function assertLoopbackCdpEndpoint(endpointOrHost) {
  const raw = String(endpointOrHost || '').trim();
  if (!raw) {
    throw new BrowserSecurityError('CDP 调试端点不能为空');
  }
  const normalized = /^https?:\/\/|^ws:\/\/|^wss:\/\//i.test(raw) ? raw : `http://${raw}`;
  let parsed;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new BrowserSecurityError(`无效的 CDP 调试端点地址：${raw}`);
  }
  const host = parsed.hostname.toLowerCase();
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new BrowserSecurityError(
      `安全红线阻断：CDP 调试端口必须锁定回环地址（127.0.0.1 / localhost），拒绝绑定到 ${host}`,
      { endpoint: raw, host }
    );
  }
  return {
    ok: true,
    host,
    port: parsed.port ? Number(parsed.port) : null,
    endpoint: raw,
  };
}

/**
 * Build Chrome 136+ isolated profile launch arguments.
 * Chrome 136+ requires an explicit non-default --user-data-dir when enabling --remote-debugging-port.
 *
 * @param {{
 *   profileDir?: string,
 *   platform?: string,
 *   port?: number,
 *   host?: string,
 * }} [options]
 */
export function buildIsolatedChromeArgs(options = {}) {
  const host = options.host || '127.0.0.1';
  const port = options.port ?? 9222;
  assertLoopbackCdpEndpoint(`${host}:${port}`);

  const platform = options.platform || 'default';
  const profileDir = path.resolve(
    expandHome(options.profileDir || `chrome-profile/${platform}`)
  );

  return {
    host,
    port,
    profileDir,
    args: [
      `--user-data-dir=${profileDir}`,
      `--remote-debugging-address=${host}`,
      `--remote-debugging-port=${port}`,
      '--no-first-run',
      '--no-default-browser-check',
    ],
  };
}
