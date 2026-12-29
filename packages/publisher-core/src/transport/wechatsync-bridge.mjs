import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AuthError, EXIT_CODES, PolicyBlockedError, ReconcileRequiredError, PublishCoreError } from '../utils/errors.mjs';
import { sha256 } from '../utils/content.mjs';
import { redactSecrets } from '../utils/redact.mjs';

export const PLATFORM_DRAFT_URL_BUILDERS = Object.freeze({
  juejin: (draftId) =>
    draftId
      ? `https://juejin.cn/editor/drafts/${draftId}`
      : 'https://juejin.cn/creator/content/article/drafts',
  zhihu: (draftId) =>
    draftId
      ? `https://zhuanlan.zhihu.com/p/${draftId}/edit`
      : 'https://www.zhihu.com/creator/manage/creation/all',
  csdn: (draftId) =>
    draftId
      ? `https://editor.csdn.net/md?articleId=${draftId}`
      : 'https://mp.csdn.net/mp_blog/manage/article',
  wechat: () => 'https://mp.weixin.qq.com/',
  devto: () => 'https://dev.to/dashboard',
});

export function buildPlatformDraftUrl(platform, draftId = null) {
  const builder = PLATFORM_DRAFT_URL_BUILDERS[String(platform || '').toLowerCase()];
  return builder ? builder(draftId) : null;
}

const TOKEN_MISMATCH_PATTERN = /(token\s*不匹配|token\s*mismatch|invalid\s*token)/i;
const CAPTCHA_OR_RISK_PATTERN =
  /(captcha|验证码|滑块|\b30003\b|(?:http|status|code|error)[\s:=]+(?:401|403)\b|unauthorized|not logged in|未登录|请先登录|登录已过期|登录失效)/i;
const STRICT_RISK_ON_ZERO_EXIT = /(captcha|验证码|滑块|not logged in|未登录|请先登录|登录已过期|登录失效)/i;
const ZERO_EXIT_POLICY_PATTERN = /(?:标题过长|标题不能为空|正文不能为空|内容为空|shorten the title)/i;
const ZERO_EXIT_FAILURE_PATTERN =
  /(?:✗|✖|❌|同步失败|上传失败|发布失败|保存草稿失败|未找到[^\n]*账号|找不到[^\n]*账号|账号未登录|sync\s+failed|0\s*成功\s*,\s*[1-9]\d*\s*失败|\b0\/\d+\s*(?:成功|succeeded|synced))/i;
const BRIDGE_UNREACHABLE_PATTERN =
  /(econnrefused|not connected|bridge|websocket|9527|9528|no extension|等待扩展连接)/i;
const URL_EXTRACT_PATTERN = /https?:\/\/[^\s"'<>]+/g;

export function defaultWechatsyncConfigPath() {
  return path.join(os.homedir(), '.wechatsync', 'config.json');
}

/**
 * Resolve Wechatsync bridge token with priority:
 * 1. Local Wechatsync pairing file (`~/.wechatsync/config.json`, synced via `wechatsync pair`)
 * 2. Environment variables (`WECHATSYNC_TOKEN` / `MCP_TOKEN`)
 */
export function resolveWechatsyncToken(options = {}) {
  const configPath = options.configPath || defaultWechatsyncConfigPath();
  const env = options.env || process.env;
  try {
    if (existsSync(configPath)) {
      const raw = readFileSync(configPath, 'utf8');
      const parsed = JSON.parse(raw);
      const fileToken = String(parsed?.token || parsed?.mcpToken || parsed?.bridgeToken || '').trim();
      if (fileToken) {
        return { token: fileToken, source: 'wechatsync_pair_file', configPath };
      }
    }
  } catch {
    // ignore unreadable or malformed local pairing file and fall back to env
  }
  const envToken = String(env.WECHATSYNC_TOKEN || env.MCP_TOKEN || '').trim();
  if (envToken) {
    return { token: envToken, source: 'env', configPath };
  }
  return { token: '', source: 'none', configPath };
}

/**
 * Resolve a local JS entrypoint for `@wechatsync/cli` or `npx-cli.js` so we can spawn
 * `process.execPath` directly with `shell: false` (eliminating Windows cmd.exe injection).
 */
export function resolveDirectNodeCliInvocation(compiledPath, platform) {
  const candidates = [
    path.resolve(process.cwd(), 'node_modules', '@wechatsync', 'cli', 'dist', 'index.js'),
    path.resolve(process.cwd(), 'node_modules', '@wechatsync', 'cli', 'bin', 'wechatsync.js'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return {
        command: process.execPath,
        args: [candidate, 'sync', compiledPath, '-p', platform],
      };
    }
  }
  const npmDir = path.dirname(process.execPath);
  const npxCliJs = path.join(npmDir, 'node_modules', 'npm', 'bin', 'npx-cli.js');
  if (existsSync(npxCliJs)) {
    return {
      command: process.execPath,
      args: [npxCliJs, '-y', '@wechatsync/cli', 'sync', compiledPath, '-p', platform],
    };
  }
  // POSIX fallback (still strictly shell: false)
  return {
    command: 'npx',
    args: ['-y', '@wechatsync/cli', 'sync', compiledPath, '-p', platform],
  };
}

function defaultSpawnWechatsync(command, args, { env, timeoutMs, signal }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env,
      shell: false,
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let settled = false;

    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(result);
    };

    const killChild = () => {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      if (process.platform === 'win32' && child.pid) {
        try {
          spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], {
            shell: false,
            windowsHide: true,
          });
        } catch {
          // ignore
        }
      }
    };

    const timer = setTimeout(() => {
      killChild();
      finish(
        new ReconcileRequiredError(
          `Wechatsync 推送超时（>${timeoutMs}ms），远端草稿状态未知，已转入 PENDING_RECONCILE 禁止盲目重试。`,
          { code: 'WECHATSYNC_TIMEOUT', exitCode: EXIT_CODES.RECONCILE_REQUIRED }
        )
      );
    }, timeoutMs);

    const onAbort = () => {
      killChild();
      finish(
        new ReconcileRequiredError('Wechatsync 推送被上级 AbortSignal 中止，请核验远端草稿箱状态。', {
          code: 'WECHATSYNC_ABORTED',
          exitCode: EXIT_CODES.RECONCILE_REQUIRED,
        })
      );
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      finish(
        new PublishCoreError(`启动外部 @wechatsync/cli 失败：${redactSecrets(err.message)}`, {
          code: 'WECHATSYNC_SPAWN_ERROR',
          exitCode: EXIT_CODES.ERROR,
        })
      );
    });
    child.on('close', (code) => {
      finish(null, { exitCode: code ?? 1, stdout, stderr });
    });
  });
}

const COMPILED_CACHE_FILE_PATTERN = /^(zhihu|csdn|juejin|wechat)-[a-f0-9]{16}\.md$/;

/**
 * Safely prune stale compiled markdown files in `.cache/compiled/`.
 * - Never deletes `excludeFileName` or files newer than `minKeepAgeMs` (protects in-flight jobs).
 * - Uses `lstat` to skip symlinks and non-regular files, and strictly matches our generated filename pattern.
 */
export async function pruneCompiledCache(compiledDir, options = {}) {
  const {
    maxFiles = 50,
    maxAgeMs = 7 * 24 * 60 * 60 * 1000,
    minKeepAgeMs = 10 * 60 * 1000,
    excludeFileName = null,
    nowMs = Date.now(),
  } = options;
  if (!compiledDir) return { deleted: 0, kept: 0 };

  let entries;
  try {
    entries = await fs.readdir(compiledDir, { withFileTypes: true });
  } catch {
    return { deleted: 0, kept: 0 };
  }

  const candidates = [];
  for (const ent of entries) {
    if (!COMPILED_CACHE_FILE_PATTERN.test(ent.name)) continue;
    const fullPath = path.join(compiledDir, ent.name);
    let st;
    try {
      st = await fs.lstat(fullPath);
    } catch {
      continue;
    }
    if (!st.isFile() || st.isSymbolicLink()) continue;
    candidates.push({ name: ent.name, fullPath, mtimeMs: st.mtimeMs });
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

  let deleted = 0;
  let kept = 0;
  for (let i = 0; i < candidates.length; i += 1) {
    const item = candidates[i];
    const ageMs = nowMs - item.mtimeMs;
    const isProtected = item.name === excludeFileName || ageMs < minKeepAgeMs;
    const shouldEvict = !isProtected && (ageMs > maxAgeMs || i >= maxFiles);
    if (shouldEvict) {
      try {
        await fs.unlink(item.fullPath);
        deleted += 1;
      } catch {
        kept += 1;
      }
    } else {
      kept += 1;
    }
  }
  return { deleted, kept };
}

/**
 * Thin external bridge runner for `@wechatsync/cli` (zero GPL-3.0 source bundled).
 * - Always writes compiled content (including `# title` H1) to `.cache/compiled/` so original Markdown is untouched.
 * - Strictly invokes child process with `shell: false` and never passes untrusted title via `-t` CLI args.
 */
export async function runWechatsyncDraft(options = {}) {
  const {
    platform,
    markdownPath,
    title = '',
    content = '',
    compiledDir = path.resolve(process.cwd(), '.cache', 'compiled'),
    token: explicitToken,
    timeoutMs = 45_000,
    dryRun = true,
    signal = null,
    execImpl = defaultSpawnWechatsync,
  } = options;
  const resolvedTokenInfo =
    explicitToken !== undefined
      ? { token: String(explicitToken || '').trim(), source: 'explicit' }
      : resolveWechatsyncToken();
  const token = resolvedTokenInfo.token;

  if (!platform) {
    throw new PublishCoreError('Wechatsync 推送缺少 platform 参数', { exitCode: EXIT_CODES.ERROR });
  }

  const hash = sha256(`${platform}:${markdownPath || ''}:${title}:${content}`).slice(0, 16);
  const compiledPath = path.join(compiledDir, `${platform}-${hash}.md`);

  if (dryRun) {
    return {
      ok: true,
      simulated: true,
      platform,
      driver: 'Wechatsync',
      compiledPath,
      draftId: null,
      draftUrl: buildPlatformDraftUrl(platform, null),
      commandPreview: `wechatsync sync "${compiledPath}" -p ${platform}`,
    };
  }

  if (!token || !String(token).trim()) {
    throw new AuthError(
      '未配置 WECHATSYNC_TOKEN（请将其写入 .env 并在独立 Chrome 的 Wechatsync 扩展中开启本地桥接）。',
      { code: 'MISSING_WECHATSYNC_TOKEN', exitCode: EXIT_CODES.AUTH_FAILED }
    );
  }

  await fs.mkdir(compiledDir, { recursive: true });
  const cleanTitle = String(title || '').replace(/\r?\n+/g, ' ').trim();
  const normalizedContent = String(content || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  let finalMarkdown = normalizedContent;
  if (cleanTitle) {
    if (/^\s*#\s+[^\n]*/.test(normalizedContent)) {
      finalMarkdown = normalizedContent.replace(/^\s*#\s+[^\n]*/, () => `# ${cleanTitle}`);
    } else if (/^\s*@\[toc\][ \t]*\n+\s*#\s+[^\n]*/i.test(normalizedContent)) {
      const rest = normalizedContent.replace(/^\s*@\[toc\][ \t]*\n+\s*#\s+[^\n]*\n*/i, '');
      finalMarkdown = `# ${cleanTitle}\n\n@[toc]\n\n${rest}`;
    } else {
      finalMarkdown = `# ${cleanTitle}\n\n${normalizedContent}`;
    }
  }
  await fs.writeFile(compiledPath, finalMarkdown, 'utf8');

  const invocation = resolveDirectNodeCliInvocation(compiledPath, platform);
  const childEnv = { ...process.env, WECHATSYNC_TOKEN: String(token).trim() };
  delete childEnv.MCP_TOKEN;
  let result;
  try {
    result = await execImpl(invocation.command, invocation.args, {
      env: childEnv,
      timeoutMs,
      signal,
    });
  } finally {
    await pruneCompiledCache(compiledDir, { excludeFileName: path.basename(compiledPath) }).catch(() => {});
  }

  const combined = `${result.stdout || ''}\n${result.stderr || ''}`;
  const combinedWithoutUrls = combined.replace(URL_EXTRACT_PATTERN, '');
  const snippet = redactSecrets(combined.trim().slice(0, 400));

  if (result.exitCode !== 0 && TOKEN_MISMATCH_PATTERN.test(combinedWithoutUrls)) {
    throw new AuthError(
      `Wechatsync 扩展已连接，但 Token 与环境变量 WECHATSYNC_TOKEN 不匹配（请检查是否同时在日常浏览器和独立浏览器开启了同步桥接，或更新 .env 中的 WECHATSYNC_TOKEN）。${snippet ? ` 详情：${snippet}` : ''}`,
      { code: 'WECHATSYNC_TOKEN_MISMATCH', exitCode: EXIT_CODES.AUTH_FAILED }
    );
  }

  if (result.exitCode !== 0 && BRIDGE_UNREACHABLE_PATTERN.test(combinedWithoutUrls)) {
    throw new ReconcileRequiredError(
      `未检测到 ${platform} 对应的 Wechatsync 本地桥接连接，请先打开独立 Chrome（publish-pilot）并确认桥接开关已开启。${snippet ? ` 详情：${snippet}` : ''}`,
      { code: 'WECHATSYNC_BRIDGE_UNREACHABLE', exitCode: EXIT_CODES.RECONCILE_REQUIRED }
    );
  }

  if (
    (result.exitCode !== 0 && CAPTCHA_OR_RISK_PATTERN.test(combinedWithoutUrls)) ||
    (result.exitCode === 0 && STRICT_RISK_ON_ZERO_EXIT.test(combinedWithoutUrls))
  ) {
    throw new ReconcileRequiredError(
      `检测到 ${platform} 鉴权失效、验证码或风控拦截（AUTH_OR_CAPTCHA_REQUIRED），已立即熔断，请人工在独立浏览器接管。${snippet ? ` 详情：${snippet}` : ''}`,
      { code: 'AUTH_OR_CAPTCHA_REQUIRED', exitCode: EXIT_CODES.RECONCILE_REQUIRED }
    );
  }

  if (result.exitCode !== 0) {
    throw new ReconcileRequiredError(
      `Wechatsync 推送 ${platform} 返回非零退出码 (${result.exitCode})：${snippet}`,
      { code: 'WECHATSYNC_NON_ZERO_EXIT', exitCode: EXIT_CODES.RECONCILE_REQUIRED }
    );
  }

  if (ZERO_EXIT_POLICY_PATTERN.test(combinedWithoutUrls)) {
    throw new PolicyBlockedError(
      `Wechatsync 推送 ${platform} 被平台内容规则拦截：${snippet}`,
      [{ level: 'ERROR', code: 'WECHATSYNC_CONTENT_REJECTED', field: 'title', message: snippet }]
    );
  }

  if (ZERO_EXIT_FAILURE_PATTERN.test(combinedWithoutUrls)) {
    throw new ReconcileRequiredError(
      `Wechatsync 推送 ${platform} 虽返回退出码 0，但输出包含失败信号（0 成功 / 同步失败），请核验远端草稿箱与登录态：${snippet}`,
      { code: 'WECHATSYNC_SYNC_FAILED', exitCode: EXIT_CODES.RECONCILE_REQUIRED }
    );
  }

  const urls = combined.match(URL_EXTRACT_PATTERN) || [];
  const remoteDraftUrl =
    urls.find((u) => /zhihu\.com|csdn\.net/.test(u)) || buildPlatformDraftUrl(platform, null);
  const extractedDraftId =
    platform === 'csdn'
      ? remoteDraftUrl?.match(/[?&]articleId=(\d+)/i)?.[1] || null
      : platform === 'zhihu'
        ? remoteDraftUrl?.match(/\/p\/(\d+)\/edit/i)?.[1] || null
        : null;

  return {
    ok: true,
    simulated: false,
    platform,
    driver: 'Wechatsync',
    compiledPath,
    draftId: extractedDraftId,
    draftUrl: remoteDraftUrl,
    stdoutPreview: redactSecrets((result.stdout || '').trim().slice(0, 400)),
  };
}
