import crypto from 'node:crypto';
import path from 'node:path';
import {
  EXIT_CODES,
  LEDGER_STATES,
  PLATFORM_LOCK_STATUS,
  SQLITE_STATES,
  PublishLedger,
  SqliteStore,
  buildPlatformDraftUrl,
  loadMarkdownArticle,
  loadPolicyConfig,
  normalizeSourceKey,
  redactSecrets,
  sha256,
} from '@auto-publish/publisher-core';
import { runCli as runJuejinCli } from '@auto-publish/juejin';
import { ZHIHU_CONTRACT, ZhihuDraftAdapter } from '@auto-publish/zhihu';
import { CSDN_CONTRACT, CsdnDraftAdapter } from '@auto-publish/csdn';
import { WECHAT_ADAPTER_CONTRACT, WechatDraftAdapter, runWechatAdapter } from '@auto-publish/wechat-adapter';
import { DevtoDraftWriter, prepareDevtoBody, validateDevtoArticle } from '../../devto/src/index.mjs';
import { PublishService, createStudioServer, createMcpServer } from '../../studio/src/index.mjs';

const PLATFORMS = ['juejin', 'zhihu', 'csdn', 'wechat', 'devto'];

const HELP = `pub - auto-publish 多平台统一发布总入口

用法:
  pub list
  pub studio [--port 4318] [--sources <path>] [--db <path>]
  pub mcp [--sources <path>] [--db <path>]
  pub juejin [juejin-publish 参数...]
  pub zhihu [--markdown <file.md>] [--dry-run|--no-dry-run] [--driver Wechatsync|CdpDraftEnhancer|ZhihuSync] [--ledger <path>]
  pub csdn [--markdown <file.md>] [--dry-run|--no-dry-run] [--enable-toc] [--ledger <path>]
  pub wechat --markdown <file.md> [--account <alias>] [--dry-run]
  pub devto --markdown <file.md> [--dry-run|--no-dry-run] [--canonical-url <url>] [--series <name>] [--tags <a,b>] [--ai-disclosure <no_ai|some_ai|fully_autonomous>]

示例:
  node packages/cli/bin/pub.mjs juejin --markdown ./packages/juejin/examples/sample-article.md --taxonomy ./packages/juejin/examples/juejin-taxonomy.sample.json --dry-run
`;

function getFlagValue(args, flag) {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  const prefix = `${flag}=`;
  const hit = args.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : null;
}

export async function runPubCli(argv = process.argv.slice(2)) {
  const [platform, ...rest] = argv;
  if (!platform || platform === '--help' || platform === '-h') {
    process.stdout.write(HELP);
    return EXIT_CODES.OK;
  }
  if (platform === 'list') {
    process.stdout.write(`${JSON.stringify({ ok: true, platforms: PLATFORMS }, null, 2)}\n`);
    return EXIT_CODES.OK;
  }

  try {
    if (platform === 'studio') {
      const portRaw = getFlagValue(rest, '--port');
      const port = portRaw ? Number(portRaw) : 4318;
      const sourcesConfigPath = getFlagValue(rest, '--sources') || undefined;
      const dbPath = getFlagValue(rest, '--db') || undefined;
      const studio = createStudioServer({ port, sourcesConfigPath, dbPath });
      const info = await studio.listen();
      process.stdout.write(`\nauto-publish Studio 已启动（仅监听 127.0.0.1，只读原稿）\n`);
      process.stdout.write(`打开地址：${info.url}\n`);
      process.stdout.write(`按 Ctrl+C 停止服务。\n\n`);
      await new Promise((resolve) => {
        const shutdown = async () => {
          await studio.close();
          resolve();
        };
        process.once('SIGINT', shutdown);
        process.once('SIGTERM', shutdown);
      });
      return EXIT_CODES.OK;
    }
    if (platform === 'mcp') {
      const sourcesConfigPath = getFlagValue(rest, '--sources') || undefined;
      const dbPath = getFlagValue(rest, '--db') || undefined;
      const service = new PublishService({
        sourcesConfigPath,
        dbPath,
        logger: (line) => process.stderr.write(`${line}\n`),
      });
      const mcp = createMcpServer({ service });
      const shutdown = () => {
        mcp.close();
        service.close();
      };
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
      await mcp.start();
      service.close();
      return EXIT_CODES.OK;
    }
    if (platform === 'juejin') {
      return await runJuejinCli(rest);
    }
    if (platform === 'zhihu') {
      const driver = getFlagValue(rest, '--driver') || 'Wechatsync';
      const markdownPath = getFlagValue(rest, '--markdown');
      const ledgerPath = getFlagValue(rest, '--ledger');
      const dryRun = !rest.includes('--no-dry-run');
      const article = markdownPath
        ? await loadMarkdownArticle(markdownPath, { stripLeadingComments: true })
        : null;

      const adapter = new ZhihuDraftAdapter({ driver });
      const res = await adapter.pushDraft({
        dryRun,
        markdownPath,
        title: article?.title || '',
        content: article?.body || '',
      });
      if (!dryRun && article) {
        const ledger = new PublishLedger(ledgerPath || undefined);
        await ledger.upsert(`zhihu:${article.fingerprint}`, {
          platform: 'zhihu',
          title: article.title,
          sourcePath: article.sourcePath,
          state: LEDGER_STATES.DRAFT,
          draftId: res.draftId || null,
          draftUrl: res.draftUrl || null,
        });
      }
      process.stdout.write(
        `${JSON.stringify({ ...res, metadataSource: article?.metadataSource || null, contract: ZHIHU_CONTRACT }, null, 2)}\n`
      );
      return EXIT_CODES.OK;
    }
    if (platform === 'csdn') {
      const markdownPath = getFlagValue(rest, '--markdown');
      const ledgerPath = getFlagValue(rest, '--ledger');
      const dryRun = !rest.includes('--no-dry-run');
      const enableToc = rest.includes('--enable-toc');
      const article = markdownPath
        ? await loadMarkdownArticle(markdownPath, { stripLeadingComments: true })
        : null;

      const adapter = new CsdnDraftAdapter();
      const res = await adapter.pushDraft({
        dryRun,
        enableToc,
        markdownPath,
        title: article?.title || '',
        content: article?.body || '',
      });
      if (!dryRun && article) {
        const ledger = new PublishLedger(ledgerPath || undefined);
        await ledger.upsert(`csdn:${article.fingerprint}`, {
          platform: 'csdn',
          title: article.title,
          sourcePath: article.sourcePath,
          state: LEDGER_STATES.DRAFT,
          draftId: res.draftId || null,
          draftUrl: res.draftUrl || null,
        });
      }
      process.stdout.write(
        `${JSON.stringify({ ...res, metadataSource: article?.metadataSource || null, contract: CSDN_CONTRACT }, null, 2)}\n`
      );
      return EXIT_CODES.OK;
    }
    if (platform === 'wechat') {
      const markdownPath = getFlagValue(rest, '--markdown');
      if (!markdownPath) {
        process.stdout.write(`${JSON.stringify({ ok: true, contract: WECHAT_ADAPTER_CONTRACT, note: '传入 --markdown <path> 可生成外部 baoyu-post-to-wechat 调用描述符。' }, null, 2)}\n`);
        return EXIT_CODES.OK;
      }
      const dryRun = !rest.includes('--no-dry-run');
      const method = getFlagValue(rest, '--method') || 'api';
      const theme = getFlagValue(rest, '--theme') || 'default';
      const skillDir = getFlagValue(rest, '--skill-dir') || '';
      if (dryRun) {
        const res = await runWechatAdapter({ markdownPath, dryRun: true, method, theme, skillDir });
        process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
        return EXIT_CODES.OK;
      }

      const dbPath = getFlagValue(rest, '--db') || undefined;
      const explicitSourceKey = getFlagValue(rest, '--source-key');
      const article = await loadMarkdownArticle(markdownPath, { stripLeadingComments: true });
      const store = new SqliteStore(dbPath);
      const sourceKey = explicitSourceKey || normalizeSourceKey('cli', markdownPath);
      const contentHash = sha256(JSON.stringify({ platform: 'wechat', sourceKey, title: article.title, body: article.body }));
      const jobId = `job_cli_wechat_${crypto.randomBytes(4).toString('hex')}`;
      const batchId = `batch_cli_${Date.now()}`;
      try {
        const lock = store.getPlatformLock('wechat');
        if (lock.status === PLATFORM_LOCK_STATUS.LOCKED) {
          process.stderr.write(`${JSON.stringify({ ok: false, exitCode: EXIT_CODES.RECONCILE_REQUIRED, code: lock.reason_code || 'LOCKED', message: lock.reason_message || '公众号平台已锁定，请在 Studio WebUI 解锁' }, null, 2)}\n`);
          return EXIT_CODES.RECONCILE_REQUIRED;
        }
        const evalRes = store.evaluateRecord('wechat', sourceKey, contentHash, { mode: 'draft' });
        if (evalRes.action === 'blocked_reconcile') {
          process.stderr.write(`${JSON.stringify({ ok: false, exitCode: EXIT_CODES.RECONCILE_REQUIRED, code: 'LEDGER_PENDING_RECONCILE', message: evalRes.reason }, null, 2)}\n`);
          return EXIT_CODES.RECONCILE_REQUIRED;
        }
        const claim = store.claimPushJob({
          jobId,
          batchId,
          platform: 'wechat',
          sourceKey,
          previewHash: contentHash,
          leaseMs: 75_000,
          exclusivePlatformGroup: method === 'browser' ? ['wechat'] : null,
        });
        if (!claim.claimed) {
          const isReconcile = claim.reason === 'PENDING_RECONCILE';
          const exitCode = isReconcile ? EXIT_CODES.RECONCILE_REQUIRED : EXIT_CODES.ERROR;
          process.stderr.write(`${JSON.stringify({ ok: false, exitCode, code: claim.reason, message: isReconcile ? '检测到未核验记录或已回收僵尸任务，请先在 Studio WebUI 对账' : '公众号推送任务进行中' }, null, 2)}\n`);
          return exitCode;
        }
        const adapter = new WechatDraftAdapter({ method, theme, skillDir });
        try {
          const res = await adapter.pushDraft({
            dryRun: false,
            markdownPath,
            title: article.title,
            summary: article.briefContent,
            coverImage: article.coverImage,
            onBeforeRequest: () => store.renewJobLease(jobId, 30_000),
          });
          store.upsertRecord({
            platform: 'wechat',
            source_key: sourceKey,
            source_path: path.resolve(markdownPath),
            title: article.title,
            raw_hash: article.rawFingerprint,
            content_hash: contentHash,
            state: SQLITE_STATES.DRAFT,
            draft_id: res.draftId || null,
            draft_url: res.draftUrl,
            last_error: null,
          });
          store.updateJob(jobId, { stage: 'DONE', exit_code: EXIT_CODES.OK, draft_url: res.draftUrl, finished_at: new Date().toISOString() });
          store.appendAuditLog({ jobId, platform: 'wechat', stage: 'DONE', exitCode: EXIT_CODES.OK, message: `[cli] 公众号草稿已写入 media_id=${res.draftId || '-'}` });
          process.stdout.write(`${JSON.stringify({ ok: true, dryRun: false, sourceKey, ...res }, null, 2)}\n`);
          return EXIT_CODES.OK;
        } catch (pushErr) {
          const exitCode = typeof pushErr?.exitCode === 'number' ? pushErr.exitCode : EXIT_CODES.ERROR;
          if (exitCode === EXIT_CODES.AUTH_FAILED) {
            store.lockPlatform('wechat', { reasonCode: pushErr.code || 'WECHAT_AUTH_FAILED', reasonMessage: pushErr.message });
          }
          if (exitCode === EXIT_CODES.RECONCILE_REQUIRED) {
            store.upsertRecord({
              platform: 'wechat',
              source_key: sourceKey,
              source_path: path.resolve(markdownPath),
              title: article.title,
              state: SQLITE_STATES.PENDING_RECONCILE,
              draft_id: evalRes.record?.draft_id || null,
              draft_url: evalRes.record?.draft_url || buildPlatformDraftUrl('wechat', null),
              last_error: pushErr.message,
            });
          }
          store.updateJob(jobId, {
            stage: exitCode === EXIT_CODES.RECONCILE_REQUIRED ? 'PENDING_RECONCILE' : 'FAILED',
            exit_code: exitCode,
            error_code: pushErr.code || 'ERROR',
            error_message: redactSecrets(pushErr.message || String(pushErr)),
            finished_at: new Date().toISOString(),
          });
          throw pushErr;
        }
      } finally {
        store.close();
      }
    }
    if (platform === 'devto') {
      const markdownPath = getFlagValue(rest, '--markdown');
      if (!markdownPath) {
        process.stderr.write(`${JSON.stringify({ ok: false, exitCode: EXIT_CODES.ERROR, message: '缺少 --markdown <file.md>' }, null, 2)}\n`);
        return EXIT_CODES.ERROR;
      }
      const dryRun = !rest.includes('--no-dry-run');
      const dbPath = getFlagValue(rest, '--db') || undefined;
      const explicitSourceKey = getFlagValue(rest, '--source-key');
      const overrides = {};
      const canonicalUrl = getFlagValue(rest, '--canonical-url');
      const series = getFlagValue(rest, '--series');
      const tags = getFlagValue(rest, '--tags');
      const aiDisclosureLevel = getFlagValue(rest, '--ai-disclosure');
      if (canonicalUrl) overrides.canonicalUrl = canonicalUrl;
      if (series) overrides.series = series;
      if (tags) overrides.tags = tags;
      if (aiDisclosureLevel) overrides.aiDisclosureLevel = aiDisclosureLevel;

      const article = await loadMarkdownArticle(markdownPath, { overrides, stripLeadingComments: true });
      const policyCfg = await loadPolicyConfig(path.resolve(process.cwd(), 'policies'), 'devto');
      const body = prepareDevtoBody(article.body);
      const validation = await validateDevtoArticle(
        { ...article, body, hasFrontmatter: article.metadataSource === 'frontmatter' },
        policyCfg,
        { probeCanonical: false }
      );
      if (!validation.ok) {
        process.stderr.write(`${JSON.stringify({ ok: false, exitCode: EXIT_CODES.POLICY_BLOCKED, issues: validation.issues }, null, 2)}\n`);
        return EXIT_CODES.POLICY_BLOCKED;
      }
      if (dryRun) {
        process.stdout.write(
          `${JSON.stringify({ ok: true, dryRun: true, title: article.title, tags: validation.tags, canonicalUrl: article.canonicalUrl || null, series: article.series || null, warnings: validation.issues }, null, 2)}\n`
        );
        return EXIT_CODES.OK;
      }

      // Share the same SQLite store, platform lock, idempotency, and lease guard as Studio/MCP
      const store = new SqliteStore(dbPath);
      const sourceKey = explicitSourceKey || normalizeSourceKey('cli', markdownPath);
      const hashPayload = {
        platform: 'devto',
        sourceKey,
        title: article.title,
        category: article.category,
        tags: validation.tags,
        briefContent: article.briefContent,
        body,
      };
      if (article.canonicalUrl) hashPayload.canonicalUrl = article.canonicalUrl;
      if (article.series) hashPayload.series = article.series;
      if (article.aiDisclosureLevel) hashPayload.aiDisclosureLevel = article.aiDisclosureLevel;
      const contentHash = sha256(JSON.stringify(hashPayload));
      const jobId = `job_cli_devto_${crypto.randomBytes(4).toString('hex')}`;
      const batchId = `batch_cli_${Date.now()}`;

      try {
        const lock = store.getPlatformLock('devto');
        if (lock.status === PLATFORM_LOCK_STATUS.LOCKED) {
          process.stderr.write(`${JSON.stringify({ ok: false, exitCode: EXIT_CODES.RECONCILE_REQUIRED, code: lock.reason_code || 'LOCKED', message: lock.reason_message || 'Dev.to 平台已锁定，请先在 Studio WebUI 解锁' }, null, 2)}\n`);
          return EXIT_CODES.RECONCILE_REQUIRED;
        }
        const evalRes = store.evaluateRecord('devto', sourceKey, contentHash, { mode: 'draft' });
        if (evalRes.action === 'blocked_reconcile') {
          process.stderr.write(`${JSON.stringify({ ok: false, exitCode: EXIT_CODES.RECONCILE_REQUIRED, code: 'LEDGER_PENDING_RECONCILE', message: evalRes.reason }, null, 2)}\n`);
          return EXIT_CODES.RECONCILE_REQUIRED;
        }
        if (evalRes.action === 'skip_unchanged_draft') {
          const rec = evalRes.record;
          process.stdout.write(`${JSON.stringify({ ok: true, dryRun: false, skipped: true, action: 'skip_unchanged_draft', draftId: rec.draft_id, draftUrl: rec.draft_url || buildPlatformDraftUrl('devto', rec.draft_id), warnings: validation.issues }, null, 2)}\n`);
          return EXIT_CODES.OK;
        }

        const claim = store.claimPushJob({
          jobId,
          batchId,
          platform: 'devto',
          sourceKey,
          previewHash: contentHash,
          leaseMs: 30_000,
        });
        if (!claim.claimed) {
          const isReconcile = claim.reason === 'PENDING_RECONCILE';
          const exitCode = isReconcile ? EXIT_CODES.RECONCILE_REQUIRED : EXIT_CODES.ERROR;
          process.stderr.write(`${JSON.stringify({ ok: false, exitCode, code: claim.reason, message: isReconcile ? '检测到未核验记录或已回收僵尸任务，请先在 Studio WebUI 对账' : '同一文章已有推送任务进行中' }, null, 2)}\n`);
          return exitCode;
        }

        const writer = new DevtoDraftWriter({ apiKey: process.env.DEVTO_API_KEY });
        try {
          const res = await writer.upsertDraft({
            title: article.title,
            bodyMarkdown: body,
            tags: validation.tags,
            description: article.briefContent,
            series: article.series,
            canonicalUrl: article.canonicalUrl,
            mainImage: article.coverImage,
            aiDisclosureLevel: article.aiDisclosureLevel,
            existingDraftId: evalRes.record?.draft_id || null,
            onBeforeRequest: () => store.renewJobLease(jobId, 30_000),
          });
          store.upsertRecord({
            platform: 'devto',
            source_key: sourceKey,
            source_path: path.resolve(markdownPath),
            title: article.title,
            raw_hash: article.rawFingerprint,
            content_hash: contentHash,
            state: SQLITE_STATES.DRAFT,
            draft_id: res.draftId,
            draft_url: res.draftUrl,
            last_error: null,
          });
          store.updateJob(jobId, { stage: 'DONE', exit_code: EXIT_CODES.OK, draft_url: res.draftUrl, finished_at: new Date().toISOString() });
          store.appendAuditLog({ jobId, platform: 'devto', stage: 'DONE', exitCode: EXIT_CODES.OK, message: `[cli] 草稿已写入 ${res.draftUrl}` });
          process.stdout.write(`${JSON.stringify({ ok: true, dryRun: false, sourceKey, ...res, warnings: validation.issues }, null, 2)}\n`);
          return EXIT_CODES.OK;
        } catch (pushErr) {
          const exitCode = typeof pushErr?.exitCode === 'number' ? pushErr.exitCode : EXIT_CODES.ERROR;
          if (exitCode === EXIT_CODES.AUTH_FAILED) {
            store.lockPlatform('devto', { reasonCode: pushErr.code || 'DEVTO_AUTH_FAILED', reasonMessage: pushErr.message });
          }
          if (exitCode === EXIT_CODES.RECONCILE_REQUIRED) {
            store.upsertRecord({
              platform: 'devto',
              source_key: sourceKey,
              source_path: path.resolve(markdownPath),
              title: article.title,
              state: SQLITE_STATES.PENDING_RECONCILE,
              draft_id: evalRes.record?.draft_id || null,
              draft_url: evalRes.record?.draft_url || buildPlatformDraftUrl('devto', null),
              last_error: pushErr.message,
            });
          }
          store.updateJob(jobId, {
            stage: exitCode === EXIT_CODES.RECONCILE_REQUIRED ? 'PENDING_RECONCILE' : 'FAILED',
            exit_code: exitCode,
            error_code: pushErr.code || 'ERROR',
            error_message: redactSecrets(pushErr.message || String(pushErr)),
            finished_at: new Date().toISOString(),
          });
          throw pushErr;
        }
      } finally {
        store.close();
      }
    }
    if (platform === 'hexo') {
      const { exportHexoDraft, suggestSlugFromArticle } = await import('../../hexo/src/index.mjs');
      const markdownPath = getFlagValue(rest, '--markdown');
      const hexoRepoDir = getFlagValue(rest, '--hexo-repo') || process.env.HEXO_REPO_DIR || '';
      if (!markdownPath || !hexoRepoDir) {
        process.stderr.write(`${JSON.stringify({ ok: false, exitCode: EXIT_CODES.ERROR, message: '缺少 --markdown <file.md> 或 --hexo-repo <dir>' }, null, 2)}\n`);
        return EXIT_CODES.ERROR;
      }
      const dryRun = !rest.includes('--no-dry-run');
      const force = rest.includes('--force');
      const article = await loadMarkdownArticle(markdownPath, { stripLeadingComments: true });
      const slug = getFlagValue(rest, '--slug') || article.slug || suggestSlugFromArticle(article.title, path.basename(markdownPath));
      const baseUrl = getFlagValue(rest, '--base-url') || 'https://blog.c0ding.cc';
      const permalinkPattern = getFlagValue(rest, '--permalink') || 'posts/:abbrlink/';
      const res = await exportHexoDraft({
        hexoRepoDir,
        sourceRoots: [path.dirname(path.resolve(markdownPath))],
        blogCanonicalBaseUrl: baseUrl,
        permalinkPattern,
        title: article.title,
        body: article.body,
        categories: article.categories || [],
        tags: article.tags || [],
        description: article.briefContent,
        slug,
        abbrlink: article.abbrlink || '',
        disableNunjucks: !rest.includes('--enable-nunjucks'),
        force,
        dryRun,
        images: article.images || [],
      });
      process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
      return EXIT_CODES.OK;
    }
    if (platform === 'copypack') {
      const { buildCopyPack } = await import('../../copypack/src/index.mjs');
      const markdownPath = getFlagValue(rest, '--markdown');
      if (!markdownPath) {
        process.stderr.write(`${JSON.stringify({ ok: false, exitCode: EXIT_CODES.ERROR, message: '缺少 --markdown <file.md>' }, null, 2)}\n`);
        return EXIT_CODES.ERROR;
      }
      const overrides = {};
      const canonicalUrl = getFlagValue(rest, '--canonical-url');
      const subreddit = getFlagValue(rest, '--subreddit');
      const redditMode = getFlagValue(rest, '--reddit-mode');
      const hnType = getFlagValue(rest, '--hn-type');
      const submitUrl = getFlagValue(rest, '--submit-url');
      if (canonicalUrl) overrides.canonicalUrl = canonicalUrl;
      if (subreddit) overrides.subreddit = subreddit;
      if (redditMode) overrides.redditMode = redditMode;
      if (hnType) overrides.hnType = hnType;
      if (submitUrl) overrides.submitUrl = submitUrl;
      const article = await loadMarkdownArticle(markdownPath, { overrides, stripLeadingComments: true });
      const policy = await loadPolicyConfig(path.resolve(process.cwd(), 'policies'), 'copypack');
      const baseUrl = getFlagValue(rest, '--base-url') || 'https://blog.c0ding.cc';
      const packs = buildCopyPack(article, { policy, blogCanonicalBaseUrl: baseUrl });
      const onlyPlatform = getFlagValue(rest, '--platform');
      const output = onlyPlatform && packs[onlyPlatform] ? packs[onlyPlatform] : packs;
      process.stdout.write(`${JSON.stringify({ ok: true, packs: output }, null, 2)}\n`);
      return EXIT_CODES.OK;
    }

    process.stderr.write(`${JSON.stringify({ ok: false, exitCode: EXIT_CODES.ERROR, message: `未知平台: ${platform}（支持: ${PLATFORMS.join(', ')}）` }, null, 2)}\n`);
    return EXIT_CODES.ERROR;
  } catch (err) {
    const exitCode = typeof err?.exitCode === 'number' ? err.exitCode : EXIT_CODES.ERROR;
    process.stderr.write(`${JSON.stringify({ ok: false, exitCode, code: err?.code || 'ERROR', message: redactSecrets(err?.message || String(err)) }, null, 2)}\n`);
    return exitCode;
  }
}
