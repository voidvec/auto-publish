import {
  EXIT_CODES,
  ReconcileRequiredError,
  assertLoopbackCdpEndpoint,
  createMcpHandler,
} from '@auto-publish/publisher-core';

export const ZHIHU_CONTRACT = Object.freeze({
  platform: 'zhihu',
  status: 'stub',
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
export function isZhihuLinkAllowed(urlString, allowlist = ['github.com/voidvec/*', 'blog.c0ding.cc', 'voidvec.github.io']) {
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
 * Placeholder driver contract for Zhihu (does not bundle Wechatsync GPL-3.0 code).
 */
export class ZhihuDraftAdapter {
  constructor(options = {}) {
    this.driver = options.driver || 'Wechatsync';
    this.supportsRemoteDraft = Boolean(options.supportsRemoteDraft ?? ZHIHU_CONTRACT.supportsRemoteDraft);
    this.cdpEndpoint = options.cdpEndpoint || null;
    if (this.cdpEndpoint) {
      assertLoopbackCdpEndpoint(this.cdpEndpoint);
    }
  }

  async pushDraft(payload = {}) {
    if (payload.dryRun !== false) {
      return {
        ok: true,
        platform: 'zhihu',
        simulated: true,
        driver: this.driver,
        supportsRemoteDraft: this.supportsRemoteDraft,
        aiDisclosure: payload.aiDisclosure || 'none',
        manualReconcileRequired: false,
      };
    }
    throw new ReconcileRequiredError(
      'zhihu 实盘草稿写入尚未挂载宿主驱动（Wechatsync/CdpDraftEnhancer/ZhihuSync），请保持人工 reconcile 边界。',
      { driver: this.driver, exitCode: EXIT_CODES.RECONCILE_REQUIRED }
    );
  }
}

export function createZhihuMcpHandler() {
  return createMcpHandler({
    serverInfo: { name: 'zhihu-publish', version: '0.1.0' },
    tools: [
      { name: 'zhihu_get_contract', description: '返回知乎空壳适配器契约与预留驱动清单', inputSchema: { type: 'object', properties: {} } },
    ],
    onToolCall: async (name) => {
      if (name === 'zhihu_get_contract') return { ok: true, contract: ZHIHU_CONTRACT };
      throw new Error(`未知知乎 MCP Tool: ${name}`);
    },
  });
}
