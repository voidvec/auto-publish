import {
  DEFAULT_POLICY_LIMITS,
  runProseComplianceChecks,
} from '@auto-publish/publisher-core';
import { resolveTaxonomySelection } from '../taxonomy/index.mjs';

const DEFAULT_SHORTLINK_DOMAINS = [
  't.cn', 'dwz.cn', 'url.cn', 'bit.ly', 'tinyurl.com', 'suo.im', 'mrw.so', 'mbd.pub', 'xiaobot.net',
];
const DEFAULT_TECH_WX_ALLOWLIST = [
  'wxwidgets', 'wxpython', 'wxapp', 'wxframe', 'wxwindow', 'wxc++', 'wxcore', 'wxbase', 'wxgtk', 'wxmsw', 'wxmac', 'wxapi', 'wxjs', 'wxpay_sdk',
];
const DEFAULT_WECHAT_PATTERNS = [
  '(?:加|联系|私信|关注|添加)(?:我|作者|博主|客服)?(?:的)?(?:微信|微信号|公众号|V信|wx|vx)\\s*(?:[:：号]?\\s*[a-zA-Z0-9_\\-]{3,})?',
  '(?:微信号|微信\\s*[:：]|vx\\s*[:：]|wx\\s*[:：]|V信\\s*[:：])\\s*([a-zA-Z][a-zA-Z0-9_\\-]{3,})',
  '(?:扫一扫|扫描|长按)(?:下方|下面)?(?:二维码|微信码)',
];
const DEFAULT_SUPERLATIVE_PATTERNS = [
  '(?:全网|业内|史上|全球|行业)\\s*(?:第一|最强|最优|最佳|唯一|顶级)',
  '(?:绝对|永久|保证)\\s*(?:有效|稳定|零风险|成功|不封号)',
  '100%\\s*(?:有效|成功|通过|包过|治愈)',
];

export function validateArticlePolicy(article, options = {}) {
  const limits = { ...DEFAULT_POLICY_LIMITS, ...(options.limits || {}) };
  const resolvedImages = options.resolvedImageUrls || {};
  const issues = [];

  if (!article.title || !String(article.title).trim()) {
    issues.push({ level: 'ERROR', code: 'MISSING_TITLE', field: 'title', message: '缺少必填字段 title' });
  } else if (article.title.length > limits.maxTitleLength) {
    issues.push({ level: 'ERROR', code: 'TITLE_TOO_LONG', field: 'title', message: `title 长度超过上限 ${limits.maxTitleLength}` });
  }
  if (article.briefContent && article.briefContent.length > limits.maxBriefLength) {
    issues.push({ level: 'ERROR', code: 'BRIEF_TOO_LONG', field: 'brief_content', message: `摘要长度超过上限 ${limits.maxBriefLength}` });
  }
  if (!article.body || !String(article.body).trim()) {
    issues.push({ level: 'ERROR', code: 'EMPTY_BODY', field: 'body', message: '文章正文不能为空' });
  } else if (article.body.length > limits.maxBodyLength) {
    issues.push({ level: 'ERROR', code: 'BODY_TOO_LONG', field: 'body', message: `正文长度超过上限 ${limits.maxBodyLength}` });
  }
  if (!article.category || !String(article.category).trim()) {
    issues.push({ level: 'ERROR', code: 'MISSING_CATEGORY', field: 'category', message: '缺少必填字段 category（Fail-closed 阻断）' });
  }
  const tags = Array.isArray(article.tags) ? article.tags.filter(Boolean) : [];
  if (tags.length === 0) {
    issues.push({ level: 'ERROR', code: 'MISSING_TAGS', field: 'tags', message: '缺少必填字段 tags（Fail-closed 阻断）' });
  } else if (tags.length > limits.maxTagsCount) {
    issues.push({ level: 'ERROR', code: 'TOO_MANY_TAGS', field: 'tags', message: `tags 数量超过上限 ${limits.maxTagsCount}` });
  }

  let taxonomyResolution = null;
  if (options.taxonomyGraceExpired) {
    issues.push({ level: 'ERROR', code: 'TAXONOMY_GRACE_EXPIRED', field: 'taxonomy', message: 'juejin-taxonomy.json 缓存超过 7 天宽限期' });
  } else if (options.taxonomyStale) {
    issues.push({ level: 'WARN', code: 'TAXONOMY_STALE', field: 'taxonomy', message: 'juejin-taxonomy.json 已超过 24h TTL（仍在 7 天宽限期内）' });
  }

  if (!options.taxonomySnapshot) {
    issues.push({ level: 'ERROR', code: 'TAXONOMY_MISSING', field: 'taxonomy', message: '未加载 juejin-taxonomy.json 白名单' });
  } else if (article.category && tags.length > 0 && !options.taxonomyGraceExpired) {
    taxonomyResolution = resolveTaxonomySelection(options.taxonomySnapshot, article.category, tags);
    if (!taxonomyResolution.ok) {
      for (const err of taxonomyResolution.errors) {
        issues.push({ level: 'ERROR', code: err.code, field: err.field, message: err.message, candidates: err.candidates });
      }
    }
  }

  for (const img of article.images || []) {
    if (img.isLocal && !resolvedImages[img.src] && !options.allowSimulatedImages) {
      issues.push({ level: 'ERROR', code: 'UNREPLACED_LOCAL_IMAGE', field: 'images', line: img.line, message: `存在未替换的本地图片路径：${img.src}` });
    }
  }

  const proseIssues = runProseComplianceChecks(article.body || '', {
    blocked_shortlink_domains: options.blockedDomains || DEFAULT_SHORTLINK_DOMAINS,
    tech_wx_allowlist: DEFAULT_TECH_WX_ALLOWLIST,
    wechat_diversion_patterns: DEFAULT_WECHAT_PATTERNS,
    superlative_patterns: DEFAULT_SUPERLATIVE_PATTERNS,
  });
  issues.push(...proseIssues);

  const errors = issues.filter((i) => i.level === 'ERROR');
  const warnings = issues.filter((i) => i.level === 'WARN');
  return { ok: errors.length === 0, errors, warnings, issues, taxonomy: taxonomyResolution };
}
