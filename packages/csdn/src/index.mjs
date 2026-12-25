import {
  EXIT_CODES,
  ReconcileRequiredError,
  buildPlatformDraftUrl,
  createMcpHandler,
  runWechatsyncDraft,
} from '@auto-publish/publisher-core';

export const CSDN_CONTRACT = Object.freeze({
  platform: 'csdn',
  status: 'wechatsync-bridge-ready',
  supportsRemoteDraft: true,
  reservedDrivers: ['Wechatsync', 'editor.csdn.net/md'],
  bundlesUpstreamGplSource: false,
  stripLeadingHtmlComments: true,
  supportsEnableTocFlag: true,
  defaultDryRun: true,
});

/**
 * Strip leading HTML review comments (<!-- ... -->) before submitting Markdown to CSDN.
 * Preserves comments that appear later inside prose or code blocks.
 * @param {string} markdown
 * @returns {string}
 */
export function stripLeadingHtmlComments(markdown) {
  let out = String(markdown || '').replace(/\r\n/g, '\n');
  while (/^\s*<!--[\s\S]*?-->\s*/.test(out)) {
    out = out.replace(/^\s*<!--[\s\S]*?-->\s*/, '');
  }
  return out;
}

/**
 * Optionally prepend CSDN @[toc] directive when --enable-toc is requested.
 */
export function prepareCsdnMarkdown(markdown, options = {}) {
  let content = options.stripLeadingComments !== false
    ? stripLeadingHtmlComments(markdown)
    : String(markdown || '');
  if (options.enableToc && !content.trimStart().startsWith('@[toc]')) {
    content = `@[toc]\n\n${content}`;
  }
  return content;
}

export class CsdnDraftAdapter {
  constructor(options = {}) {
    this.driver = options.driver || 'Wechatsync';
    this.supportsRemoteDraft = Boolean(options.supportsRemoteDraft ?? CSDN_CONTRACT.supportsRemoteDraft);
  }

  async pushDraft(payload = {}) {
    const prepared = prepareCsdnMarkdown(payload.content || '', {
      stripLeadingComments: true,
      enableToc: Boolean(payload.enableToc),
    });
    if (payload.dryRun !== false) {
      return {
        ok: true,
        platform: 'csdn',
        simulated: true,
        driver: this.driver,
        enableToc: Boolean(payload.enableToc),
        preparedLength: prepared.length,
        draftUrl: buildPlatformDraftUrl('csdn', null),
      };
    }

    if (this.driver === 'Wechatsync' && (payload.markdownPath || payload.execImpl)) {
      const res = await runWechatsyncDraft({
        platform: 'csdn',
        markdownPath: payload.markdownPath,
        title: payload.title || '',
        content: prepared,
        compiledDir: payload.compiledDir,
        token: payload.token,
        timeoutMs: payload.timeoutMs,
        dryRun: false,
        signal: payload.signal,
        execImpl: payload.execImpl,
      });
      return {
        ...res,
        enableToc: Boolean(payload.enableToc),
        preparedLength: prepared.length,
      };
    }

    throw new ReconcileRequiredError(
      'csdn 实盘草稿写入尚未挂载宿主驱动或未传入 markdownPath（Wechatsync / editor.csdn.net/md），请人工核验后重试。',
      { driver: this.driver, exitCode: EXIT_CODES.RECONCILE_REQUIRED }
    );
  }
}

export function createCsdnMcpHandler() {
  return createMcpHandler({
    serverInfo: { name: 'csdn-publish', version: '0.2.0' },
    tools: [
      { name: 'csdn_get_contract', description: '返回 CSDN 适配器契约与驱动清单', inputSchema: { type: 'object', properties: {} } },
    ],
    onToolCall: async (name) => {
      if (name === 'csdn_get_contract') return { ok: true, contract: CSDN_CONTRACT };
      throw new Error(`未知 CSDN MCP Tool: ${name}`);
    },
  });
}
