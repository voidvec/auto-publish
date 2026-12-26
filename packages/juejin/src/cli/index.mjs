import {
  loadAccountCredentials,
  probeSession,
  HeartbeatMonitor,
  loadMarkdownArticle,
  buildPlatformDraftUrl,
  PublishLedger,
  LEDGER_STATES,
  EXIT_CODES,
  PublishCoreError,
  PolicyBlockedError,
  ReconcileRequiredError,
  redactSecrets,
} from '@auto-publish/publisher-core';
import { loadTaxonomy, syncTaxonomy } from '../taxonomy/index.mjs';
import { validateArticlePolicy } from '../policy/index.mjs';
import { uploadLocalImages, replaceImagePaths, ImageUploadCache, LiveJuejinImageXAdapter } from '../imagex/index.mjs';
import {
  JuejinTransport,
  JuejinDraftWriter,
  MockJuejinDraftWriter,
} from '../transport/index.mjs';
import { startMcpStdioServer } from '../mcp/index.mjs';
import { parseArgs } from './args.mjs';
import { loadMergedConfig } from './config.mjs';

const JUEJIN_PROBE_URL = 'https://api.juejin.cn/user_api/v1/user/get';

function resolveWriterType(config) {
  const raw = String(config.writer || 'mock').trim().toLowerCase();
  if (raw !== 'mock' && raw !== 'live') {
    throw new PublishCoreError(`不支持的 --writer 参数: ${raw}（可选: mock | live）`, {
      code: 'INVALID_WRITER',
      exitCode: EXIT_CODES.ERROR,
    });
  }
  return raw;
}

export async function runPublishPipeline(cliArgs, config, options = {}) {
  if (!cliArgs.markdown) {
    throw new PublishCoreError('请通过 --markdown 指定要处理的 Markdown 文件路径', {
      code: 'MISSING_MARKDOWN',
      exitCode: EXIT_CODES.POLICY_BLOCKED,
    });
  }
  const mode = config.mode === 'publish' ? 'publish' : 'draft';
  const dryRun = config.dryRun !== false;
  const writerType = resolveWriterType(config);

  // Guard: never allow public publish without explicit --confirm-publish
  if (mode === 'publish' && cliArgs.confirmPublish !== true) {
    throw new PolicyBlockedError('公开发布被拒绝：仅当显式传入 --mode publish --confirm-publish 时才允许调用发布接口。', [
      { level: 'ERROR', code: 'CONFIRM_PUBLISH_REQUIRED', field: 'confirmPublish', message: '缺少 --confirm-publish 双重确认参数' },
    ]);
  }

  const overrides = {};
  if (cliArgs.title) overrides.title = cliArgs.title;
  if (cliArgs.category) overrides.category = cliArgs.category;
  if (cliArgs.tags) overrides.tags = cliArgs.tags;
  if (cliArgs.brief) overrides.brief = cliArgs.brief;
  if (cliArgs.cover) overrides.cover = cliArgs.cover;

  const article = await loadMarkdownArticle(cliArgs.markdown, {
    overrides,
    stripLeadingComments: true,
    stripLeadingH1WhenUnstructured: true,
    clampNonFrontmatterLimits: config.policy,
  });
  const isLiveWrite = !dryRun && writerType === 'live';

  const creds = await loadAccountCredentials({
    envPrefix: 'JUEJIN',
    account: config.account,
    credentialsDir: config.credentialsDir,
    allowMissing: !isLiveWrite,
  });
  await probeSession(creds, {
    probeUrl: JUEJIN_PROBE_URL,
    skipNetwork: !isLiveWrite,
    fetchImpl: options.fetchImpl,
  });

  const taxonomyInfo = await loadTaxonomy(config.taxonomyPath);
  const ledger = new PublishLedger(config.ledgerPath);
  const decision = await ledger.evaluate(article.fingerprint, { mode, force: Boolean(cliArgs.force) });
  if (decision.action === 'blocked_reconcile') {
    throw new PublishCoreError(decision.reason, {
      code: 'LEDGER_PENDING_RECONCILE',
      exitCode: EXIT_CODES.RECONCILE_REQUIRED,
    });
  }

  const logger = typeof options.logger === 'function'
    ? (line) => options.logger(redactSecrets(line))
    : (line) => process.stderr.write(`${redactSecrets(line)}\n`);

  const heartbeat = new HeartbeatMonitor(creds, {
    probeUrl: JUEJIN_PROBE_URL,
    fetchImpl: options.fetchImpl,
    onFailure: (err) => logger(`[HEARTBEAT] ${redactSecrets(err.message)}`),
  });
  if (isLiveWrite) heartbeat.start();

  try {
    const useMockImages = dryRun || writerType === 'mock';
    const imageAdapter = useMockImages
      ? undefined
      : options.imageAdapter || new LiveJuejinImageXAdapter({ creds, fetchImpl: options.fetchImpl });
    const uploadResult = await uploadLocalImages(article.images, {
      baseDir: article.baseDir,
      cache: new ImageUploadCache(config.imageCachePath),
      dryRun: useMockImages,
      adapter: imageAdapter,
      concurrency: 2,
      signal: heartbeat.signal,
    });
    const policy = validateArticlePolicy(article, {
      taxonomySnapshot: taxonomyInfo.snapshot,
      taxonomyGraceExpired: taxonomyInfo.graceExpired,
      taxonomyStale: taxonomyInfo.stale,
      resolvedImageUrls: uploadResult.urlMap,
      limits: config.policy,
    });
    if (Array.isArray(article.metadataWarnings) && article.metadataWarnings.length > 0) {
      policy.warnings.push(...article.metadataWarnings);
      policy.issues.push(...article.metadataWarnings);
    }
    if (!uploadResult.allSucceeded) {
      for (const f of uploadResult.results.filter((r) => r.status === 'failed')) {
        policy.issues.push({ level: 'ERROR', code: 'IMAGEX_UPLOAD_FAILED', field: 'images', message: `图片上传失败 (${f.src}): ${f.error}` });
      }
      policy.errors = policy.issues.filter((i) => i.level === 'ERROR');
      policy.ok = false;
    }
    if (!policy.ok) {
      throw new PolicyBlockedError(`Fail-closed 策略预检阻断，共 ${policy.errors.length} 个 ERROR 项`, policy.issues);
    }

    const renderedBody = replaceImagePaths(article.body, uploadResult.urlMap);
    if (decision.action === 'skip_published') {
      return { status: 'skipped', reason: decision.reason, dryRun, mode, writer: dryRun ? 'dry-run' : writerType, account: creds.summary(), fingerprint: article.fingerprint, warnings: policy.warnings };
    }

    let writer = options.writer || null;
    if (!dryRun && !writer) {
      if (writerType === 'mock') {
        writer = new MockJuejinDraftWriter();
      } else {
        writer = new JuejinDraftWriter({
          creds,
          fetchImpl: options.fetchImpl,
          timeoutMs: options.timeoutMs,
          logger,
        });
      }
    }

    const transport = new JuejinTransport({
      rate: config.rateLimit.rate,
      burst: config.rateLimit.burst,
      dryRun,
      sleepFn: options.sleepFn,
    });

    let txResult;
    try {
      txResult = await transport.createOrPublish({
        title: article.title,
        content: renderedBody,
        categoryId: policy.taxonomy.category.category_id,
        tagIds: policy.taxonomy.tags.map((t) => t.tag_id),
        briefContent: article.briefContent,
        coverImage: article.coverImage,
        existingDraftId: decision.record?.draftId || null,
        mode,
        confirmPublish: Boolean(cliArgs.confirmPublish),
        writer,
        signal: heartbeat.signal,
      });
    } catch (err) {
      if (!dryRun && err instanceof ReconcileRequiredError) {
        await ledger.upsert(article.fingerprint, {
          platform: 'juejin',
          title: article.title,
          sourcePath: article.sourcePath,
          account: config.account,
          state: LEDGER_STATES.PENDING_RECONCILE,
          lastError: redactSecrets(err.message),
          draftId: decision.record?.draftId || null,
          draftUrl: buildPlatformDraftUrl('juejin', decision.record?.draftId || null),
        });
      }
      throw err;
    }

    const draftUrl = buildPlatformDraftUrl('juejin', txResult.draftId);
    if (!dryRun) {
      await ledger.upsert(article.fingerprint, {
        platform: 'juejin',
        title: article.title,
        sourcePath: article.sourcePath,
        account: config.account,
        state: txResult.action === 'published' ? LEDGER_STATES.PUBLISHED : LEDGER_STATES.DRAFT,
        draftId: txResult.draftId,
        draftUrl,
        articleId: txResult.articleId,
      });
    }

    return {
      status: dryRun ? 'dry_run_ok' : 'ok',
      dryRun,
      mode,
      writer: dryRun ? 'dry-run' : writerType,
      account: creds.summary(),
      metadataSource: article.metadataSource,
      fingerprint: article.fingerprint,
      draftUrl,
      category: policy.taxonomy.category,
      tags: policy.taxonomy.tags,
      images: uploadResult.results,
      warnings: policy.warnings,
      transport: txResult,
      ledgerAction: decision.action,
      renderedPreviewLength: renderedBody.length,
    };
  } finally {
    heartbeat.stop();
  }
}

export async function runCli(argv = process.argv.slice(2), options = {}) {
  try {
    const cliArgs = parseArgs(argv);
    if (cliArgs.help) {
      process.stdout.write(
        '用法: juejin-publish --markdown <file.md> [--mode draft|publish] [--writer mock|live] [--dry-run|--no-dry-run] [--confirm-publish] [--sync-taxonomy] | reconcile | mcp --transport stdio\n'
      );
      return EXIT_CODES.OK;
    }
    if (cliArgs.version) {
      process.stdout.write('juejin-publish 0.1.0\n');
      return EXIT_CODES.OK;
    }
    const config = await loadMergedConfig(cliArgs);
    if (cliArgs.command === 'mcp') {
      await startMcpStdioServer({ config });
      return EXIT_CODES.OK;
    }
    if (cliArgs.command === 'reconcile') {
      const fingerprint = cliArgs.fingerprint || (cliArgs.markdown ? (await loadMarkdownArticle(cliArgs.markdown)).fingerprint : null);
      if (!fingerprint || !cliArgs.resolution) {
        throw new PublishCoreError('reconcile 需要提供 --fingerprint/--markdown 与 --resolution', { exitCode: EXIT_CODES.ERROR });
      }
      const ledger = new PublishLedger(config.ledgerPath);
      const updated = await ledger.reconcile(fingerprint, { resolution: cliArgs.resolution, remoteId: cliArgs.remoteId, note: cliArgs.note });
      process.stdout.write(`${JSON.stringify({ ok: true, reconciled: updated }, null, 2)}\n`);
      return EXIT_CODES.OK;
    }
    if (cliArgs.syncTaxonomy) {
      const result = await syncTaxonomy({ taxonomyPath: config.taxonomyPath });
      process.stdout.write(`${JSON.stringify({ ok: true, synced: result }, null, 2)}\n`);
      return EXIT_CODES.OK;
    }
    const result = await runPublishPipeline(cliArgs, config, options);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return EXIT_CODES.OK;
  } catch (err) {
    const exitCode = err instanceof PublishCoreError ? err.exitCode : EXIT_CODES.ERROR;
    process.stderr.write(`${JSON.stringify({ ok: false, exitCode, code: err?.code || 'INTERNAL_ERROR', message: redactSecrets(err?.message || String(err)), details: err?.details || null }, null, 2)}\n`);
    return exitCode;
  }
}
