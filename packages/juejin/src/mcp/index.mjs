import {
  listAccounts,
  loadMarkdownArticle,
  PublishLedger,
  createMcpHandler,
  startStdioMcpServer,
} from '@auto-publish/publisher-core';
import { loadTaxonomy } from '../taxonomy/index.mjs';
import { validateArticlePolicy } from '../policy/index.mjs';
import { uploadLocalImages, replaceImagePaths } from '../imagex/index.mjs';

const TOOLS = [
  { name: 'juejin_validate_draft', description: 'Fail-closed 校验 Markdown、分类/标签白名单与本地图片完整性', inputSchema: { type: 'object', required: ['markdownPath'], properties: { markdownPath: { type: 'string' }, taxonomyPath: { type: 'string' } } } },
  { name: 'juejin_list_accounts', description: '列出可用托管账号（脱敏）', inputSchema: { type: 'object', properties: {} } },
  { name: 'juejin_preview_render', description: '只读预览 Markdown 渲染结果', inputSchema: { type: 'object', required: ['markdownPath'], properties: { markdownPath: { type: 'string' } } } },
  { name: 'juejin_publish_article', description: '执行草稿或发布（默认 dryRun=true；公开发布必须 confirmPublish=true）', inputSchema: { type: 'object', required: ['markdownPath'], properties: { markdownPath: { type: 'string' }, account: { type: 'string' }, mode: { type: 'string', enum: ['draft', 'publish'], default: 'draft' }, dryRun: { type: 'boolean', default: true }, confirmPublish: { type: 'boolean', default: false }, taxonomyPath: { type: 'string' } } } },
  { name: 'juejin_get_status', description: '查询本地账本状态与 PENDING_RECONCILE 记录', inputSchema: { type: 'object', properties: { fingerprint: { type: 'string' }, ledgerPath: { type: 'string' } } } },
];

export function createJuejinMcpHandler(config = {}) {
  return createMcpHandler({
    serverInfo: { name: 'juejin-publish', version: '0.1.0' },
    tools: TOOLS,
    resources: [
      { uri: 'juejin://config/extend', name: 'EXTEND Config Spec', mimeType: 'text/markdown' },
      { uri: 'juejin://taxonomy', name: 'Juejin Taxonomy Whitelist', mimeType: 'application/json' },
    ],
    prompts: [{ name: 'publish-workflow', description: '四步安全发布引导流程' }],
    onToolCall: async (name, args = {}) => {
      if (name === 'juejin_list_accounts') {
        return { ok: true, accounts: await listAccounts({ envPrefix: 'JUEJIN', credentialsDir: config.credentialsDir }) };
      }
      if (name === 'juejin_get_status') {
        const ledger = new PublishLedger(args.ledgerPath || config.ledgerPath);
        if (args.fingerprint) return { ok: true, record: await ledger.get(args.fingerprint) };
        const records = await ledger.list();
        return { ok: true, count: records.length, records };
      }
      if (name === 'juejin_validate_draft') {
        const article = await loadMarkdownArticle(args.markdownPath);
        const tax = await loadTaxonomy(args.taxonomyPath || config.taxonomyPath).catch(() => null);
        const policy = validateArticlePolicy(article, {
          taxonomySnapshot: tax?.snapshot || null,
          taxonomyGraceExpired: tax?.graceExpired || false,
          taxonomyStale: tax?.stale || false,
          limits: config.policy,
        });
        return { ok: policy.ok, fingerprint: article.fingerprint, issues: policy.issues, taxonomy: policy.taxonomy };
      }
      if (name === 'juejin_preview_render') {
        const article = await loadMarkdownArticle(args.markdownPath);
        const sim = await uploadLocalImages(article.images, { baseDir: article.baseDir, dryRun: true });
        const rendered = replaceImagePaths(article.body, sim.urlMap);
        return { ok: true, readOnly: true, fingerprint: article.fingerprint, images: sim.results, totalLength: rendered.length };
      }
      if (name === 'juejin_publish_article') {
        const dryRun = args.dryRun !== false;
        const mode = args.mode === 'publish' ? 'publish' : 'draft';
        if (!dryRun && mode === 'publish' && args.confirmPublish !== true) {
          return { ok: false, blocked: true, code: 'DOUBLE_CONFIRM_REQUIRED', message: '公开发布必须经过双重确认（confirmPublish=true）。' };
        }
        const article = await loadMarkdownArticle(args.markdownPath);
        const tax = await loadTaxonomy(args.taxonomyPath || config.taxonomyPath);
        const sim = await uploadLocalImages(article.images, { baseDir: article.baseDir, dryRun: true });
        const policy = validateArticlePolicy(article, { taxonomySnapshot: tax.snapshot, resolvedImageUrls: sim.urlMap, limits: config.policy });
        if (!policy.ok) return { ok: false, blocked: true, code: 'POLICY_BLOCKED', issues: policy.issues };
        return { ok: true, dryRun, mode, fingerprint: article.fingerprint, category: policy.taxonomy.category, tags: policy.taxonomy.tags };
      }
      throw new Error(`未知 MCP Tool: ${name}`);
    },
    onResourceRead: async (uri) => {
      if (uri === 'juejin://config/extend') {
        return { contents: [{ uri, mimeType: 'text/markdown', text: '# juejin-publish EXTEND\n默认 dryRun=true，公开发布需 confirmPublish=true。\n' }] };
      }
      if (uri === 'juejin://taxonomy') {
        const tax = await loadTaxonomy(config.taxonomyPath).catch(() => null);
        return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(tax?.snapshot || { error: 'taxonomy_not_synced' }, null, 2) }] };
      }
      return null;
    },
    onPromptGet: async (name) => {
      if (name !== 'publish-workflow') return null;
      return {
        description: '四步安全发布引导流程',
        messages: [{ role: 'user', content: { type: 'text', text: '1) juejin_list_accounts -> 2) juejin_validate_draft -> 3) juejin_preview_render -> 4) 确认后 juejin_publish_article' } }],
      };
    },
  });
}

export async function startMcpStdioServer(options = {}) {
  return startStdioMcpServer(createJuejinMcpHandler(options.config || {}));
}
