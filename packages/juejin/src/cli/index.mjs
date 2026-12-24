import {
  loadAccountCredentials,
  probeSession,
  HeartbeatMonitor,
  loadMarkdownArticle,
  PublishLedger,
  LEDGER_STATES,
  EXIT_CODES,
  PublishCoreError,
  PolicyBlockedError,
  redactSecrets,
} from '@auto-publish/publisher-core';
import { loadTaxonomy, syncTaxonomy } from '../taxonomy/index.mjs';
import { validateArticlePolicy } from '../policy/index.mjs';
import { uploadLocalImages, replaceImagePaths, ImageUploadCache } from '../imagex/index.mjs';
import { JuejinTransport } from '../transport/index.mjs';
import { startMcpStdioServer } from '../mcp/index.mjs';
import { parseArgs } from './args.mjs';
import { loadMergedConfig } from './config.mjs';

const JUEJIN_PROBE_URL = 'https://api.juejin.cn/user_api/v1/user/get';

export async function runPublishPipeline(cliArgs, config) {
  if (!cliArgs.markdown) {
    throw new PublishCoreError('请通过 --markdown 指定要处理的 Markdown 文件路径', {
      code: 'MISSING_MARKDOWN',
      exitCode: EXIT_CODES.POLICY_BLOCKED,
    });
  }
  const mode = config.mode === 'publish' ? 'publish' : 'draft';
  const dryRun = config.dryRun !== false;
  const article = await loadMarkdownArticle(cliArgs.markdown);
  const creds = await loadAccountCredentials({
    envPrefix: 'JUEJIN',
    account: config.account,
    credentialsDir: config.credentialsDir,
    allowMissing: dryRun,
  });
  await probeSession(creds, { probeUrl: JUEJIN_PROBE_URL, skipNetwork: dryRun });

  const taxonomyInfo = await loadTaxonomy(config.taxonomyPath);
  const ledger = new PublishLedger(config.ledgerPath);
  const decision = await ledger.evaluate(article.fingerprint, { mode, force: Boolean(cliArgs.force) });
  if (decision.action === 'blocked_reconcile') {
    throw new PublishCoreError(decision.reason, {
      code: 'LEDGER_PENDING_RECONCILE',
      exitCode: EXIT_CODES.RECONCILE_REQUIRED,
    });
  }

  const heartbeat = new HeartbeatMonitor(creds, {
    probeUrl: JUEJIN_PROBE_URL,
    onFailure: (err) => process.stderr.write(`[HEARTBEAT] ${redactSecrets(err.message)}\n`),
  });
  if (!dryRun) heartbeat.start();

  try {
    const uploadResult = await uploadLocalImages(article.images, {
      baseDir: article.baseDir,
      cache: new ImageUploadCache(config.imageCachePath),
      dryRun,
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
      return { status: 'skipped', reason: decision.reason, dryRun, mode, account: creds.summary(), fingerprint: article.fingerprint, warnings: policy.warnings };
    }

    const transport = new JuejinTransport({ rate: config.rateLimit.rate, burst: config.rateLimit.burst, dryRun });
    const txResult = await transport.createOrPublish({
      title: article.title,
      content: renderedBody,
      categoryId: policy.taxonomy.category.category_id,
      tagIds: policy.taxonomy.tags.map((t) => t.tag_id),
      briefContent: article.briefContent,
      coverImage: article.coverImage,
      existingDraftId: decision.record?.draftId || null,
      mode,
      confirmPublish: Boolean(cliArgs.confirmPublish),
      signal: heartbeat.signal,
    });

    if (!dryRun) {
      await ledger.upsert(article.fingerprint, {
        title: article.title,
        sourcePath: article.sourcePath,
        account: config.account,
        state: txResult.action === 'published' ? LEDGER_STATES.PUBLISHED : LEDGER_STATES.DRAFT,
        draftId: txResult.draftId,
        articleId: txResult.articleId,
      });
    }

    return {
      status: dryRun ? 'dry_run_ok' : 'ok',
      dryRun,
      mode,
      account: creds.summary(),
      fingerprint: article.fingerprint,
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

export async function runCli(argv = process.argv.slice(2)) {
  try {
    const cliArgs = parseArgs(argv);
    if (cliArgs.help) {
      process.stdout.write('用法: juejin-publish --markdown <file.md> [--dry-run] [--sync-taxonomy] | reconcile | mcp --transport stdio\n');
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
    const result = await runPublishPipeline(cliArgs, config);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return EXIT_CODES.OK;
  } catch (err) {
    const exitCode = err instanceof PublishCoreError ? err.exitCode : EXIT_CODES.ERROR;
    process.stderr.write(`${JSON.stringify({ ok: false, exitCode, code: err?.code || 'INTERNAL_ERROR', message: redactSecrets(err?.message || String(err)), details: err?.details || null }, null, 2)}\n`);
    return exitCode;
  }
}
