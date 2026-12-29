import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EXIT_CODES } from './errors.mjs';
import { redactSecrets } from './redact.mjs';

const CREATOR_URLS = Object.freeze({
  juejin: 'https://juejin.cn/creator/content/article/drafts',
  zhihu: 'https://www.zhihu.com/creator',
  csdn: 'https://mp.csdn.net/',
  wechat: 'https://mp.weixin.qq.com/',
  devto: 'https://dev.to/dashboard',
});

const PLATFORM_DISPLAY_NAMES = Object.freeze({
  juejin: '稀土掘金',
  zhihu: '知乎',
  csdn: 'CSDN',
  wechat: '微信公众号',
  devto: 'Dev.to',
  hexo: 'Hexo 博客',
  medium: 'Medium',
  reddit: 'Reddit',
  hn: 'Hacker News',
});

function formatPlatformLabel(platform) {
  const key = String(platform || '').toLowerCase();
  return PLATFORM_DISPLAY_NAMES[key] || (platform ? String(platform) : '平台');
}

/**
 * Cross-platform auto-detection of local Google Chrome / Chromium executable path.
 */
export function detectChromeExecutablePath(platform = process.platform, env = process.env) {
  const candidates = [];
  if (env.CHROME_PATH) candidates.push(env.CHROME_PATH);

  if (platform === 'win32') {
    candidates.push(
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
    );
    if (env.LOCALAPPDATA) {
      candidates.push(path.join(env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'));
    }
  } else if (platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      path.join(os.homedir(), 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome')
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser'
    );
  }

  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) {
      return {
        detectedPath: candidate,
        exists: true,
        platform,
        candidatesChecked: candidates,
      };
    }
  }

  return {
    detectedPath: candidates[0] || '',
    exists: false,
    platform,
    candidatesChecked: candidates,
  };
}

export function buildChromeLaunchCommand(options = {}) {
  const platform = options.platform || process.platform;
  const chromePath =
    (options.chromeExecutablePath && String(options.chromeExecutablePath).trim()) ||
    detectChromeExecutablePath(platform).detectedPath ||
    (platform === 'win32'
      ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
      : 'google-chrome');
  const profileDir =
    (options.chromeProfileDir && String(options.chromeProfileDir).trim()) ||
    path.join(os.homedir(), '.auto-publish', 'chrome-profiles', 'publish-pilot');

  if (platform === 'win32') {
    return `Start-Process "${chromePath}" -ArgumentList '--user-data-dir=${profileDir}', '--no-first-run'`;
  }
  return `"${chromePath}" --user-data-dir="${profileDir}" --no-first-run &`;
}

/**
 * Convert any low-level error into a user-friendly, structured ActionableDiagnosis
 * shared by CLI, WebUI diagnostic cards, and conversational Agent MCP tools.
 */
export function diagnosePublishError(err, context = {}) {
  const platform = String(context.platform || '').toLowerCase();
  const platformLabel = formatPlatformLabel(platform);
  const code = String(err?.code || 'INTERNAL_ERROR');
  const issues = Array.isArray(err?.details?.issues) ? err.details.issues : [];
  const exitCode = typeof err?.exitCode === 'number' ? err.exitCode : EXIT_CODES.ERROR;
  const rawMessage = redactSecrets(String(err?.message || err || ''));
  const helpUrl = context.draftUrl || CREATOR_URLS[platform] || null;
  const useIsolatedChrome =
    context.useIsolatedChrome !== undefined ? Boolean(context.useIsolatedChrome) : true;
  const browserLabel = useIsolatedChrome ? '独立 Chrome（publish-pilot）窗口' : '当前 Chrome 浏览器';
  const chromeLaunchCmd = useIsolatedChrome
    ? buildChromeLaunchCommand({
        chromeExecutablePath: context.chromeExecutablePath,
        chromeProfileDir: context.chromeProfileDir,
      })
    : null;

  if (
    code === 'WECHATSYNC_CONTENT_REJECTED' ||
    issues.some((i) => i?.code === 'WECHATSYNC_CONTENT_REJECTED')
  ) {
    return {
      errorCode: 'WECHATSYNC_CONTENT_REJECTED',
      exitCode: EXIT_CODES.POLICY_BLOCKED,
      severity: 'fix_metadata_or_content',
      title: `${platformLabel} 拒绝了本次草稿内容（标题或正文不合规）`,
      cause: 'Wechatsync 桥接已连通，但目标平台拦截了文章内容（最常见原因：CSDN 标题超过 100 加权字符即 50 个汉字，或标题/正文为空）。',
      steps: [
        '点击下方「临时调整元信息并重检」，在「元信息微调 → 标题」中精简标题（CSDN 上限 100 加权字符 / 约 50 汉字）',
        '确认编译后正文不为空且不含平台禁止字段，重新预检后再次推送（原始 Markdown 文件不会被修改）',
      ],
      quickAction: { type: 'edit_overrides', label: '修改标题/元信息并重检' },
      copyCommand: null,
      helpUrl,
      detail: rawMessage,
    };
  }

  if (code === 'WECHATSYNC_SYNC_FAILED') {
    return {
      errorCode: code,
      exitCode: EXIT_CODES.RECONCILE_REQUIRED,
      severity: 'reconcile_required',
      title: `${platformLabel} 同步助手返回失败信号（0 成功）`,
      cause: 'Wechatsync CLI 返回了退出码 0，但输出包含「同步失败 / 0 成功 / 未找到账号」信号，可能因浏览器内对应平台登录态失效或草稿箱异常。',
      steps: [
        `在${browserLabel}中打开${platformLabel}创作者中心，确认账号已登录且能正常新建草稿`,
        '先检查草稿箱是否意外生成了半成品草稿',
        '确认草稿箱无残留后点击「确认未生成」解锁重推；若已生成则点击「确认已生成」',
      ],
      quickAction: { type: 'open_reconcile', label: '打开草稿箱并核验登录态' },
      copyCommand: null,
      helpUrl,
      detail: rawMessage,
    };
  }

  if (code === 'WECHATSYNC_TOKEN_MISMATCH') {
    return {
      errorCode: code,
      exitCode: EXIT_CODES.AUTH_FAILED,
      severity: 'action_required',
      title: '文章同步助手已连上，但 WECHATSYNC_TOKEN 不匹配',
      cause: 'Chrome 中的文章同步助手已连上本地桥接，但发来的 Token 与 .env 中的 WECHATSYNC_TOKEN 不一致（常见原因：多个浏览器同时开了同步桥接导致抢连 9527 端口）。',
      steps: [
        '确保只在一个 Chrome 浏览器里开启文章同步助手的「同步桥接」开关',
        '复制该浏览器里「设置 → 同步桥接」中的 Token，更新到项目根目录 .env 的 WECHATSYNC_TOKEN 并重启 Studio',
        '回到此处点击下方按钮重测并继续（本次未发送草稿，无需核验草稿箱）',
      ],
      quickAction: { type: 'probe_and_retry', label: '我已核对 Token，重测并继续' },
      copyCommand: null,
      helpUrl,
      detail: rawMessage,
    };
  }

  if (code === 'WECHATSYNC_BRIDGE_UNREACHABLE' || code === 'MISSING_WECHATSYNC_TOKEN') {
    return {
      errorCode: code,
      exitCode,
      severity: 'action_required',
      title: useIsolatedChrome
        ? '独立浏览器或 Wechatsync 本地桥接未就绪'
        : 'Chrome 文章同步助手本地桥接未就绪',
      cause:
        code === 'MISSING_WECHATSYNC_TOKEN'
          ? '未在 .env 中配置 WECHATSYNC_TOKEN。'
          : `未检测到${browserLabel}中的 Wechatsync 扩展连接。`,
      steps: [
        `确认${browserLabel}已打开，且已登录知乎/CSDN 创作者中心`,
        '打开文章同步助手扩展设置，确认「同步桥接」开关已开启',
        '确认项目根目录 .env 中的 WECHATSYNC_TOKEN 与扩展内一致（无需加引号）',
      ],
      quickAction: { type: 'probe_and_retry', label: '我已打开，重测并继续' },
      copyCommand: chromeLaunchCmd,
      helpUrl,
      detail: rawMessage,
    };
  }

  if (code === 'AUTH_OR_CAPTCHA_REQUIRED') {
    return {
      errorCode: code,
      exitCode: EXIT_CODES.RECONCILE_REQUIRED,
      severity: 'action_required',
      title: `${platformLabel} 触发风控或验证码验证`,
      cause: '平台返回了验证码、滑块或 403/30003 风控拦截，系统已立即暂停该平台推送以防加重风控。',
      steps: [
        `在${browserLabel}中打开${platformLabel}创作者中心`,
        '手动完成一次登录刷新或滑块/人机验证',
        '确认页面正常后回到此处点击下方按钮恢复推送',
      ],
      quickAction: { type: 'probe_and_retry', label: '已过验证，重测并继续' },
      copyCommand: null,
      helpUrl,
      detail: rawMessage,
    };
  }

  if (code === 'DEVTO_STATUS_CHECK_FAILED') {
    return {
      errorCode: code,
      exitCode: EXIT_CODES.ERROR,
      severity: 'retry_later',
      title: 'Dev.to 远端草稿状态核验失败（尚未写入）',
      cause: '更新前查询远端状态发生网络异常或超时，本次尚未发出任何写请求，原草稿 ID 与账本状态均未改动。',
      steps: ['检查本地网络连接后，直接点击重试即可'],
      quickAction: { type: 'retry', label: '重试推送' },
      copyCommand: null,
      helpUrl,
      detail: rawMessage,
    };
  }

  if (code === 'JOB_ALREADY_RUNNING') {
    return {
      errorCode: code,
      exitCode: EXIT_CODES.ERROR,
      severity: 'retry_later',
      title: '该文章在当前平台已有进行中的推送任务',
      cause: '为防止并发重复建草稿，系统已拒绝重复提交。',
      steps: ['等待当前任务完成后再查看发版记录或重试'],
      quickAction: { type: 'retry', label: '刷新状态' },
      copyCommand: null,
      helpUrl,
      detail: rawMessage,
    };
  }

  if (code === 'DEVTO_REMOTE_NOT_FOUND') {
    return {
      errorCode: code,
      exitCode: EXIT_CODES.RECONCILE_REQUIRED,
      severity: 'reconcile_required',
      title: 'Dev.to 远端草稿未找到（404）',
      cause: '本地记录的 draft_id 在 Dev.to 远端已不存在（可能已在网页端被手动删除）。',
      steps: [
        '打开 Dev.to Dashboard 确认该草稿是否已被删除',
        '如确认已删除，请在「发版记录」页面手动点击「解绑远端草稿 ID」后再重新推送新建',
      ],
      quickAction: { type: 'open_reconcile', label: '打开 Dev.to Dashboard' },
      copyCommand: null,
      helpUrl,
      detail: rawMessage,
    };
  }

  if (code === 'WECHAT_SKILL_NOT_FOUND') {
    return {
      errorCode: code,
      exitCode: EXIT_CODES.ERROR,
      severity: 'action_required',
      title: '未检测到本地 baoyu-post-to-wechat 技能或 bun 运行时',
      cause: 'auto-publish 不内置上游源码，需要调用你本机已安装的 baoyu-post-to-wechat 脚本（及 bun）。',
      steps: [
        '确认本机已安装 bun（终端运行 bun --version 检查）',
        '打开 Studio「设置 → 平台默认配置」，填入本机 baoyu-post-to-wechat 技能目录路径后保存',
      ],
      quickAction: { type: 'retry', label: '配置后重试' },
      copyCommand: null,
      helpUrl,
      detail: rawMessage,
    };
  }

  if (code === 'WECHAT_IP_NOT_ALLOWLISTED') {
    return {
      errorCode: code,
      exitCode: EXIT_CODES.POLICY_BLOCKED,
      severity: 'action_required',
      title: '当前出口 IP 不在微信公众号白名单内（errcode 40164）',
      cause: '微信公众号官方草稿 API 要求请求来源 IP 已登记在公众号后台白名单中。',
      steps: [
        '登录微信公众平台 → 设置与开发 → 基本配置 → IP 白名单，添加当前公网出口 IP',
        '或在 Studio 设置中将公众号发布模式切换为 remote-api（走已加白名单的 SSH 服务器）或 browser 模式',
      ],
      quickAction: { type: 'retry', label: '加白后重试' },
      copyCommand: null,
      helpUrl,
      detail: rawMessage,
    };
  }

  if (exitCode === EXIT_CODES.AUTH_FAILED || code === 'AUTH_FAILED' || code === 'DEVTO_AUTH_FAILED' || code === 'WECHAT_AUTH_FAILED') {
    return {
      errorCode: platform === 'juejin' ? 'JUEJIN_AUTH_FAILED' : platform === 'devto' ? 'DEVTO_AUTH_FAILED' : code,
      exitCode: EXIT_CODES.AUTH_FAILED,
      severity: 'action_required',
      title: `${platformLabel} 鉴权失败（401/403）`,
      cause: '本地凭据已过期、被撤销或缺失，平台拒绝了本次请求。',
      steps:
        platform === 'juejin'
          ? [
              '在浏览器中重新登录稀土掘金并复制最新 Cookie',
              '更新项目根目录 .env 中的 JUEJIN_COOKIE（无需修改任何文章原稿）',
              '保存 .env 后点击下方按钮重测并继续',
            ]
          : platform === 'devto'
            ? [
                '打开 Dev.to Settings → Extensions 重新生成 API Key',
                '更新项目根目录 .env 中的 DEVTO_API_KEY（无需修改原稿）并重启 Studio',
                '回到此处点击「重测并继续」解锁平台',
              ]
            : [
                `在${browserLabel}中重新登录${platformLabel}创作者中心`,
                '确认登录态有效后点击下方按钮重测并继续',
              ],
      quickAction: { type: 'probe_and_retry', label: '我已更新，重测并继续' },
      copyCommand: null,
      helpUrl,
      detail: rawMessage,
    };
  }

  if (exitCode === EXIT_CODES.RECONCILE_REQUIRED || code === 'LEDGER_PENDING_RECONCILE' || code === 'WECHATSYNC_TIMEOUT' || code === 'JUEJIN_5XX_RECONCILE') {
    return {
      errorCode: code,
      exitCode: EXIT_CODES.RECONCILE_REQUIRED,
      severity: 'reconcile_required',
      title: '远端草稿状态未知，已暂停防重复建稿',
      cause: '本次推送发生超时或服务端 5xx 异常，远端草稿箱可能已经生成了草稿，系统禁止盲目重试。',
      steps: [
        '点击下方按钮打开平台草稿箱，确认该文章草稿是否已生成',
        '如果草稿已在箱内，点击「确认已生成」',
        '如果草稿箱里没有该文章，点击「确认未生成」解锁重推',
      ],
      quickAction: { type: 'open_reconcile', label: '打开草稿箱核对' },
      copyCommand: null,
      helpUrl,
      detail: rawMessage,
    };
  }

  if (exitCode === EXIT_CODES.POLICY_BLOCKED) {
    const errorLines = issues
      .filter((i) => i.level === 'ERROR')
      .slice(0, 5)
      .map((i) => {
        const sug = Array.isArray(i.candidates) && i.candidates.length > 0
          ? `（建议改选：${i.candidates.join(' / ')}）`
          : '';
        return `${i.line ? `第 ${i.line} 行：` : ''}${i.message}${sug}`;
      });
    return {
      errorCode: code,
      exitCode: EXIT_CODES.POLICY_BLOCKED,
      severity: 'fix_metadata_or_content',
      title: '合规或平台白名单预检未通过',
      cause: '为防止触发平台限流或接口报错，预检已提前拦截本次推送（原始文档未被修改）。',
      steps:
        errorLines.length > 0
          ? errorLines
          : ['请根据报错提示调整标签、分类或外链（可在 WebUI 临时覆写，不改原稿）后重新预检'],
      quickAction: { type: 'edit_overrides', label: '临时调整元信息并重检' },
      copyCommand: null,
      helpUrl: null,
      detail: rawMessage,
    };
  }

  if (exitCode === EXIT_CODES.RATE_LIMITED) {
    return {
      errorCode: code,
      exitCode: EXIT_CODES.RATE_LIMITED,
      severity: 'retry_later',
      title: '触发平台频率限制（429）',
      cause: '短时间内请求过于频繁，自动退避重试已耗尽（未锁定平台）。',
      steps: ['稍等 1~2 分钟后直接再次点击「推送到草稿箱」即可'],
      quickAction: { type: 'retry', label: '稍后重试' },
      copyCommand: null,
      helpUrl: null,
      detail: rawMessage,
    };
  }

  return {
    errorCode: code,
    exitCode,
    severity: 'error',
    title: '推送执行失败',
    cause: rawMessage || '发生了未预期的本地或环境错误。',
    steps: ['查看脱敏错误详情，确认文件路径与本地依赖完整后重试'],
    quickAction: { type: 'retry', label: '重试' },
    copyCommand: null,
    helpUrl,
    detail: rawMessage,
  };
}
