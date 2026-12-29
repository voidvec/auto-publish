import {
  splitMarkdownSegments,
  protectDevtoLiquidProse,
  parseFrontmatter,
  parseLeadingCommentMeta,
} from '@auto-publish/publisher-core';

const VALID_TAG_RE = /^[a-z0-9]{1,30}$/;
const CJK_RE = /[\u4e00-\u9fff]/;

export function normalizeDevtoTags(rawTags = [], policy = {}, { isFromFrontmatter = false } = {}) {
  const aliases = policy.tag_aliases || {};
  const maxTags = policy.limits?.maxTagsCount ?? 4;
  const maxTagLen = policy.limits?.maxTagLength ?? 30;
  const issues = [];
  const normalized = [];
  const seen = new Set();

  for (const raw of Array.isArray(rawTags) ? rawTags : []) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    let mapped = aliases[lower] ?? lower.replace(/[\s_-]+/g, '');
    if (mapped !== trimmed) {
      issues.push({
        level: 'WARN',
        code: 'DEVTO_TAG_NORMALIZED',
        field: 'tags',
        message: `Dev.to 标签已自动规范化："${trimmed}" → "${mapped}"（未修改原稿）`,
      });
    }
    if (!VALID_TAG_RE.test(mapped) || mapped.length > maxTagLen) {
      issues.push({
        level: 'ERROR',
        code: 'DEVTO_TAG_INVALID',
        field: 'tags',
        message: `Dev.to 标签 "${trimmed}"（映射后 "${mapped}"）不符合 ^[a-z0-9]{1,${maxTagLen}}$ 规范`,
      });
      continue;
    }
    if (!seen.has(mapped)) {
      seen.add(mapped);
      normalized.push(mapped);
    }
  }

  let finalTags = normalized;
  if (normalized.length > maxTags) {
    if (isFromFrontmatter) {
      issues.push({
        level: 'ERROR',
        code: 'DEVTO_TOO_MANY_TAGS',
        field: 'tags',
        message: `Dev.to 最多允许 ${maxTags} 个标签，当前提供了 ${normalized.length} 个`,
      });
    } else {
      const dropped = normalized.slice(maxTags);
      finalTags = normalized.slice(0, maxTags);
      issues.push({
        level: 'WARN',
        code: 'DEVTO_TAGS_CLAMPED',
        field: 'tags',
        message: `Dev.to 最多允许 ${maxTags} 个标签，已临时截取前 ${maxTags} 个（忽略：${dropped.join(', ')}）`,
      });
    }
  }

  return { tags: finalTags, issues };
}

/**
 * Strip any leading YAML frontmatter or HTML review comments before sending body_markdown
 * so Forem never overrides JSON payload fields with markdown frontmatter.
 */
export function prepareDevtoBodyDetailed(rawBody) {
  const { body: withoutFm } = parseFrontmatter(rawBody || '');
  const { body: withoutComments } = parseLeadingCommentMeta(withoutFm);
  return protectDevtoLiquidProse(withoutComments);
}

export function prepareDevtoBody(rawBody) {
  return prepareDevtoBodyDetailed(rawBody).body;
}

/**
 * Soft-404-resistant Canonical URL liveness probe.
 * Requires HTTP 2xx AND (matching <link rel="canonical"> OR <title> containing article title words).
 */
export async function probeCanonicalUrl(canonicalUrl, expectedTitle = '', options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 5_000;
  let parsed;
  try {
    parsed = new URL(canonicalUrl);
  } catch {
    return { ok: false, reason: 'INVALID_URL', message: `Canonical URL 格式非法：${canonicalUrl}` };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'NON_HTTPS', message: 'Canonical URL 必须使用 https 协议' };
  }

  const maxBodyBytes = options.maxBodyBytes ?? 256 * 1024;
  const maxRedirects = 2;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let currentUrl = canonicalUrl;
    let res = null;
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      res = await fetchImpl(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers?.get?.('location');
        if (!loc || hop === maxRedirects) {
          return {
            ok: false,
            status: res.status,
            reason: 'REDIRECT_BLOCKED',
            message: `Canonical URL 返回重定向（HTTP ${res.status}），已拒绝跟随过多或无效重定向`,
          };
        }
        let nextUrl;
        try {
          nextUrl = new URL(loc, currentUrl);
        } catch {
          return { ok: false, status: res.status, reason: 'REDIRECT_BLOCKED', message: '重定向目标 URL 非法' };
        }
        if (nextUrl.protocol !== 'https:' || nextUrl.origin.toLowerCase() !== parsed.origin.toLowerCase()) {
          return {
            ok: false,
            status: res.status,
            reason: 'REDIRECT_CROSS_ORIGIN',
            message: `Canonical URL 试图跨源或降级重定向至 ${nextUrl.origin}，已按安全策略拦截`,
          };
        }
        currentUrl = nextUrl.toString();
        continue;
      }
      break;
    }

    if (!res || res.status < 200 || res.status >= 300) {
      return { ok: false, status: res?.status, reason: 'HTTP_NON_2XX', message: `Canonical URL 返回 HTTP ${res?.status}` };
    }
    const cfMitigated = String(res.headers?.get?.('cf-mitigated') || '').toLowerCase();
    let rawHtml = '';
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8', { fatal: false });
      let received = 0;
      try {
        while (received < maxBodyBytes) {
          const { done, value } = await reader.read();
          if (done) break;
          const remaining = maxBodyBytes - received;
          const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
          rawHtml += decoder.decode(slice, { stream: true });
          received += slice.byteLength;
          if (received >= maxBodyBytes) break;
        }
        rawHtml += decoder.decode();
      } finally {
        await reader.cancel().catch(() => {});
      }
    } else {
      const fullText = await res.text();
      rawHtml = fullText.slice(0, maxBodyBytes);
    }
    const headEndIdx = rawHtml.search(/<\/head>/i);
    const html = headEndIdx > 0 ? rawHtml.slice(0, Math.min(headEndIdx + 7, 131_072)) : rawHtml.slice(0, 131_072);

    if (
      cfMitigated === 'challenge' ||
      /<title[^>]*>\s*Just a moment\.\.\.\s*<\/title>/i.test(html) ||
      /cdn-cgi\/challenge-platform/i.test(html)
    ) {
      return {
        ok: false,
        status: res.status,
        reason: 'CLOUDFLARE_CHALLENGE',
        message: '目标页面触发了 Cloudflare WAF 人机验证（Medium Story Importer 等服务端抓取器可能会抓取失败）',
      };
    }

    const normalizeComparableUrl = (u) => {
      try {
        const obj = new URL(u);
        obj.hash = '';
        return `${obj.origin.toLowerCase()}${obj.pathname.replace(/\/+$/, '') || '/'}${obj.search}`;
      } catch {
        return String(u || '').trim().replace(/\/+$/, '').toLowerCase();
      }
    };
    const normTarget = normalizeComparableUrl(canonicalUrl);

    const canonicalMatch = html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i)
      || html.match(/<link[^>]+href=["']([^"']+)["'][^>]+rel=["']canonical["']/i);
    if (canonicalMatch) {
      const pageCanonical = normalizeComparableUrl(canonicalMatch[1].trim());
      if (pageCanonical === normTarget) {
        return { ok: true, status: res.status, matchedBy: 'rel_canonical' };
      }
    }

    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const pageTitle = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim().toLowerCase() : '';
    const coreWords = String(expectedTitle || '')
      .toLowerCase()
      .match(/[\p{L}\p{N}]{2,}/gu)
      ?.filter((w) => w.length >= 2)
      .slice(0, 3) || [];

    if (pageTitle && coreWords.length > 0 && coreWords.every((w) => pageTitle.includes(w))) {
      return { ok: true, status: res.status, matchedBy: 'page_title' };
    }

    return {
      ok: false,
      status: res.status,
      reason: 'SOFT_404_OR_MISMATCH',
      message: `Canonical URL 返回 200，但页面 <link rel="canonical"> 与 <title> 均不匹配当前文章（疑似软 404 或首页跳转）`,
    };
  } catch (err) {
    return {
      ok: false,
      reason: 'PROBE_ERROR',
      message: `Canonical URL 探针访问失败：${err?.message || String(err)}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function validateDevtoArticle(article, policy = {}, options = {}) {
  const limits = policy.limits || {};
  const blockedDomains = (policy.blocked_commercial_domains || []).map((d) => d.toLowerCase());
  const issues = [];

  if (!article.title || !String(article.title).trim()) {
    issues.push({ level: 'ERROR', code: 'MISSING_TITLE', field: 'title', message: '缺少文章标题' });
  } else if (limits.maxTitleLength && article.title.length > limits.maxTitleLength) {
    issues.push({ level: 'ERROR', code: 'TITLE_TOO_LONG', field: 'title', message: `标题长度超过上限 ${limits.maxTitleLength}` });
  }

  if (!article.body || !String(article.body).trim()) {
    issues.push({ level: 'ERROR', code: 'EMPTY_BODY', field: 'body', message: '文章正文不能为空' });
  }

  // Local image fail-closed check (Forem API has no public image upload endpoint)
  if (policy.require_remote_images_only !== false) {
    for (const img of article.images || []) {
      if (img.isLocal) {
        issues.push({
          level: 'ERROR',
          code: 'DEVTO_LOCAL_IMAGE_UNSUPPORTED',
          field: 'images',
          line: img.line,
          message: `Dev.to 不支持本地相对路径图片（${img.src}），请先托管到远程 HTTPS 图床`,
        });
      }
    }
  }

  // Prose-only checks: blocked commercial storefront links + soft promo phrases + Chinese residue warning
  let cjkWarned = false;
  const softPromoPhrases = (policy.soft_promotional_phrases || []).map((p) => String(p).toLowerCase()).filter(Boolean);
  const warnedPhrases = new Set();
  const urlRe = /https?:\/\/([a-zA-Z0-9.-]+)(?:\/[^\s)\]"']*)?/gi;
  for (const seg of splitMarkdownSegments(article.body || '')) {
    if (seg.type !== 'prose') continue;
    let m;
    urlRe.lastIndex = 0;
    while ((m = urlRe.exec(seg.content)) !== null) {
      const host = m[1].toLowerCase();
      if (blockedDomains.some((d) => host === d || host.endsWith(`.${d}`))) {
        issues.push({
          level: 'ERROR',
          code: 'DEVTO_COMMERCIAL_LINK_BLOCKED',
          field: 'body',
          line: seg.line,
          message: `Dev.to 合规拦截商业成交页或短链："${m[0]}"（商业推广请放自有博客，正文仅保留开源仓库与技术内容）`,
        });
      }
    }
    const lowerSeg = seg.content.toLowerCase();
    for (const phrase of softPromoPhrases) {
      if (!warnedPhrases.has(phrase) && lowerSeg.includes(phrase)) {
        warnedPhrases.add(phrase);
        issues.push({
          level: 'WARN',
          code: 'DEVTO_SOFT_PROMO_PHRASE',
          field: 'body',
          line: seg.line,
          message: `检测到疑似商业推广话术 "${phrase}"：Dev.to 社区规则禁止在 AI 辅助技术文中夹带商业促销，发布前建议弱化或移除`,
        });
      }
    }
    if (!cjkWarned && CJK_RE.test(seg.content)) {
      cjkWarned = true;
      issues.push({
        level: 'WARN',
        code: 'DEVTO_CJK_RESIDUE',
        field: 'body',
        line: seg.line,
        message: '检测到英文正文段落中残留中文字符，请发布前人工确认',
      });
    }
  }

  // AI disclosure validation
  const allowedAi = policy.ai_disclosure_options || ['no_ai', 'some_ai', 'fully_autonomous'];
  if (article.aiDisclosureLevel && !allowedAi.includes(article.aiDisclosureLevel)) {
    issues.push({
      level: 'ERROR',
      code: 'DEVTO_INVALID_AI_DISCLOSURE',
      field: 'aiDisclosureLevel',
      message: `不支持的 ai_disclosure_level："${article.aiDisclosureLevel}"（可选：${allowedAi.join(' / ')}）`,
    });
  }

  // Tags normalization & validation
  const tagRes = normalizeDevtoTags(article.tags, policy, {
    isFromFrontmatter: Boolean(article.hasFrontmatter),
  });
  issues.push(...tagRes.issues);

  // Canonical URL validation (optional; in draft mode liveness failure is WARN)
  if (!article.canonicalUrl) {
    issues.push({
      level: 'WARN',
      code: 'DEVTO_CANONICAL_EMPTY',
      field: 'canonicalUrl',
      message: '未填写 Canonical URL：可先存草稿，但公开发布前建议先上线 Hexo 博客并补填以保留 SEO 权重',
    });
  } else {
    let validUrl = false;
    try {
      const u = new URL(article.canonicalUrl);
      validUrl = u.protocol === 'https:';
    } catch {
      validUrl = false;
    }
    if (!validUrl) {
      issues.push({
        level: 'ERROR',
        code: 'DEVTO_CANONICAL_INVALID',
        field: 'canonicalUrl',
        message: `Canonical URL 必须为合法 https 链接：${article.canonicalUrl}`,
      });
    } else if (options.probeCanonical) {
      const probe = await probeCanonicalUrl(article.canonicalUrl, article.title, {
        fetchImpl: options.fetchImpl,
        timeoutMs: options.probeTimeoutMs ?? 5_000,
      });
      if (!probe.ok) {
        issues.push({
          level: 'WARN',
          code: 'DEVTO_CANONICAL_PROBE_WARN',
          field: 'canonicalUrl',
          message: `Canonical 探针告警（草稿模式放行，发布前请核实）：${probe.message}`,
        });
      }
    }
  }

  const prepared = prepareDevtoBodyDetailed(article.body || '');
  issues.push(...prepared.warnings);

  const errors = issues.filter((i) => i.level === 'ERROR');
  const warnings = issues.filter((i) => i.level === 'WARN');

  return {
    ok: errors.length === 0,
    tags: tagRes.tags,
    bodyMarkdown: prepared.body,
    errors,
    warnings,
    issues,
  };
}
