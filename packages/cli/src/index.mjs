import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EXIT_CODES,
  LEDGER_STATES,
  PLATFORM_LOCK_STATUS,
  SQLITE_STATES,
  PolicyBlockedError,
  PublishLedger,
  SqliteStore,
  buildPlatformDraftUrl,
  diagnosePublishError,
  expandHome,
  loadMarkdownArticle,
  loadPolicyConfig,
  normalizeSourceKey,
  redactSecrets,
  sha256,
} from '@auto-publish/publisher-core';
import { runCli as runJuejinCli } from '@auto-publish/juejin';
import { ZHIHU_CONTRACT, ZhihuDraftAdapter } from '@auto-publish/zhihu';
import { CSDN_CONTRACT, CsdnDraftAdapter, validateCsdnTitle } from '@auto-publish/csdn';
import { WECHAT_ADAPTER_CONTRACT, WechatDraftAdapter, runWechatAdapter } from '@auto-publish/wechat-adapter';
import { DevtoDraftWriter, prepareDevtoBody, validateDevtoArticle } from '@auto-publish/devto';
import { exportHexoDraft, suggestSlugFromArticle } from '@auto-publish/hexo';
import { buildCopyPack } from '@auto-publish/copypack';
import {
  buildListingKitBundle,
  listListingKitPlatforms,
  YoutubeAdapter,
  CreemAdapter,
  GumroadAdapter,
  LeanpubAdapter,
} from '@presskit/listing-kit';
import { PublishService, createStudioServer, createMcpServer } from '@auto-publish/studio';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_POLICIES_DIR = path.resolve(__dirname, '..', '..', '..', 'policies');
const PLATFORMS = [
  'juejin',
  'zhihu',
  'csdn',
  'wechat',
  'devto',
  'hexo',
  'copypack',
  'listing-kit',
  'youtube',
  'creem',
  'gumroad',
  'leanpub',
];

const HELP = `pub - presskit-publish 多平台统一发布总入口

用法:
  pub list
  pub studio [--port 4318] [--sources <path>] [--db <path>]
  pub mcp [--sources <path>] [--db <path>]
  pub juejin [juejin-publish 参数...]
  pub zhihu [--markdown <file.md>] [--dry-run|--no-dry-run] [--driver Wechatsync|CdpDraftEnhancer|ZhihuSync] [--db <path>] [--source-key <key>] [--ledger <path>]
  pub csdn [--markdown <file.md>] [--dry-run|--no-dry-run] [--enable-toc] [--db <path>] [--source-key <key>] [--ledger <path>]
  pub wechat --markdown <file.md> [--account <alias>] [--dry-run|--no-dry-run] [--db <path>] [--source-key <key>]
  pub devto --markdown <file.md> [--dry-run|--no-dry-run] [--canonical-url <url>] [--series <name>] [--tags <a,b>] [--ai-disclosure <no_ai|some_ai|fully_autonomous>] [--db <path>]
  pub hexo --markdown <file.md> --hexo-repo <dir> [--slug <slug>] [--base-url <url>] [--permalink <pattern>] [--dry-run|--no-dry-run] [--force]
  pub copypack --markdown <file.md> [--platform medium|reddit|hn] [--canonical-url <url>] [--subreddit <name>] [--hn-type show_hn|story]
  pub listing-kit [--input <listing.json|article.md>] [--platform <id|a,b|all|domestic|overseas>] [--out <dir>] [--dry-run|--no-dry-run] [--json]
  pub youtube --input <payload.json> [--dry-run]  (skeleton: --no-dry-run is blocked)
  pub creem --input <payload.json> [--dry-run]    (skeleton: --no-dry-run is blocked)
  pub gumroad --input <payload.json> [--dry-run]  (skeleton: --no-dry-run is blocked)
  pub leanpub --input <payload.json> [--dry-run]  (skeleton: --no-dry-run is blocked)

示例:
  node packages/cli/bin/pub.mjs juejin --markdown ./packages/juejin/examples/sample-article.md --taxonomy ./packages/juejin/examples/juejin-taxonomy.sample.json --dry-run
  node packages/cli/bin/pub.mjs listing-kit --input ./listing.json --platform domestic --dry-run --json
`;

/**
 * Derive a sourceKey consistent with Studio WebUI when `markdownPath` resides inside
 * one of the configured Studio `sources` roots (SQLite setting or external STUDIO_SOURCES_CONFIG);
 * otherwise fall back to `cli:<path>`.
 */
function resolveCliSourceKey(store, markdownPath, explicitSourceKey = null) {
  if (explicitSourceKey && String(explicitSourceKey).trim()) {
    return String(explicitSourceKey).trim();
  }
  let realFile;
  try {
    realFile = fs.realpathSync(path.resolve(markdownPath));
  } catch {
    realFile = path.resolve(markdownPath);
  }
  const cmpFile = process.platform === 'win32' ? realFile.toLowerCase() : realFile;

  const candidateSources = [];
  const savedSources = store?.getSetting?.('sources');
  if (Array.isArray(savedSources)) {
    candidateSources.push(...savedSources);
  }
  const extSourcesPath = process.env.STUDIO_SOURCES_CONFIG
    ? path.resolve(expandHome(process.env.STUDIO_SOURCES_CONFIG))
    : path.resolve(expandHome('~/.auto-publish/sources.json'));
  try {
    if (fs.existsSync(extSourcesPath)) {
      const parsed = JSON.parse(fs.readFileSync(extSourcesPath, 'utf8'));
      if (Array.isArray(parsed?.sources)) {
        candidateSources.push(...parsed.sources);
      }
    }
  } catch {
    // ignore unreadable external sources config
  }

  for (const src of candidateSources) {
    if (!src?.id || !src?.root) continue;
    let realRoot;
    try {
      realRoot = fs.realpathSync(path.resolve(expandHome(src.root)));
    } catch {
      continue;
    }
    const cmpRoot = process.platform === 'win32' ? realRoot.toLowerCase() : realRoot;
    const prefix = cmpRoot.endsWith(path.sep) ? cmpRoot : `${cmpRoot}${path.sep}`;
    if (cmpFile.startsWith(prefix)) {
      return normalizeSourceKey(src.id, realFile, realRoot);
    }
  }
  return normalizeSourceKey('cli', markdownPath);
}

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
      process.stdout.write(`\npresskit-publish Studio 已启动（仅监听 127.0.0.1，只读原稿）\n`);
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
    if (platform === 'zhihu' || platform === 'csdn') {
      const driver = platform === 'zhihu' ? (getFlagValue(rest, '--driver') || 'Wechatsync') : 'Wechatsync';
      const markdownPath = getFlagValue(rest, '--markdown');
      const ledgerPath = getFlagValue(rest, '--ledger');
      const dbPath = getFlagValue(rest, '--db') || undefined;
      const explicitSourceKey = getFlagValue(rest, '--source-key');
      const dryRun = !rest.includes('--no-dry-run');
      const enableToc = platform === 'csdn' && rest.includes('--enable-toc');
      const article = markdownPath
        ? await loadMarkdownArticle(markdownPath, { stripLeadingComments: true })
        : null;

      if (platform === 'csdn' && article) {
        const policy = await loadPolicyConfig(REPO_POLICIES_DIR, 'csdn');
        const titleCheck = validateCsdnTitle(article.title, policy?.limits);
        if (!titleCheck.ok) {
          throw new PolicyBlockedError(titleCheck.issues[0].message, titleCheck.issues);
        }
      }

      const adapter = platform === 'zhihu' ? new ZhihuDraftAdapter({ driver }) : new CsdnDraftAdapter();
      const contract = platform === 'zhihu' ? ZHIHU_CONTRACT : CSDN_CONTRACT;

      if (dryRun || !article) {
        const res = await adapter.pushDraft({
          dryRun,
          enableToc,
          markdownPath,
          title: article?.title || '',
          content: article?.body || '',
        });
        process.stdout.write(
          `${JSON.stringify({ ...res, metadataSource: article?.metadataSource || null, contract }, null, 2)}\n`
        );
        return EXIT_CODES.OK;
      }

      const store = new SqliteStore(dbPath);
      const sourceKey = resolveCliSourceKey(store, markdownPath, explicitSourceKey);
      const contentHash = sha256(
        JSON.stringify({ platform, sourceKey, title: article.title, body: article.body, enableToc })
      );
      const jobId = `job_cli_${platform}_${crypto.randomBytes(4).toString('hex')}`;
      const batchId = `batch_cli_${Date.now()}`;
      try {
        const lock = store.getPlatformLock(platform);
        if (lock.status === PLATFORM_LOCK_STATUS.LOCKED) {
          process.stderr.write(
            `${JSON.stringify({ ok: false, exitCode: EXIT_CODES.RECONCILE_REQUIRED, code: lock.reason_code || 'LOCKED', message: lock.reason_message || `${platform} 平台已锁定，请在 Studio WebUI 解锁` }, null, 2)}\n`
          );
          return EXIT_CODES.RECONCILE_REQUIRED;
        }
        const evalRes = store.evaluateRecord(platform, sourceKey, contentHash, { mode: 'draft' });
        if (evalRes.action === 'blocked_reconcile') {
          process.stderr.write(
            `${JSON.stringify({ ok: false, exitCode: EXIT_CODES.RECONCILE_REQUIRED, code: 'LEDGER_PENDING_RECONCILE', message: `${platform} 该文章存在未对账记录，请在 Studio WebUI 核验解锁` }, null, 2)}\n`
          );
          return EXIT_CODES.RECONCILE_REQUIRED;
        }
        const claim = store.claimPushJob({
          jobId,
          batchId,
          platform,
          sourceKey,
          previewHash: contentHash,
          leaseMs: 75_000,
          exclusivePlatformGroup: ['zhihu', 'csdn'],
        });
        if (!claim.claimed) {
          const code = claim.reason === 'PENDING_RECONCILE' ? 'LEDGER_PENDING_RECONCILE' : 'JOB_ALREADY_RUNNING';
          const exitCode = claim.reason === 'PENDING_RECONCILE' ? EXIT_CODES.RECONCILE_REQUIRED : EXIT_CODES.ERROR;
          process.stderr.write(
            `${JSON.stringify({ ok: false, exitCode, code, message: `无法抢占 ${platform} 推送任务：${claim.reason}` }, null, 2)}\n`
          );
          return exitCode;
        }

        const res = await adapter.pushDraft({
          dryRun: false,
          enableToc,
          markdownPath,
          title: article.title,
          content: article.body,
        });
        const draftId = res.draftId || null;
        const draftUrl = res.draftUrl || buildPlatformDraftUrl(platform, draftId);
        store.upsertRecord({
          platform,
          source_key: sourceKey,
          source_path: article.sourcePath,
          title: article.title,
          content_hash: contentHash,
          state: SQLITE_STATES.DRAFT,
          draft_id: draftId,
          draft_url: draftUrl,
          last_error: null,
        });
        store.updateJob(jobId, {
          stage: 'DONE',
          exit_code: EXIT_CODES.OK,
          draft_id: draftId,
          draft_url: draftUrl,
          finished_at: new Date().toISOString(),
        });
        store.appendAuditLog({
          jobId,
          platform,
          stage: 'DONE',
          exitCode: EXIT_CODES.OK,
          message: `[CLI] ${platform} 草稿已写入 ${draftUrl}`,
        });
        if (ledgerPath) {
          const ledger = new PublishLedger(ledgerPath);
          await ledger.upsert(`${platform}:${article.fingerprint}`, {
            platform,
            title: article.title,
            sourcePath: article.sourcePath,
            state: LEDGER_STATES.DRAFT,
            draftId,
            draftUrl,
          });
        }
        process.stdout.write(
          `${JSON.stringify({ ...res, sourceKey, metadataSource: article.metadataSource || null, contract }, null, 2)}\n`
        );
        return EXIT_CODES.OK;
      } catch (err) {
        const exitCode = typeof err?.exitCode === 'number' ? err.exitCode : EXIT_CODES.ERROR;
        if (exitCode === EXIT_CODES.AUTH_FAILED) {
          store.lockPlatform(platform, err.code || 'AUTH_FAILED', redactSecrets(err.message));
        } else if (exitCode === EXIT_CODES.RECONCILE_REQUIRED) {
          if (err.code === 'AUTH_OR_CAPTCHA_REQUIRED' || err.code === 'WECHATSYNC_BRIDGE_UNREACHABLE') {
            store.lockPlatform(platform, err.code, redactSecrets(err.message));
          } else {
            const existing = store.getRecord(platform, sourceKey);
            store.upsertRecord({
              platform,
              source_key: sourceKey,
              source_path: article.sourcePath,
              title: article.title,
              content_hash: contentHash,
              state: SQLITE_STATES.PENDING_RECONCILE,
              draft_id: existing?.draft_id || null,
              draft_url: existing?.draft_url || buildPlatformDraftUrl(platform, existing?.draft_id || null),
              last_error: redactSecrets(err.message),
            });
          }
        }
        store.updateJob(jobId, {
          stage: exitCode === EXIT_CODES.RECONCILE_REQUIRED ? 'PENDING_RECONCILE' : 'FAILED',
          exit_code: exitCode,
          error_code: err.code || 'ERROR',
          error_message: redactSecrets(err.message),
          finished_at: new Date().toISOString(),
        });
        store.appendAuditLog({
          jobId,
          platform,
          stage: 'FAILED',
          exitCode,
          message: redactSecrets(`[CLI] ${platform} 推送失败：${err.message}`),
        });
        throw err;
      } finally {
        store.close();
      }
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
      const policyCfg = await loadPolicyConfig(REPO_POLICIES_DIR, 'devto');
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
      const baseUrl = getFlagValue(rest, '--base-url') || process.env.BLOG_CANONICAL_BASE_URL || '';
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
      const policy = await loadPolicyConfig(REPO_POLICIES_DIR, 'copypack');
      const baseUrl = getFlagValue(rest, '--base-url') || process.env.BLOG_CANONICAL_BASE_URL || '';
      const packs = buildCopyPack(article, { policy, blogCanonicalBaseUrl: baseUrl });
      const onlyPlatform = getFlagValue(rest, '--platform');
      const output = onlyPlatform && packs[onlyPlatform] ? packs[onlyPlatform] : packs;
      process.stdout.write(`${JSON.stringify({ ok: true, packs: output }, null, 2)}\n`);
      return EXIT_CODES.OK;
    }
    if (platform === 'listing-kit') {
      const inputPath = getFlagValue(rest, '--input');
      const platformArg = getFlagValue(rest, '--platform');
      const outDir = getFlagValue(rest, '--out');
      const templatesDir = getFlagValue(rest, '--templates-dir') || undefined;
      const jsonMode = rest.includes('--json');
      const hasDryRunFlag = rest.includes('--dry-run');
      const hasNoDryRunFlag = rest.includes('--no-dry-run');
      if (hasDryRunFlag && hasNoDryRunFlag) {
        process.stderr.write(`${JSON.stringify({ ok: false, exitCode: EXIT_CODES.ERROR, message: '参数冲突：不能同时传入 --dry-run 与 --no-dry-run' }, null, 2)}\n`);
        return EXIT_CODES.ERROR;
      }
      const dryRun = !hasNoDryRunFlag;

      if (!inputPath) {
        if (!dryRun) {
          process.stderr.write(`${JSON.stringify({ ok: false, exitCode: EXIT_CODES.ERROR, message: '--no-dry-run 需要配合 --input 与 --out <dir> 使用' }, null, 2)}\n`);
          return EXIT_CODES.ERROR;
        }
        const platforms = listListingKitPlatforms({
          region: platformArg === 'domestic' || platformArg === 'overseas' ? platformArg : null,
        });
        const payload = {
          ok: true,
          dry_run: true,
          platforms,
          note: '传入 --input <listing.json|article.md> [--platform all|domestic|overseas|<id>] [--out <dir>] [--dry-run] [--json] 生成无脑上架包。',
        };
        if (jsonMode) {
          process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
        } else {
          const lines = platforms.map((p) => `- ${p.id} (${p.label}, ${p.region}, ${p.delivery_mode}): ${p.compliance_note}`);
          process.stdout.write(`${lines.join('\n')}\n`);
        }
        return EXIT_CODES.OK;
      }

      if (!dryRun && !outDir) {
        process.stderr.write(`${JSON.stringify({ ok: false, exitCode: EXIT_CODES.ERROR, message: '--no-dry-run 必须同时指定 --out <dir>' }, null, 2)}\n`);
        return EXIT_CODES.ERROR;
      }

      const resolvedInput = path.resolve(inputPath);
      if (!fs.existsSync(resolvedInput) || !fs.statSync(resolvedInput).isFile()) {
        process.stderr.write(`${JSON.stringify({ ok: false, exitCode: EXIT_CODES.ERROR, message: `输入文件不存在或不是普通文件: ${inputPath}` }, null, 2)}\n`);
        return EXIT_CODES.ERROR;
      }

      let baseInput;
      if (resolvedInput.toLowerCase().endsWith('.json')) {
        try {
          baseInput = JSON.parse(fs.readFileSync(resolvedInput, 'utf8').replace(/^\uFEFF/, ''));
        } catch (parseErr) {
          process.stderr.write(`${JSON.stringify({ ok: false, exitCode: EXIT_CODES.ERROR, code: 'INVALID_JSON', message: `JSON 解析失败 (${inputPath}): ${parseErr.message}` }, null, 2)}\n`);
          return EXIT_CODES.ERROR;
        }
      } else {
        const article = await loadMarkdownArticle(resolvedInput, { stripLeadingComments: true });
        baseInput = {
          title: article.title,
          summary: article.briefContent || '',
          description_md: article.body || '',
          tags: Array.isArray(article.tags) ? article.tags : [],
          files: [],
        };
      }

      const bundle = buildListingKitBundle(baseInput, {
        platform: platformArg,
        templatesDir,
        outDir,
        dryRun,
      });

      if (jsonMode) {
        process.stdout.write(`${JSON.stringify(bundle, null, 2)}\n`);
      } else {
        const rendered = bundle.kits
          .map((k) => `[${k.platform}] (${k.region} / ${k.delivery_mode}${k.written ? ` -> ${k.output_guide_path}` : ' / dry-run'})\n${k.guide_md}`)
          .join('\n\n');
        process.stdout.write(`${rendered}\n`);
      }
      return EXIT_CODES.OK;
    }
    if (platform === 'youtube' || platform === 'creem' || platform === 'gumroad' || platform === 'leanpub') {
      const inputPath = getFlagValue(rest, '--input');
      const hasDryRunFlag = rest.includes('--dry-run');
      const hasNoDryRunFlag = rest.includes('--no-dry-run');
      if (hasDryRunFlag && hasNoDryRunFlag) {
        process.stderr.write(`${JSON.stringify({ ok: false, exitCode: EXIT_CODES.ERROR, message: '参数冲突：不能同时传入 --dry-run 与 --no-dry-run' }, null, 2)}\n`);
        return EXIT_CODES.ERROR;
      }
      const dryRun = !hasNoDryRunFlag;
      if (!inputPath) {
        process.stderr.write(`${JSON.stringify({ ok: false, exitCode: EXIT_CODES.ERROR, message: `缺少 --input <payload.json>（${platform} 默认 --dry-run，不触发真实外网发布）` }, null, 2)}\n`);
        return EXIT_CODES.ERROR;
      }
      const resolvedInput = path.resolve(inputPath);
      if (!fs.existsSync(resolvedInput) || !fs.statSync(resolvedInput).isFile()) {
        process.stderr.write(`${JSON.stringify({ ok: false, exitCode: EXIT_CODES.ERROR, message: `输入文件不存在或不是普通文件: ${inputPath}` }, null, 2)}\n`);
        return EXIT_CODES.ERROR;
      }
      let payload;
      try {
        payload = JSON.parse(fs.readFileSync(resolvedInput, 'utf8').replace(/^\uFEFF/, ''));
      } catch (parseErr) {
        process.stderr.write(`${JSON.stringify({ ok: false, exitCode: EXIT_CODES.ERROR, code: 'INVALID_JSON', message: `JSON 解析失败 (${inputPath}): ${parseErr.message}` }, null, 2)}\n`);
        return EXIT_CODES.ERROR;
      }
      let result;
      if (platform === 'youtube') {
        const adapter = new YoutubeAdapter();
        result = await adapter.createPrivateUploadSession(payload, { dryRun });
      } else if (platform === 'creem') {
        const adapter = new CreemAdapter();
        result = await adapter.prepareDraftProductAndFiles(payload, { dryRun });
      } else if (platform === 'gumroad') {
        const adapter = new GumroadAdapter();
        result = await adapter.uploadAndAttachFile(payload, { dryRun });
      } else {
        const adapter = new LeanpubAdapter();
        result = await adapter.triggerJob(payload, { dryRun });
      }
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      if (result?.ok === false && Number.isInteger(result.exitCode)) {
        return result.exitCode;
      }
      return EXIT_CODES.OK;
    }

    process.stderr.write(`${JSON.stringify({ ok: false, exitCode: EXIT_CODES.ERROR, message: `未知平台: ${platform}（支持: ${PLATFORMS.join(', ')}）` }, null, 2)}\n`);
    return EXIT_CODES.ERROR;
  } catch (err) {
    const exitCode = typeof err?.exitCode === 'number' ? err.exitCode : EXIT_CODES.ERROR;
    const diag = diagnosePublishError(err, { platform });
    process.stderr.write(
      `${JSON.stringify(
        {
          ok: false,
          exitCode,
          code: err?.code || 'ERROR',
          message: redactSecrets(err?.message || String(err)),
          diagnosis: {
            title: diag.title,
            cause: diag.cause,
            steps: diag.steps,
          },
        },
        null,
        2
      )}\n`
    );
    return exitCode;
  }
}
