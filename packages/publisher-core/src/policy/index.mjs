import path from 'node:path';
import { splitMarkdownSegments } from '../utils/content.mjs';
import { readJsonIfExists } from '../utils/fs.mjs';

export const DEFAULT_POLICY_LIMITS = Object.freeze({
  maxTitleLength: 100,
  maxBriefLength: 100,
  maxBodyLength: 120_000,
  maxTagsCount: 3,
});

/**
 * Load policy JSON files (common + optional platform override) and merge them.
 * @param {string} policyDir
 * @param {string} [platform]
 */
export async function loadPolicyConfig(policyDir, platform) {
  const common = (await readJsonIfExists(path.join(policyDir, 'common.json'))) || {};
  const specific = platform
    ? (await readJsonIfExists(path.join(policyDir, `${platform}.json`))) || {}
    : {};

  return {
    ...common,
    ...specific,
    blocked_shortlink_domains: Array.from(
      new Set([
        ...(common.blocked_shortlink_domains || []),
        ...(specific.blocked_shortlink_domains || []),
      ])
    ),
    tech_wx_allowlist: Array.from(
      new Set([
        ...(common.tech_wx_allowlist || []),
        ...(specific.tech_wx_allowlist || []),
      ])
    ),
    superlative_patterns: specific.superlative_patterns || common.superlative_patterns || [],
    wechat_diversion_patterns: specific.wechat_diversion_patterns || common.wechat_diversion_patterns || [],
    limits: {
      ...DEFAULT_POLICY_LIMITS,
      ...(common.limits || {}),
      ...(specific.limits || {}),
    },
  };
}

/**
 * Evaluate common prose-only compliance rules (WeChat diversion, shortlinks, superlatives).
 * Code blocks and inline code are strictly excluded to prevent false positives (e.g. `wxWidgets`).
 */
export function runProseComplianceChecks(body, policyConfig = {}) {
  const issues = [];
  const blockedDomains = policyConfig.blocked_shortlink_domains || [];
  const techAllowSet = new Set(
    (policyConfig.tech_wx_allowlist || []).map((x) => String(x).toLowerCase())
  );
  const wechatRegexes = (policyConfig.wechat_diversion_patterns || []).map((p) => new RegExp(p, 'gi'));
  const superlativeRegexes = (policyConfig.superlative_patterns || []).map((p) => new RegExp(p, 'g'));

  const segments = splitMarkdownSegments(body || '');
  for (const seg of segments) {
    if (seg.type !== 'prose') continue;

    for (const re of wechatRegexes) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(seg.content)) !== null) {
        const candidate = (m[1] || '').trim().toLowerCase();
        if (candidate && techAllowSet.has(candidate)) continue;
        issues.push({
          level: 'ERROR',
          code: 'PROHIBITED_DIVERSION_WECHAT',
          field: 'body',
          line: seg.line,
          message: `检测到疑似违规导流/微信引流或二维码引导："${m[0]}"`,
        });
      }
    }

    const urlRegex = /https?:\/\/([a-zA-Z0-9.-]+)(?:\/[^\s)\]]*)?/gi;
    let u;
    while ((u = urlRegex.exec(seg.content)) !== null) {
      const host = u[1].toLowerCase();
      if (blockedDomains.some((d) => host === d || host.endsWith(`.${d}`))) {
        issues.push({
          level: 'ERROR',
          code: 'PROHIBITED_SHORT_OR_PAID_LINK',
          field: 'body',
          line: seg.line,
          message: `检测到短链或违规付费外链："${u[0]}"`,
        });
      }
    }

    for (const re of superlativeRegexes) {
      re.lastIndex = 0;
      let s;
      while ((s = re.exec(seg.content)) !== null) {
        issues.push({
          level: 'ERROR',
          code: 'PROHIBITED_SUPERLATIVE',
          field: 'body',
          line: seg.line,
          message: `检测到语境极限词/夸大宣传表述："${s[0]}"`,
        });
      }
    }
  }

  return issues;
}
