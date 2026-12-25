import {
  EXIT_CODES,
  PolicyBlockedError,
  ReconcileRequiredError,
  assertLoopbackCdpEndpoint,
  buildPlatformDraftUrl,
  createMcpHandler,
  runWechatsyncDraft,
  splitMarkdownSegments,
} from '@auto-publish/publisher-core';

export const ZHIHU_CONTRACT = Object.freeze({
  platform: 'zhihu',
  status: 'wechatsync-bridge-ready',
  supportsRemoteDraft: true,
  manualReconcileBoundary: true,
  reservedDrivers: ['Wechatsync', 'CdpDraftEnhancer', 'ZhihuSync'],
  bundlesUpstreamGplSource: false,
  defaultDryRun: true,
  aiDisclosureLedgerRequired: true,
});

/**
 * Evaluate Zhihu two-hop link allowlist against policies/zhihu.json patterns.
 */
export function isZhihuLinkAllowed(
  urlString,
  allowlist = ['github.com/voidvec/*', 'blog.c0ding.cc', 'voidvec.github.io']
) {
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    return false;
  }
  const hostPath = `${parsed.hostname.toLowerCase()}${parsed.pathname}`;
  return allowlist.some((pattern) => {
    const p = String(pattern).toLowerCase();
    if (p.endsWith('/*')) {
      const prefix = p.slice(0, -1);
      return hostPath.startsWith(prefix);
    }
    return parsed.hostname.toLowerCase() === p;
  });
}

/**
 * Find any external prose URLs not covered by the Zhihu two-hop allowlist.
 */
export function findDisallowedZhihuLinks(markdown, allowlist) {
  const disallowed = [];
  const urlRegex = /https?:\/\/[^\s)>"']+/gi;
  for (const seg of splitMarkdownSegments(markdown || '')) {
    if (seg.type !== 'prose') continue;
    let m;
    while ((m = urlRegex.exec(seg.content)) !== null) {
      const url = m[0].replace(/[.,;!?]+$/, '');
      if (!isZhihuLinkAllowed(url, allowlist)) {
        disallowed.push({ url, line: seg.line });
      }
    }
  }
  return disallowed;
}

/**
 * Zhihu draft adapter (does not bundle Wechatsync GPL-3.0 code; invokes external CLI bridge).
 */
export class ZhihuDraftAdapter {
  constructor(options = {}) {
    this.driver = options.driver || 'Wechatsync';
    this.supportsRemoteDraft = Boolean(options.supportsRemoteDraft ?? ZHIHU_CONTRACT.supportsRemoteDraft);
    this.cdpEndpoint = options.cdpEndpoint || null;
    this.allowlist = options.allowlist;
    if (this.cdpEndpoint) {
      assertLoopbackCdpEndpoint(this.cdpEndpoint);
    }
  }

  async pushDraft(payload = {}) {
    const content = String(payload.content || '');
    if (content) {
      const badLinks = findDisallowedZhihuLinks(content, this.allowlist);
      if (badLinks.length > 0) {
        throw new PolicyBlockedError(
          `知乎两跳外链白名单拦截：检测到 ${badLinks.length} 个未授权外链（${badLinks[0].url}）`,
          badLinks.map((b) => ({
            level: 'ERROR',
            code: 'ZHIHU_LINK_NOT_ALLOWED',
            field: 'body',
            line: b.line,
            message: `不在知乎两跳白名单内：${b.url}`,
          }))
        );
      }
    }

    if (payload.dryRun !== false) {
      return {
        ok: true,
        platform: 'zhihu',
        simulated: true,
        driver: this.driver,
        supportsRemoteDraft: this.supportsRemoteDraft,
        aiDisclosure: payload.aiDisclosure || 'none',
        draftUrl: buildPlatformDraftUrl('zhihu', null),
        manualReconcileRequired: false,
      };
    }

    if (this.driver === 'Wechatsync' && (payload.markdownPath || payload.execImpl)) {
      const res = await runWechatsyncDraft({
        platform: 'zhihu',
        markdownPath: payload.markdownPath,
        title: payload.title || '',
        content,
        compiledDir: payload.compiledDir,
        token: payload.token,
        timeoutMs: payload.timeoutMs,
        dryRun: false,
        signal: payload.signal,
        execImpl: payload.execImpl,
      });
      return {
        ...res,
        supportsRemoteDraft: this.supportsRemoteDraft,
        aiDisclosure: payload.aiDisclosure || 'none',
        manualReconcileRequired: false,
      };
    }

    throw new ReconcileRequiredError(
      'zhihu 实盘草稿写入尚未挂载宿主驱动或未传入 markdownPath（Wechatsync/CdpDraftEnhancer/ZhihuSync），请保持人工 reconcile 边界。',
      { driver: this.driver, exitCode: EXIT_CODES.RECONCILE_REQUIRED }
    );
  }
}

export function createZhihuMcpHandler() {
  return createMcpHandler({
    serverInfo: { name: 'zhihu-publish', version: '0.2.0' },
    tools: [
      { name: 'zhihu_get_contract', description: '返回知乎适配器契约与驱动清单', inputSchema: { type: 'object', properties: {} } },
    ],
    onToolCall: async (name) => {
      if (name === 'zhihu_get_contract') return { ok: true, contract: ZHIHU_CONTRACT };
      throw new Error(`未知知乎 MCP Tool: ${name}`);
    },
  });
}
