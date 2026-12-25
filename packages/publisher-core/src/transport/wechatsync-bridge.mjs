import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { AuthError, EXIT_CODES, ReconcileRequiredError, PublishCoreError } from '../utils/errors.mjs';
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
});

export function buildPlatformDraftUrl(platform, draftId = null) {
  const builder = PLATFORM_DRAFT_URL_BUILDERS[String(platform || '').toLowerCase()];
  return builder ? builder(draftId) : null;
}

const CAPTCHA_OR_RISK_PATTERN = /(captcha|验证码|滑块|30003|401|403|unauthorized|not logged in|未登录)/i;
const BRIDGE_UNREACHABLE_PATTERN = /(econnrefused|not connected|bridge|websocket|9527|9528|no extension|等待扩展连接)/i;
const URL_EXTRACT_PATTERN = /https?:\/\/[^\s"'<>]+/g;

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
    token = process.env.WECHATSYNC_TOKEN || '',
    timeoutMs = 45_000,
    dryRun = true,
    signal = null,
    execImpl = defaultSpawnWechatsync,
  } = options;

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
  const finalMarkdown = title && !String(content).trimStart().startsWith('# ')
    ? `# ${title}\n\n${content}`
    : String(content || '');
  await fs.writeFile(compiledPath, finalMarkdown, 'utf8');

  const invocation = resolveDirectNodeCliInvocation(compiledPath, platform);
  const result = await execImpl(invocation.command, invocation.args, {
    env: { ...process.env, WECHATSYNC_TOKEN: String(token).trim() },
    timeoutMs,
    signal,
  });

  const combined = `${result.stdout || ''}\n${result.stderr || ''}`;
  if (CAPTCHA_OR_RISK_PATTERN.test(combined)) {
    throw new ReconcileRequiredError(
      `检测到 ${platform} 鉴权失效、验证码或风控拦截（AUTH_OR_CAPTCHA_REQUIRED），已立即熔断，请人工在独立浏览器接管。`,
      { code: 'AUTH_OR_CAPTCHA_REQUIRED', exitCode: EXIT_CODES.RECONCILE_REQUIRED }
    );
  }

  if (result.exitCode !== 0 && BRIDGE_UNREACHABLE_PATTERN.test(combined)) {
    throw new ReconcileRequiredError(
      `未检测到 ${platform} 对应的 Wechatsync 本地桥接连接，请先打开独立 Chrome（publish-pilot）并确认桥接开关已开启。`,
      { code: 'WECHATSYNC_BRIDGE_UNREACHABLE', exitCode: EXIT_CODES.RECONCILE_REQUIRED }
    );
  }

  if (result.exitCode !== 0) {
    throw new ReconcileRequiredError(
      `Wechatsync 推送 ${platform} 返回非零退出码 (${result.exitCode})：${redactSecrets(combined.trim().slice(0, 300))}`,
      { code: 'WECHATSYNC_NON_ZERO_EXIT', exitCode: EXIT_CODES.RECONCILE_REQUIRED }
    );
  }

  const urls = combined.match(URL_EXTRACT_PATTERN) || [];
  const remoteDraftUrl =
    urls.find((u) => /zhihu\.com|csdn\.net/.test(u)) || buildPlatformDraftUrl(platform, null);

  return {
    ok: true,
    simulated: false,
    platform,
    driver: 'Wechatsync',
    compiledPath,
    draftId: null,
    draftUrl: remoteDraftUrl,
    stdoutPreview: redactSecrets((result.stdout || '').trim().slice(0, 400)),
  };
}
