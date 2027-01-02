import { execFile, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AuthError,
  EXIT_CODES,
  PolicyBlockedError,
  PublishCoreError,
  ReconcileRequiredError,
  expandHome,
  redactSecrets,
} from '@auto-publish/publisher-core';

const HTTPS = ['ht', 'tps:'].join('');
const WECHAT_MP_URL = `${HTTPS}//mp.weixin.qq.com/`;

export const WECHAT_ADAPTER_CONTRACT = Object.freeze({
  platform: 'wechat',
  upstreamTool: 'baoyu-post-to-wechat',
  integrationMode: 'external-command-wrapper',
  bundlesUpstreamSource: false,
  supportsRemoteDraft: true,
  defaultDryRun: true,
});

/**
 * Auto-detect locally installed `baoyu-post-to-wechat` skill directory without bundling any upstream code.
 */
export function detectBaoyuWechatSkillDir(explicitDir = '') {
  const candidates = [];
  if (explicitDir && String(explicitDir).trim()) {
    candidates.push(expandHome(String(explicitDir).trim()));
  }
  if (process.env.BAOYU_WECHAT_SKILL_DIR) {
    candidates.push(expandHome(process.env.BAOYU_WECHAT_SKILL_DIR));
  }
  const home = os.homedir();
  candidates.push(
    path.join(home, '.claude', 'skills', 'baoyu-post-to-wechat'),
    path.join(home, '.agents', 'skills', 'baoyu-post-to-wechat'),
    path.join(home, '.gemini', 'skills', 'baoyu-post-to-wechat'),
    path.join(home, '.cursor', 'skills', 'baoyu-post-to-wechat'),
    path.join(home, '.codex', 'skills', 'baoyu-post-to-wechat'),
    path.resolve(process.cwd(), '.baoyu-skills', 'baoyu-post-to-wechat')
  );

  for (const dir of candidates) {
    if (!dir) continue;
    const apiScript = path.join(dir, 'scripts', 'wechat-api.ts');
    const articleScript = path.join(dir, 'scripts', 'wechat-article.ts');
    if (existsSync(apiScript) || existsSync(articleScript)) {
      return {
        found: true,
        skillDir: dir,
        apiScript: existsSync(apiScript) ? apiScript : null,
        articleScript: existsSync(articleScript) ? articleScript : null,
        candidatesChecked: candidates,
      };
    }
  }

  return {
    found: false,
    skillDir: '',
    apiScript: null,
    articleScript: null,
    candidatesChecked: candidates,
  };
}

/**
 * Parse WeChat draft `media_id` from baoyu-post-to-wechat stdout/stderr.
 */
export function parseWechatMediaId(output = '') {
  const text = String(output || '');
  const patterns = [
    /"media_id"\s*:\s*"([^"]+)"/i,
    /media_id\s*[:=]\s*([a-zA-Z0-9_-]{8,})/i,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m && m[1]) return m[1].trim();
  }
  return null;
}

/**
 * Build command descriptor for invoking an externally installed baoyu-post-to-wechat skill/CLI.
 * Does NOT bundle or copy any upstream source code.
 */
export function buildExternalWechatCommand(options = {}) {
  if (!options.markdownPath) {
    throw new PublishCoreError('wechat-adapter 需要提供 markdownPath', {
      code: 'MISSING_MARKDOWN',
      exitCode: EXIT_CODES.POLICY_BLOCKED,
    });
  }

  const resolvedMd = path.resolve(options.markdownPath);
  const method = String(options.method || 'api').toLowerCase();
  const theme = String(options.theme || 'default').trim() || 'default';
  const color = String(options.color || '').trim();
  const dryRun = options.dryRun !== false;

  // Backward-compatible thin descriptor when dryRun and no explicit skillDir/live mode requested
  if (dryRun && !options.useSkillScripts) {
    const args = ['--markdown', resolvedMd];
    if (options.account) args.push('--account', String(options.account));
    if (options.mode === 'publish') args.push('--submit');
    args.push('--dry-run');
    return {
      command: options.externalBin || 'baoyu-post-to-wechat',
      args,
      dryRun: true,
      note: '仅生成外部命令调用描述符；实际执行需由宿主环境已安装的 baoyu-post-to-wechat 提供。',
    };
  }

  const detected = detectBaoyuWechatSkillDir(options.skillDir || '');
  const scriptPath = method === 'browser' ? detected.articleScript : detected.apiScript;
  if (!detected.found || !scriptPath) {
    throw new PublishCoreError(
      `未在本机找到 baoyu-post-to-wechat 脚本目录（已检查：${detected.candidatesChecked.slice(0, 4).join(' ; ')}）。请在 Studio 设置中填写技能目录路径。`,
      { code: 'WECHAT_SKILL_NOT_FOUND', exitCode: EXIT_CODES.ERROR }
    );
  }

  let runner = options.bunBin || (process.platform === 'win32' ? 'bun.exe' : 'bun');
  let prefixArgs = [];
  if (!options.bunBin && !options.execImpl) {
    let bunFound = false;
    const probe = spawnSync(runner, ['--version'], { windowsHide: true, timeout: 2000 });
    if (!probe.error && probe.status === 0) {
      bunFound = true;
    } else if (process.platform === 'win32') {
      const homeBun = path.join(os.homedir(), '.bun', 'bin', 'bun.exe');
      if (existsSync(homeBun)) {
        runner = homeBun;
        bunFound = true;
      }
    }
    if (!bunFound) {
      if (process.platform === 'win32') {
        const npxCli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npx-cli.js');
        if (existsSync(npxCli)) {
          runner = process.execPath;
          prefixArgs = [npxCli, '-y', 'bun'];
        } else {
          runner = 'npx.cmd';
          prefixArgs = ['-y', 'bun'];
        }
      } else {
        runner = 'npx';
        prefixArgs = ['-y', 'bun'];
      }
    }
  }
  let scriptArgs;
  if (method === 'browser') {
    scriptArgs = [scriptPath, '--markdown', resolvedMd, '--theme', theme];
    if (color) scriptArgs.push('--color', color);
    if (options.noCite) scriptArgs.push('--no-cite');
  } else {
    scriptArgs = [scriptPath, resolvedMd, '--theme', theme];
    if (color) scriptArgs.push('--color', color);
    if (options.title) scriptArgs.push('--title', String(options.title));
    if (options.summary) scriptArgs.push('--summary', String(options.summary));
    if (options.author) scriptArgs.push('--author', String(options.author));
    if (options.coverImage) {
      const rawCover = String(options.coverImage).trim();
      const resolvedCover = /^https?:\/\//i.test(rawCover)
        ? rawCover
        : path.resolve(path.dirname(resolvedMd), rawCover);
      scriptArgs.push('--cover', resolvedCover);
    }
    if (options.sourceUrl) scriptArgs.push('--source-url', String(options.sourceUrl));
    if (options.account) scriptArgs.push('--account', String(options.account));
    if (options.noCite) scriptArgs.push('--no-cite');
    if (method === 'remote-api') scriptArgs.push('--remote');
  }

  return {
    command: runner,
    args: [...prefixArgs, ...scriptArgs],
    method,
    scriptPath,
    skillDir: detected.skillDir,
    dryRun,
    note: `通过外部已安装的 baoyu-post-to-wechat (${method}) 写入微信公众号草稿箱（不修改原稿）。`,
  };
}

function defaultExecFile(command, args, { timeoutMs, signal, cwd }) {
  return new Promise((resolve, reject) => {
    let onAbort = null;
    const cleanup = () => {
      if (signal && onAbort) {
        signal.removeEventListener('abort', onAbort);
        onAbort = null;
      }
    };
    const child = execFile(
      command,
      args,
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        shell: false,
      },
      (err, stdout, stderr) => {
        cleanup();
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
          return;
        }
        resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
      }
    );
    if (signal) {
      onAbort = () => {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
      };
      if (signal.aborted) {
        onAbort();
        cleanup();
      } else {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    }
  });
}

const WECHAT_IP_ERRCODE_PATTERN =
  /"errcode"\s*:\s*40164\b|\berrcode\s*[:=]\s*40164\b|invalid\s*ip|not\s*in\s*whitelist|IP\s*白名单/i;
const WECHAT_AUTH_ERRCODE_PATTERN =
  /"errcode"\s*:\s*(?:40001|40013|40125)\b|\berrcode\s*[:=]\s*(?:40001|40013|40125)\b|invalid\s*(?:appid|appsecret|credential)|missing.*WECHAT_APP/i;
const WECHAT_SUCCESS_OUTPUT_ERRCODE_PATTERN =
  /"errcode"\s*:\s*(?:40164|40001|40013|40125)\b|\berrcode\s*[:=]\s*(?:40164|40001|40013|40125)\b/i;

function extractReadableWechatError(err) {
  const stderr = redactSecrets(String(err?.stderr || '').trim());
  const stdout = redactSecrets(String(err?.stdout || '').trim());
  const rawMsg = redactSecrets(String(err?.message || '').trim());
  // Node execFile prefixes err.message with the full command line ("Command failed: <400+ chars>\n<stderr>").
  // Strip that long command-line header so the actual failure reason from stderr/stdout is never truncated away.
  const strippedMsg = rawMsg.replace(/^Command failed:[^\n]*\n?/i, '').trim();
  const preferred = [stderr, stdout].filter(Boolean).join('\n').trim() || strippedMsg || rawMsg;
  if (preferred.length <= 800) return preferred;
  return `...${preferred.slice(-790)}`;
}

function classifyWechatExecError(err) {
  const combined = redactSecrets(
    [err?.stderr, err?.stdout, err?.message].filter(Boolean).join('\n')
  );
  const detail = extractReadableWechatError(err);

  if (WECHAT_IP_ERRCODE_PATTERN.test(combined)) {
    return new PolicyBlockedError(
      `微信公众号接口拒绝当前出口 IP（errcode 40164）：请在公众号后台添加 IP 白名单或改用 remote-api 模式。\n${detail}`,
      [{ level: 'ERROR', code: 'WECHAT_IP_NOT_ALLOWLISTED', field: 'wechat', message: '出口 IP 不在微信公众号白名单内' }]
    );
  }
  if (WECHAT_AUTH_ERRCODE_PATTERN.test(combined)) {
    return new AuthError(`微信公众号 API 凭据无效或缺失：${detail}`, {
      code: 'WECHAT_AUTH_FAILED',
    });
  }
  if (/"errcode"\s*:\s*45003\b|\berrcode\s*[:=]\s*45003\b|title\s*size\s*out\s*of\s*limit/i.test(combined)) {
    return new PolicyBlockedError(
      `微信公众号标题超过 64 字节上限（errcode 45003），请在工作台缩短标题后重试。\n${detail}`,
      [{ level: 'ERROR', code: 'WECHAT_TITLE_TOO_LONG', field: 'title', message: '微信公众号标题超过 64 字节上限' }]
    );
  }
  if (/"errcode"\s*:\s*45004\b|\berrcode\s*[:=]\s*45004\b|description\s*size\s*out\s*of\s*limit/i.test(combined)) {
    return new PolicyBlockedError(
      `微信公众号摘要超过 120 字节上限（errcode 45004），请在工作台缩短摘要后重试。\n${detail}`,
      [{ level: 'ERROR', code: 'WECHAT_DIGEST_TOO_LONG', field: 'brief', message: '微信公众号摘要超过 120 字节上限' }]
    );
  }
  if (/No cover image|cover image.*required/i.test(combined)) {
    return new PolicyBlockedError(
      `微信公众号 API 模式必须提供封面图：请在工作台「元信息与封面图微调」中选择或填写封面图，或在正文中包含配图。\n${detail}`,
      [{ level: 'ERROR', code: 'WECHAT_COVER_REQUIRED', field: 'coverImage', message: '微信公众号 API 模式缺少封面图' }]
    );
  }
  if (/ENOENT|not\s*recognized|command\s*not\s*found/i.test(combined)) {
    return new PublishCoreError(
      `未找到 bun 运行时或 baoyu-post-to-wechat 入口：请确认已安装 bun 并配置技能目录。\n${detail}`,
      { code: 'WECHAT_SKILL_NOT_FOUND', exitCode: EXIT_CODES.ERROR }
    );
  }
  if (err?.killed || err?.signal === 'SIGTERM' || err?.code === 'ETIMEDOUT' || /\bETIMEDOUT\b/i.test(combined)) {
    return new ReconcileRequiredError(
      '微信公众号草稿推送超时，远端草稿箱可能已生成草稿，已转入 PENDING_RECONCILE 禁止盲目重推。',
      { code: 'WECHAT_TIMEOUT_RECONCILE' }
    );
  }
  return new PublishCoreError(`微信公众号草稿推送失败：${detail}`, {
    code: 'WECHAT_PUSH_FAILED',
    exitCode: EXIT_CODES.ERROR,
  });
}

/**
 * Live external wrapper around locally installed `baoyu-post-to-wechat`.
 * Writes strictly to the WeChat Official Account Draft Box and returns `draftId` (`media_id`).
 */
export class WechatDraftAdapter {
  constructor(options = {}) {
    this.method = options.method || 'api';
    this.theme = options.theme || 'default';
    this.color = options.color || '';
    this.skillDir = options.skillDir || '';
    this.author = options.author || '';
  }

  async pushDraft(options = {}) {
    const dryRun = options.dryRun !== false;
    const method = options.method || this.method;
    const theme = options.theme || this.theme;
    const color = options.color ?? this.color;
    const skillDir = options.skillDir || this.skillDir;
    const author = options.author || this.author;
    const timeoutMs = options.timeoutMs ?? 60_000;

    const invocation = buildExternalWechatCommand({
      ...options,
      method,
      theme,
      color,
      skillDir,
      author,
      dryRun,
      useSkillScripts: !dryRun,
    });

    if (dryRun) {
      return {
        ok: true,
        platform: 'wechat',
        simulated: true,
        method,
        draftId: null,
        draftUrl: WECHAT_MP_URL,
        contract: WECHAT_ADAPTER_CONTRACT,
        invocation,
      };
    }

    const execImpl = options.execImpl || defaultExecFile;
    if (typeof options.onBeforeRequest === 'function') options.onBeforeRequest();
    const leaseTimer =
      typeof options.onBeforeRequest === 'function'
        ? setInterval(() => {
            try { options.onBeforeRequest(); } catch { /* ignore */ }
          }, 10_000)
        : null;
    if (leaseTimer?.unref) leaseTimer.unref();

    let execOut;
    try {
      execOut = await execImpl(invocation.command, invocation.args, {
        timeoutMs,
        signal: options.signal,
        cwd: options.cwd || path.dirname(path.resolve(options.markdownPath)),
      });
    } catch (err) {
      throw classifyWechatExecError(err);
    } finally {
      if (leaseTimer) clearInterval(leaseTimer);
    }

    const combinedOut = `${execOut?.stdout || ''}\n${execOut?.stderr || ''}`;
    if (WECHAT_SUCCESS_OUTPUT_ERRCODE_PATTERN.test(combinedOut)) {
      throw classifyWechatExecError({ message: combinedOut });
    }

    const mediaId = parseWechatMediaId(combinedOut);
    if ((method === 'api' || method === 'remote-api') && !mediaId) {
      const snippet = redactSecrets(combinedOut).trim().slice(0, 260);
      throw new ReconcileRequiredError(
        `微信公众号草稿推送进程虽返回退出码 0，但未解析到草稿 media_id（可能草稿箱已存在同名草稿被静默跳过，或接口未返回结果）。请检查草稿箱或更换标题后重试。${snippet ? `\n输出摘要：${snippet}` : ''}`,
        { code: 'WECHAT_MISSING_MEDIA_ID' }
      );
    }
    return {
      ok: true,
      platform: 'wechat',
      simulated: false,
      method,
      draftId: mediaId,
      draftUrl: WECHAT_MP_URL,
      contract: WECHAT_ADAPTER_CONTRACT,
      invocation: {
        command: invocation.command,
        method: invocation.method,
        skillDir: invocation.skillDir,
      },
      outputPreview: redactSecrets(combinedOut).slice(0, 500),
    };
  }
}

export async function runWechatAdapter(options = {}) {
  if (options.dryRun === false) {
    const adapter = new WechatDraftAdapter(options);
    return adapter.pushDraft(options);
  }
  const cmd = buildExternalWechatCommand(options);
  return {
    ok: true,
    platform: 'wechat',
    simulated: true,
    contract: WECHAT_ADAPTER_CONTRACT,
    invocation: cmd,
  };
}
