import {
  PolicyBlockedError,
} from '@auto-publish/publisher-core';

const HTTPS = ['ht', 'tps:'].join('');

export const COPYPACK_PLATFORMS = Object.freeze(['medium', 'reddit', 'hn']);
export const PHASE_B_PLATFORMS = Object.freeze(['hexo', 'medium', 'reddit', 'hn']);

const SUBREDDIT_RE = /^[A-Za-z0-9_]{3,21}$/;
const MEDIUM_SUBDOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.medium\.com$/;
const REDDIT_HOSTS = new Set(['reddit.com', 'www.reddit.com', 'old.reddit.com', 'new.reddit.com']);
const REDDIT_POST_PATH_RE = /^\/r\/[A-Za-z0-9_]{3,21}\/comments\/[a-z0-9]+/i;

/**
 * Strict validator for human-registered external published URLs (`POST /api/records/register-url`).
 * Enforces https:, no credentials, no non-default ports, <= 2048 chars, no control chars,
 * and exact per-platform hostname + path rules (blocks suffix spoofing like medium.com.evil.com).
 */
export function validateManualRegisteredUrl(platform, rawUrl, options = {}) {
  if (!PHASE_B_PLATFORMS.includes(platform)) {
    throw new PolicyBlockedError(`不支持手工登记外链的平台：${platform}（仅允许 ${PHASE_B_PLATFORMS.join(', ')}）`);
  }
  const str = String(rawUrl || '').trim();
  if (!str || str.length > 2048 || /[\s\x00-\x1F\x7F]/.test(str)) {
    throw new PolicyBlockedError('外链格式非法（为空、超长或含空白/控制字符）');
  }
  let parsed;
  try {
    parsed = new URL(str);
  } catch {
    throw new PolicyBlockedError(`无法解析外链 URL：${str}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new PolicyBlockedError(`仅允许登记 https 协议外链（收到：${parsed.protocol}）`);
  }
  if (parsed.username || parsed.password) {
    throw new PolicyBlockedError('外链不允许包含内嵌凭据');
  }
  if (parsed.port) {
    throw new PolicyBlockedError('外链不允许指定非标准端口');
  }

  const host = parsed.hostname.toLowerCase();
  if (platform === 'medium') {
    if (host !== 'medium.com' && !MEDIUM_SUBDOMAIN_RE.test(host)) {
      throw new PolicyBlockedError(`Medium 外链域名不在白名单内：${host}（仅允许 medium.com 或 <user>.medium.com）`);
    }
    if (!parsed.pathname || parsed.pathname === '/') {
      throw new PolicyBlockedError('Medium 外链必须指向具体文章路径');
    }
  } else if (platform === 'reddit') {
    if (!REDDIT_HOSTS.has(host)) {
      throw new PolicyBlockedError(`Reddit 外链域名不在白名单内：${host}`);
    }
    if (!REDDIT_POST_PATH_RE.test(parsed.pathname)) {
      throw new PolicyBlockedError('Reddit 外链必须指向具体帖子路径（/r/<subreddit>/comments/<id>/...）');
    }
  } else if (platform === 'hn') {
    if (host !== 'news.ycombinator.com') {
      throw new PolicyBlockedError(`Hacker News 外链域名必须为 news.ycombinator.com（收到：${host}）`);
    }
    const itemId = parsed.searchParams.get('id') || '';
    if (parsed.pathname !== '/item' || !/^\d+$/.test(itemId)) {
      throw new PolicyBlockedError('Hacker News 外链必须为 /item?id=<纯数字>');
    }
  } else if (platform === 'hexo') {
    const base = String(options.blogCanonicalBaseUrl || '').trim();
    if (!base) {
      throw new PolicyBlockedError('尚未配置 Hexo 站点域名（blogCanonicalBaseUrl），无法登记 Hexo 外链');
    }
    const expectedOrigin = new URL(base).origin.toLowerCase();
    if (parsed.origin.toLowerCase() !== expectedOrigin) {
      throw new PolicyBlockedError(`Hexo 外链域名（${parsed.origin}）与配置的博客源站（${expectedOrigin}）不一致`);
    }
  }
  return parsed.toString();
}

/**
 * Convert fenced Markdown code blocks (```lang ... ```) into 4-space indented code blocks
 * with blank lines around them so they render cleanly on both sh.reddit and old.reddit.com.
 */
export function convertFencedToIndentedCodeForReddit(markdown) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let codeLinesCount = 0;

  for (const line of lines) {
    const fm = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (inFence) {
      if (fm && fm[1][0] === fenceChar && fm[1].length >= fenceLen && fm[2].trim() === '') {
        inFence = false;
        out.push('');
      } else {
        codeLinesCount += 1;
        out.push(`    ${line}`);
      }
      continue;
    }
    if (fm) {
      inFence = true;
      fenceChar = fm[1][0];
      fenceLen = fm[1].length;
      if (out.length > 0 && out[out.length - 1].trim() !== '') {
        out.push('');
      }
      continue;
    }
    out.push(line);
  }
  return {
    markdown: out.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
    codeLinesCount,
  };
}

function extractUrls(text) {
  const matches = String(text || '').match(/https?:\/\/[^\s<>()"'\]]+/gi) || [];
  return matches.map((u) => u.replace(/[.,;:!?]+$/, ''));
}

function findBlockedDomains(text, domains) {
  const hits = [];
  const lowerDomains = (domains || []).map((d) => String(d).toLowerCase());
  for (const raw of extractUrls(text)) {
    try {
      const host = new URL(raw).hostname.toLowerCase();
      const matched = lowerDomains.find((d) => host === d || host.endsWith(`.${d}`));
      if (matched) hits.push({ url: raw, domain: matched });
    } catch {
      // ignore
    }
  }
  return hits;
}

function parseHnStructuredSections(body) {
  const text = String(body || '').replace(/\r\n/g, '\n');
  const lines = text.split('\n');
  let mode = 'body';
  const metaLines = [];
  const outlineLines = [];
  for (const line of lines) {
    if (/^##\s+Submit\s+Metadata\b/i.test(line)) {
      mode = 'meta';
      continue;
    }
    if (/^##\s+Author\s+Comment\s+Outline\b/i.test(line)) {
      mode = 'outline';
      continue;
    }
    if (/^##\s+/.test(line) && mode !== 'body') {
      mode = 'body';
      continue;
    }
    if (mode === 'meta') metaLines.push(line);
    else if (mode === 'outline') outlineLines.push(line);
  }

  const meta = {};
  for (const l of metaLines) {
    const m = l.match(/^\s*[-*]?\s*([A-Za-z_ ]+?)\s*[:：]\s*(.+?)\s*$/);
    if (!m) continue;
    const key = m[1].trim().toLowerCase().replace(/\s+/g, '_');
    meta[key] = m[2].trim();
  }

  const bullets = outlineLines
    .map((l) => l.match(/^\s*(?:[-*]|\d+\.)\s+(.+?)\s*$/)?.[1] || '')
    .filter(Boolean)
    .slice(0, 5);

  return { meta, bullets };
}

export function buildCopyPack(article, options = {}) {
  const policy = options.policy || {};
  const limits = policy.limits || {};
  const blogCanonicalBaseUrl = String(options.blogCanonicalBaseUrl || `${HTTPS}//blog.c0ding.cc`).trim().replace(/\/+$/, '');
  const canonicalProbe = options.canonicalProbe || null;
  const title = String(article.title || '').trim();
  const body = String(article.body || '');
  const canonicalUrl = String(article.canonicalUrl || '').trim();

  // ---------------- 1. MEDIUM ----------------
  const mediumErrors = [];
  const mediumWarnings = [];
  let ownedOrigin = '';
  try {
    ownedOrigin = new URL(blogCanonicalBaseUrl).origin.toLowerCase();
  } catch {
    ownedOrigin = '';
  }
  if (!canonicalUrl) {
    mediumErrors.push({
      code: 'MEDIUM_CANONICAL_REQUIRED',
      message: 'Medium 导入必须先有已上线的自有博客 Canonical URL（避免导入 Dev.to 导致 canonical 指向错误）',
    });
  } else {
    try {
      const cu = new URL(canonicalUrl);
      if (cu.protocol !== 'https:') {
        mediumErrors.push({ code: 'MEDIUM_CANONICAL_HTTPS', message: 'Canonical URL 必须使用 https://' });
      } else if (ownedOrigin && cu.origin.toLowerCase() !== ownedOrigin) {
        mediumErrors.push({
          code: 'MEDIUM_CANONICAL_NOT_OWNED',
          message: `Medium 导入源必须指向自有博客（${ownedOrigin}），当前为 ${cu.origin}`,
        });
      }
    } catch {
      mediumErrors.push({ code: 'MEDIUM_CANONICAL_INVALID', message: 'Canonical URL 格式非法' });
    }
  }
  if (canonicalProbe && !canonicalProbe.ok) {
    mediumWarnings.push({
      code: canonicalProbe.reason || 'MEDIUM_PROBE_WARN',
      message: `Canonical 探针未通过：${canonicalProbe.message}（若 Cloudflare 拦截 Medium 抓取，请改用下方手动导入步骤）`,
    });
  }
  if (/```/.test(body)) {
    mediumWarnings.push({
      code: 'MEDIUM_CODE_BLOCK_CHECK',
      message: '正文含代码块：导入后请在 Medium 编辑器核对缩进并手动将代码单元语言设为 C++（或改用 GitHub Gist）',
    });
  }
  if (/^\|.+\|\s*$/m.test(body)) {
    mediumWarnings.push({
      code: 'MEDIUM_TABLE_UNSUPPORTED',
      message: '正文含 Markdown 表格：Medium 不原生支持表格，发布前请转为图片或列表',
    });
  }
  const mediumPack = {
    platform: 'medium',
    status: mediumErrors.length === 0 ? 'ready_to_submit' : 'needs_input',
    submitUrl: `${HTTPS}//medium.com/p/import`,
    canonicalUrl,
    errors: mediumErrors,
    warnings: mediumWarnings,
    checklist: [
      `打开 medium.com/p/import，粘贴自有博客链接：${canonicalUrl || '（请先部署 Hexo 并填写 Canonical URL）'}`,
      '若导入失败或被 Cloudflare 拦截：手动新建 Story 后，进入 More settings → Advanced Settings → 勾选 "This story was originally published elsewhere" 并填入自有博客 URL',
      '请勿开启 Partner Program Paywall，发布后查看页面源码确认 rel="canonical" 指向自有博客',
    ],
  };

  // ---------------- 2. REDDIT ----------------
  const redditErrors = [];
  const redditWarnings = [];
  const rawSub = String(article.subreddit || options.defaultSubreddit || 'cpp').trim().replace(/^\/?r\//i, '');
  if (!SUBREDDIT_RE.test(rawSub)) {
    redditErrors.push({ code: 'REDDIT_SUBREDDIT_INVALID', message: `非法的 Subreddit 名称：${rawSub}` });
  }
  const redditMode = String(article.redditMode || (canonicalUrl ? 'link' : 'text')).toLowerCase() === 'text' ? 'text' : 'link';
  const redditTitleMax = limits.redditTitleMaxChars || 300;
  const redditTitleWarn = limits.redditTitleSoftWarnChars || 120;
  if (!title) {
    redditErrors.push({ code: 'REDDIT_TITLE_MISSING', message: '缺少帖子标题' });
  } else if (title.length > redditTitleMax) {
    redditErrors.push({ code: 'REDDIT_TITLE_TOO_LONG', message: `Reddit 标题超过 ${redditTitleMax} 字符（当前 ${title.length}）` });
  } else if (title.length > redditTitleWarn) {
    redditWarnings.push({ code: 'REDDIT_TITLE_LONG', message: `Reddit 标题超过 ${redditTitleWarn} 字符，建议精简以提升 r/${rawSub} 阅读体验` });
  }

  const redditTargetUrl = String(article.submitUrl || canonicalUrl || '').trim();
  if (redditMode === 'link' && !redditTargetUrl) {
    redditErrors.push({ code: 'REDDIT_LINK_URL_MISSING', message: 'Link Post 模式需要已上线的博客或仓库链接（或切换为 text 模式）' });
  }

  const scanCorpus = `${title}\n${body}\n${redditTargetUrl}`;
  const shortenerHits = findBlockedDomains(scanCorpus, policy.blocked_shortener_domains || []);
  for (const h of shortenerHits) {
    redditErrors.push({ code: 'REDDIT_SHORTENER_BLOCKED', message: `Reddit 禁止短链接域名：${h.domain} (${h.url})` });
  }
  const commercialHits = findBlockedDomains(scanCorpus, policy.blocked_commercial_domains || []);
  for (const h of commercialHits) {
    redditErrors.push({ code: 'REDDIT_COMMERCIAL_LINK_BLOCKED', message: `Reddit 禁止直接附带商业成交页链接：${h.domain}` });
  }
  const lowerCorpus = scanCorpus.toLowerCase();
  for (const phrase of policy.reddit_promo_phrases || []) {
    if (lowerCorpus.includes(String(phrase).toLowerCase())) {
      redditErrors.push({ code: 'REDDIT_PROMO_PHRASE_BLOCKED', message: `检测到营销推广话术「${phrase}」，易触发 r/${rawSub} 删帖` });
    }
  }

  const redditConverted = convertFencedToIndentedCodeForReddit(body);
  if (redditMode === 'text' && redditConverted.codeLinesCount > (limits.redditCodeLinesSoftWarn || 30)) {
    redditWarnings.push({
      code: 'REDDIT_LARGE_CODE_DUMP',
      message: `正文代码共 ${redditConverted.codeLinesCount} 行，建议改用 Link Post 指向博客/仓库并在首评补充技术背景`,
    });
  }
  redditWarnings.push({
    code: 'REDDIT_SELF_PROMO_REMINDER',
    message: `r/${rawSub} 严格执行约 10% 自推红线：请勿跨多个 Subreddit 复制粘贴完全相同的文案，并在首评/开头自然说明作者身份`,
  });

  const redditSubmitUrl = redditMode === 'link'
    ? `${HTTPS}//www.reddit.com/r/${encodeURIComponent(rawSub)}/submit?url=${encodeURIComponent(redditTargetUrl)}&title=${encodeURIComponent(title)}`
    : `${HTTPS}//www.reddit.com/r/${encodeURIComponent(rawSub)}/submit?selftext=true&title=${encodeURIComponent(title)}`;

  const redditPack = {
    platform: 'reddit',
    subreddit: rawSub,
    mode: redditMode,
    status: redditErrors.length === 0 ? 'ready_to_submit' : 'needs_input',
    submitUrl: redditSubmitUrl,
    copyText: redditMode === 'text' ? redditConverted.markdown : '',
    errors: redditErrors,
    warnings: redditWarnings,
    checklist: redditMode === 'link'
      ? [
          `点击打开 r/${rawSub} Link Post 预填页，核对 Flair 后提交`,
          '提交后手写简短首评（说明架构权衡与实测数据，不要复制粘贴 AI 文案）',
        ]
      : [
          `点击打开 r/${rawSub} Text Post 页，切到 Markdown Editor 模式后粘贴（已自动转为 old.reddit 兼容的 4 空格缩进代码块）`,
          '检查是否需要选择合适的 Flair 后提交',
        ],
  };

  // ---------------- 3. HACKER NEWS ----------------
  const hnErrors = [];
  const hnWarnings = [];
  const parsedHn = parseHnStructuredSections(body);
  const rawHnType = String(article.hnType || parsedHn.meta.type || parsedHn.meta.hn_type || 'story').trim().toLowerCase();
  const hnType = rawHnType === 'show_hn' || rawHnType === 'show' ? 'show_hn' : 'story';
  const hnTitle = String(parsedHn.meta.title || title).trim();
  const hnUrl = String(article.submitUrl || parsedHn.meta.url || canonicalUrl || '').trim();
  const hnTitleMax = limits.hnTitleMaxChars || 80;

  if (!hnTitle) {
    hnErrors.push({ code: 'HN_TITLE_MISSING', message: '缺少 Hacker News 标题' });
  } else if (hnTitle.length > hnTitleMax) {
    // Universal 80-char limit for BOTH Show HN and regular story
    hnErrors.push({
      code: 'HN_TITLE_TOO_LONG',
      message: `Hacker News 所有投稿（含 Story 与 Show HN）标题上限均为 ${hnTitleMax} 字符，当前 ${hnTitle.length} 字符`,
    });
  }

  if (hnType === 'show_hn') {
    if (!hnTitle.startsWith('Show HN: ')) {
      hnErrors.push({ code: 'HN_SHOW_PREFIX_REQUIRED', message: 'Show HN 标题必须以精确的 "Show HN: " 开头' });
    }
    if (hnUrl && ownedOrigin) {
      try {
        const u = new URL(hnUrl);
        if (u.origin.toLowerCase() === ownedOrigin && /\/posts\//i.test(u.pathname)) {
          hnErrors.push({
            code: 'HN_SHOW_BLOG_NOT_ALLOWED',
            message: '官方 Show HN 规则明确拒绝纯博客文章；请将目标链接指向可运行的 GitHub 仓库/Demo，或将 hnType 改为 story',
          });
        }
      } catch {
        // ignore
      }
    }
  } else if (/^show\s+hn\s*:/i.test(hnTitle)) {
    hnErrors.push({ code: 'HN_STORY_PREFIX_FORBIDDEN', message: '普通 HN Story 不得带 Show HN: 前缀' });
  }

  if (!hnUrl) {
    hnErrors.push({ code: 'HN_URL_MISSING', message: '缺少投稿链接（submitUrl 或已上线 Canonical URL）' });
  }
  if (/[!！]/.test(hnTitle)) {
    hnWarnings.push({ code: 'HN_TITLE_EXCLAMATION', message: 'HN 规范建议标题不要使用感叹号或夸张修饰语' });
  }

  const authorCommentOutline = parsedHn.bullets.length > 0
    ? parsedHn.bullets
    : [
        '【手写提纲 1】为什么做这个项目/写这篇文章（你遇到的真实工程痛点）',
        '【手写提纲 2】最核心的设计权衡或反直觉的实测发现',
        '【手写提纲 3】当前已知局限与希望社区反馈的具体问题',
      ];
  const authorCommentStatus = parsedHn.bullets.length > 0 ? 'ready_outline' : 'needs_input';

  const hnSubmitUrl = `${HTTPS}//news.ycombinator.com/submitlink?u=${encodeURIComponent(hnUrl)}&t=${encodeURIComponent(hnTitle)}`;

  const hnPack = {
    platform: 'hn',
    hnType,
    status: hnErrors.length === 0 ? 'ready_to_submit' : 'needs_input',
    submitUrl: hnSubmitUrl,
    title: hnTitle,
    targetUrl: hnUrl,
    authorCommentStatus,
    // Intentionally NO copyText for HN outline to strictly respect HN's ban on pasted AI comments
    authorCommentOutline,
    errors: hnErrors,
    warnings: hnWarnings,
    checklist: [
      '点击打开 HN 预填投稿页，核对标题与原始链接后人工提交',
      '提交后参考下方要点由你本人手写首评（严禁直接复制粘贴 AI 生成文本）',
    ],
  };

  return {
    medium: mediumPack,
    reddit: redditPack,
    hn: hnPack,
  };
}
