import crypto from 'node:crypto';
import path from 'node:path';
import {
  EXIT_CODES,
  PLATFORM_LOCK_STATUS,
  SQLITE_STATES,
  SqliteStore,
  Semaphore,
  sha256,
  loadMarkdownArticle,
  loadPolicyConfig,
  runProseComplianceChecks,
  loadAccountCredentials,
  probeSession,
  buildPlatformDraftUrl,
  diagnosePublishError,
  PolicyBlockedError,
  ReconcileRequiredError,
  PublishCoreError,
  redactSecrets,
} from '@auto-publish/publisher-core';
import { loadTaxonomy } from '../../juejin/src/taxonomy/index.mjs';
import { validateArticlePolicy } from '../../juejin/src/policy/index.mjs';
import { JuejinTransport, JuejinDraftWriter, MockJuejinDraftWriter } from '../../juejin/src/transport/index.mjs';
import { ZhihuDraftAdapter, findDisallowedZhihuLinks } from '@auto-publish/zhihu';
import { CsdnDraftAdapter, prepareCsdnMarkdown } from '@auto-publish/csdn';
import { runWechatAdapter } from '@auto-publish/wechat-adapter';
import {
  loadSourcesConfig,
  scanSourceArticles,
  resolveArticleBySourceKey,
  inferRecommendedPlatforms,
} from './sources.mjs';

const SUPPORTED_PLATFORMS = ['juejin', 'zhihu', 'csdn', 'wechat'];
const JUEJIN_PROBE_URL = 'https://api.juejin.cn/user_api/v1/user/get';
const BATCH_DEADLINE_MS = 180_000;

export class PublishService {
  constructor(options = {}) {
    this.store = options.store || new SqliteStore(options.dbPath);
    this.sourcesConfigPath = options.sourcesConfigPath || null;
    this.policiesDir = options.policiesDir || path.resolve(process.cwd(), 'policies');
    this.taxonomyPath =
      options.taxonomyPath || path.resolve(process.cwd(), '.cache', 'juejin-taxonomy.json');
    this.compiledDir =
      options.compiledDir || path.resolve(process.cwd(), '.cache', 'compiled');
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.wechatsyncExecImpl = options.wechatsyncExecImpl || undefined;
    this.juejinWriterFactory = options.juejinWriterFactory || null;
    this.platformSemaphores = new Map(SUPPORTED_PLATFORMS.map((p) => [p, new Semaphore(1)]));
    this.activeBatches = new Map();
  }

  close() {
    this.store.close();
  }

  async getSources() {
    return loadSourcesConfig(this.sourcesConfigPath);
  }

  async listArticles({ sourceId = null, query = '' } = {}) {
    const { configPath, sources } = await this.getSources();
    const articles = await scanSourceArticles(sources, { sourceId, query });
    const records = this.store.listRecords({ limit: 500 });
    const byKey = new Map();
    for (const r of records) {
      if (!byKey.has(r.source_key)) byKey.set(r.source_key, {});
      byKey.get(r.source_key)[r.platform] = {
        state: r.state,
        draftId: r.draft_id,
        draftUrl: r.draft_url,
        updatedAt: r.updated_at,
      };
    }
    return {
      configPath,
      sources,
      articles: articles.map((a) => ({
        ...a,
        records: byKey.get(a.sourceKey) || {},
      })),
    };
  }

  async getArticleDetail(sourceKey) {
    const { sources } = await this.getSources();
    const resolved = await resolveArticleBySourceKey(sources, sourceKey);
    if (!resolved) {
      throw new PublishCoreError(`未找到文章或不在安全沙箱目录内：${sourceKey}`, {
        code: 'ARTICLE_NOT_FOUND',
        exitCode: EXIT_CODES.ERROR,
      });
    }
    const article = await loadMarkdownArticle(resolved.sourcePath, {
      stripLeadingComments: true,
    });
    const overridesByPlatform = {};
    const recordsByPlatform = {};
    for (const p of SUPPORTED_PLATFORMS) {
      overridesByPlatform[p] = this.store.getOverrides(p, sourceKey);
      recordsByPlatform[p] = this.store.getRecord(p, sourceKey);
    }
    return {
      sourceId: resolved.source.id,
      sourceName: resolved.source.name,
      sourceKey,
      sourcePath: resolved.sourcePath,
      fileName: path.basename(resolved.sourcePath),
      recommendedPlatforms: inferRecommendedPlatforms(
        path.basename(resolved.sourcePath),
        article.commentMeta?.platform || ''
      ),
      parsed: {
        title: article.title,
        category: article.category,
        tags: article.tags,
        briefContent: article.briefContent,
        coverImage: article.coverImage,
        metadataSource: article.metadataSource,
        rawFingerprint: article.rawFingerprint,
        bodyLength: article.body.length,
        bodyPreview: article.body.slice(0, 1200),
      },
      overridesByPlatform,
      recordsByPlatform,
    };
  }

  saveArticleOverrides(platform, sourceKey, overrides = {}) {
    if (!SUPPORTED_PLATFORMS.includes(platform)) {
      throw new PublishCoreError(`不支持的平台：${platform}`, { exitCode: EXIT_CODES.ERROR });
    }
    return this.store.saveOverrides(platform, sourceKey, overrides);
  }

  async probePlatformHealth(platform, { liveNetwork = false } = {}) {
    const lock = this.store.getPlatformLock(platform);
    const checkedAt = new Date().toISOString();

    if (platform === 'juejin') {
      const creds = await loadAccountCredentials({
        envPrefix: 'JUEJIN',
        account: 'default',
        allowMissing: true,
      });
      if (!creds.cookie && !creds.token) {
        return {
          platform,
          healthy: false,
          lock,
          detail: '未检测到 JUEJIN_COOKIE（请配置到 .env）',
          checkedAt,
        };
      }
      if (liveNetwork) {
        try {
          await probeSession(creds, {
            probeUrl: JUEJIN_PROBE_URL,
            skipNetwork: false,
            fetchImpl: this.fetchImpl,
          });
        } catch (err) {
          return {
            platform,
            healthy: false,
            lock,
            detail: redactSecrets(err.message),
            diagnosis: diagnosePublishError(err, { platform }),
            checkedAt,
          };
        }
      }
      return {
        platform,
        healthy: lock.status !== PLATFORM_LOCK_STATUS.LOCKED,
        lock,
        detail: lock.status === PLATFORM_LOCK_STATUS.LOCKED ? lock.reason_message : 'JUEJIN_COOKIE 已就绪',
        checkedAt,
      };
    }

    if (platform === 'zhihu' || platform === 'csdn') {
      const hasToken = Boolean((process.env.WECHATSYNC_TOKEN || '').trim());
      if (!hasToken) {
        return {
          platform,
          healthy: false,
          lock,
          detail: '未检测到 WECHATSYNC_TOKEN（请写入 .env 并开启独立 Chrome 桥接）',
          checkedAt,
        };
      }
      return {
        platform,
        healthy: lock.status !== PLATFORM_LOCK_STATUS.LOCKED,
        lock,
        detail:
          lock.status === PLATFORM_LOCK_STATUS.LOCKED
            ? lock.reason_message
            : 'Wechatsync Token 已就绪（需保持 publish-pilot 独立 Chrome 运行）',
        checkedAt,
      };
    }

    return {
      platform,
      healthy: true,
      lock,
      detail: '外部工具模式（baoyu-post-to-wechat，仅生成调用描述）',
      checkedAt,
    };
  }

  async probePlatforms(platforms = SUPPORTED_PLATFORMS, options = {}) {
    const list = (Array.isArray(platforms) && platforms.length > 0 ? platforms : SUPPORTED_PLATFORMS)
      .filter((p) => SUPPORTED_PLATFORMS.includes(p));
    const results = {};
    for (const p of list) {
      results[p] = await this.probePlatformHealth(p, options);
    }
    return results;
  }

  async unlockPlatform(platform) {
    if (!SUPPORTED_PLATFORMS.includes(platform)) {
      throw new PublishCoreError(`不支持的平台：${platform}`, { exitCode: EXIT_CODES.ERROR });
    }
    const probe = await this.probePlatformHealth(platform, { liveNetwork: platform === 'juejin' });
    if (!probe.healthy && probe.lock.status !== PLATFORM_LOCK_STATUS.LOCKED) {
      return { ok: false, platform, probe };
    }
    if (probe.diagnosis) {
      return { ok: false, platform, probe };
    }
    const unlocked = this.store.unlockPlatform(platform);
    this.store.appendAuditLog({
      platform,
      stage: 'UNLOCK',
      exitCode: EXIT_CODES.OK,
      message: `人工复检通过，已解锁平台 ${platform}`,
    });
    return { ok: true, platform, lock: unlocked };
  }

  async compileForPlatform(platform, sourcePath, sourceKey, runtimeOverrides = {}) {
    const savedOverrides = this.store.getOverrides(platform, sourceKey);
    const mergedOverrides = { ...savedOverrides, ...(runtimeOverrides || {}) };
    const policyCfg = await loadPolicyConfig(this.policiesDir, platform);

    const article = await loadMarkdownArticle(sourcePath, {
      overrides: mergedOverrides,
      stripLeadingComments: true,
      stripLeadingH1WhenUnstructured: platform === 'juejin',
      clampNonFrontmatterLimits: platform === 'juejin' ? policyCfg.limits : null,
    });

    const body =
      platform === 'csdn'
        ? prepareCsdnMarkdown(article.body, {
            stripLeadingComments: true,
            enableToc: Boolean(mergedOverrides.enableToc),
          })
        : article.body;

    const compiled = {
      platform,
      sourceKey,
      sourcePath,
      title: article.title,
      category: article.category,
      tags: article.tags,
      briefContent: article.briefContent,
      coverImage: article.coverImage,
      body,
      images: article.images,
      rawFingerprint: article.rawFingerprint,
      metadataSource: article.metadataSource,
      metadataWarnings: article.metadataWarnings || [],
      enableToc: Boolean(mergedOverrides.enableToc),
      aiDisclosure: mergedOverrides.aiDisclosure || 'none',
    };

    const previewHash = sha256(
      JSON.stringify({
        platform,
        sourceKey,
        title: compiled.title,
        category: compiled.category,
        tags: compiled.tags,
        briefContent: compiled.briefContent,
        body: compiled.body,
      })
    );

    return { compiled, policyCfg, previewHash };
  }

  async previewDraft({ sourceKey, platforms = [], overridesByPlatform = {} }) {
    const { sources } = await this.getSources();
    const resolved = await resolveArticleBySourceKey(sources, sourceKey);
    if (!resolved) {
      throw new PublishCoreError(`未找到文章或不在安全沙箱目录内：${sourceKey}`, {
        code: 'ARTICLE_NOT_FOUND',
        exitCode: EXIT_CODES.ERROR,
      });
    }

    const targets = platforms.filter((p) => SUPPORTED_PLATFORMS.includes(p));
    if (targets.length === 0) {
      throw new PublishCoreError('请至少选择一个目标平台', { exitCode: EXIT_CODES.ERROR });
    }

    const results = {};
    const previewHashes = {};

    for (const platform of targets) {
      const { compiled, policyCfg, previewHash } = await this.compileForPlatform(
        platform,
        resolved.sourcePath,
        sourceKey,
        overridesByPlatform[platform] || {}
      );
      previewHashes[platform] = previewHash;

      const lock = this.store.getPlatformLock(platform);
      const evalRes = this.store.evaluateRecord(platform, sourceKey, previewHash, { mode: 'draft' });

      const issues = [...compiled.metadataWarnings];
      let taxonomy = null;

      if (platform === 'juejin') {
        const taxonomyInfo = await loadTaxonomy(this.taxonomyPath);
        const policy = validateArticlePolicy(compiled, {
          taxonomySnapshot: taxonomyInfo.snapshot,
          taxonomyGraceExpired: taxonomyInfo.graceExpired,
          taxonomyStale: taxonomyInfo.stale,
          limits: policyCfg.limits,
          allowSimulatedImages: false,
        });
        issues.push(...policy.issues);
        taxonomy = policy.taxonomy;
      } else if (platform === 'zhihu') {
        const badLinks = findDisallowedZhihuLinks(compiled.body, policyCfg.two_hop_link_allowlist);
        for (const b of badLinks) {
          issues.push({
            level: 'ERROR',
            code: 'ZHIHU_LINK_NOT_ALLOWED',
            field: 'body',
            line: b.line,
            message: `不在知乎两跳白名单内：${b.url}`,
          });
        }
        issues.push(...runProseComplianceChecks(compiled.body, policyCfg));
      } else if (platform === 'csdn') {
        issues.push(...runProseComplianceChecks(compiled.body, policyCfg));
      }

      const errors = issues.filter((i) => i.level === 'ERROR');
      const warnings = issues.filter((i) => i.level === 'WARN');

      let diagnosis = null;
      if (lock.status === PLATFORM_LOCK_STATUS.LOCKED) {
        diagnosis = diagnosePublishError(
          new ReconcileRequiredError(lock.reason_message || '平台已锁定', { code: lock.reason_code }),
          { platform, draftUrl: evalRes.record?.draft_url }
        );
      } else if (evalRes.action === 'blocked_reconcile') {
        diagnosis = diagnosePublishError(
          new ReconcileRequiredError(evalRes.reason, { code: 'LEDGER_PENDING_RECONCILE' }),
          { platform, draftUrl: evalRes.record?.draft_url }
        );
      } else if (errors.length > 0) {
        diagnosis = diagnosePublishError(
          new PolicyBlockedError(`预检未通过，共 ${errors.length} 个错误`, issues),
          { platform }
        );
      }

      results[platform] = {
        ok: errors.length === 0 && lock.status !== PLATFORM_LOCK_STATUS.LOCKED && evalRes.action !== 'blocked_reconcile',
        platform,
        previewHash,
        ledgerAction: evalRes.action,
        existingRecord: evalRes.record,
        lock,
        metadata: {
          title: compiled.title,
          category: compiled.category,
          tags: compiled.tags,
          briefContent: compiled.briefContent,
          metadataSource: compiled.metadataSource,
          bodyLength: compiled.body.length,
        },
        taxonomy,
        errors,
        warnings,
        diagnosis,
      };
    }

    const batchPreviewHash = sha256(
      JSON.stringify(
        Object.keys(previewHashes)
          .sort()
          .map((k) => [k, previewHashes[k]])
      )
    );

    return {
      sourceKey,
      sourcePath: resolved.sourcePath,
      previewHashes,
      batchPreviewHash,
      platforms: results,
    };
  }

  async startPushBatch({
    sourceKey,
    platforms = [],
    previewHashes = {},
    overridesByPlatform = {},
    dryRun = false,
    force = false,
  }) {
    const preview = await this.previewDraft({ sourceKey, platforms, overridesByPlatform });

    for (const p of Object.keys(preview.platforms)) {
      if (previewHashes[p] && previewHashes[p] !== preview.previewHashes[p]) {
        throw new PolicyBlockedError(`平台 ${p} 的 previewHash 已过期，请重新预检后再推送。`, [
          { level: 'ERROR', code: 'PREVIEW_HASH_MISMATCH', field: 'previewHashes', message: '预检快照已变更' },
        ]);
      }
    }

    const batchId = `batch_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const jobs = [];
    for (const p of Object.keys(preview.platforms)) {
      const jobId = `job_${p}_${crypto.randomBytes(4).toString('hex')}`;
      const created = this.store.createJob({
        job_id: jobId,
        batch_id: batchId,
        platform: p,
        source_key: sourceKey,
        stage: 'QUEUED',
        preview_hash: preview.previewHashes[p],
      });
      jobs.push(created);
    }

    const batchController = new AbortController();
    const batchTimer = setTimeout(() => batchController.abort(), BATCH_DEADLINE_MS);

    const runner = Promise.all(
      jobs.map((job) =>
        this.executePlatformJob({
          job,
          previewItem: preview.platforms[job.platform],
          sourcePath: preview.sourcePath,
          overrides: overridesByPlatform[job.platform] || {},
          dryRun,
          force,
          signal: batchController.signal,
        })
      )
    ).finally(() => {
      clearTimeout(batchTimer);
      this.activeBatches.delete(batchId);
    });

    this.activeBatches.set(batchId, runner);
    return { batchId, jobs, waitForCompletion: () => runner };
  }

  async executePlatformJob({ job, previewItem, sourcePath, overrides, dryRun, force, signal }) {
    const sem = this.platformSemaphores.get(job.platform);
    const startTs = Date.now();
    await sem.acquire();
    try {
      this.store.updateJob(job.job_id, { stage: 'PRECHECKING' });

      if (!previewItem.ok) {
        const diag = previewItem.diagnosis;
        const exitCode = diag?.exitCode ?? EXIT_CODES.POLICY_BLOCKED;
        this.store.updateJob(job.job_id, {
          stage: exitCode === EXIT_CODES.RECONCILE_REQUIRED ? 'PENDING_RECONCILE' : 'FAILED',
          exit_code: exitCode,
          error_code: diag?.errorCode || 'POLICY_BLOCKED',
          error_message: diag?.title || '预检阻断',
          diagnosis: diag,
          finished_at: new Date().toISOString(),
        });
        this.store.appendAuditLog({
          jobId: job.job_id,
          platform: job.platform,
          stage: 'PRECHECKING',
          exitCode,
          durationMs: Date.now() - startTs,
          message: diag?.title || '预检阻断',
        });
        return;
      }

      if (previewItem.ledgerAction === 'skip_unchanged_draft' && !force && !dryRun) {
        const rec = previewItem.existingRecord;
        this.store.updateJob(job.job_id, {
          stage: 'DONE',
          exit_code: EXIT_CODES.OK,
          draft_url: rec?.draft_url || buildPlatformDraftUrl(job.platform, rec?.draft_id),
          warnings: [{ level: 'WARN', code: 'SKIP_UNCHANGED', message: '内容未变更，已复用现有草稿' }],
          finished_at: new Date().toISOString(),
        });
        return;
      }

      const { compiled } = await this.compileForPlatform(
        job.platform,
        sourcePath,
        job.source_key,
        overrides
      );

      this.store.updateJob(job.job_id, { stage: 'PUSHING' });
      let draftId = previewItem.existingRecord?.draft_id || null;
      let draftUrl = buildPlatformDraftUrl(job.platform, draftId);

      if (job.platform === 'juejin') {
        const creds = await loadAccountCredentials({
          envPrefix: 'JUEJIN',
          account: 'default',
          allowMissing: dryRun,
        });
        const writer = dryRun
          ? new MockJuejinDraftWriter()
          : this.juejinWriterFactory
            ? this.juejinWriterFactory(creds)
            : new JuejinDraftWriter({ creds, fetchImpl: this.fetchImpl });
        const transport = new JuejinTransport({ dryRun });
        const tx = await transport.createOrPublish({
          title: compiled.title,
          content: compiled.body,
          categoryId: previewItem.taxonomy.category.category_id,
          tagIds: previewItem.taxonomy.tags.map((t) => t.tag_id),
          briefContent: compiled.briefContent,
          coverImage: compiled.coverImage,
          existingDraftId: draftId,
          mode: 'draft',
          confirmPublish: false,
          writer,
          signal,
        });
        draftId = tx.draftId;
        draftUrl = buildPlatformDraftUrl('juejin', draftId);
      } else if (job.platform === 'zhihu') {
        const adapter = new ZhihuDraftAdapter();
        const res = await adapter.pushDraft({
          dryRun,
          markdownPath: sourcePath,
          compiledDir: this.compiledDir,
          title: compiled.title,
          content: compiled.body,
          token: process.env.WECHATSYNC_TOKEN || '',
          signal,
          execImpl: this.wechatsyncExecImpl,
        });
        draftId = res.draftId || null;
        draftUrl = res.draftUrl || buildPlatformDraftUrl('zhihu', draftId);
      } else if (job.platform === 'csdn') {
        const adapter = new CsdnDraftAdapter();
        const res = await adapter.pushDraft({
          dryRun,
          enableToc: compiled.enableToc,
          markdownPath: sourcePath,
          compiledDir: this.compiledDir,
          title: compiled.title,
          content: compiled.body,
          token: process.env.WECHATSYNC_TOKEN || '',
          signal,
          execImpl: this.wechatsyncExecImpl,
        });
        draftId = res.draftId || null;
        draftUrl = res.draftUrl || buildPlatformDraftUrl('csdn', draftId);
      } else if (job.platform === 'wechat') {
        await runWechatAdapter({ markdownPath: sourcePath, dryRun: true });
        draftUrl = buildPlatformDraftUrl('wechat', null);
      }

      if (!dryRun) {
        this.store.upsertRecord({
          platform: job.platform,
          source_key: job.source_key,
          source_path: sourcePath,
          title: compiled.title,
          raw_hash: compiled.rawFingerprint,
          content_hash: job.preview_hash,
          state: SQLITE_STATES.DRAFT,
          draft_id: draftId,
          draft_url: draftUrl,
          last_error: null,
        });
      }

      this.store.updateJob(job.job_id, {
        stage: 'DONE',
        exit_code: EXIT_CODES.OK,
        draft_url: draftUrl,
        warnings: previewItem.warnings,
        finished_at: new Date().toISOString(),
      });
      this.store.appendAuditLog({
        jobId: job.job_id,
        platform: job.platform,
        stage: 'DONE',
        exitCode: EXIT_CODES.OK,
        durationMs: Date.now() - startTs,
        message: `${dryRun ? '[dry-run] ' : ''}草稿已写入 ${draftUrl}`,
      });
    } catch (err) {
      const diag = diagnosePublishError(err, {
        platform: job.platform,
        draftUrl: previewItem.existingRecord?.draft_url || buildPlatformDraftUrl(job.platform, null),
      });

      if (
        diag.exitCode === EXIT_CODES.AUTH_FAILED ||
        diag.errorCode === 'AUTH_OR_CAPTCHA_REQUIRED' ||
        diag.errorCode === 'WECHATSYNC_BRIDGE_UNREACHABLE'
      ) {
        this.store.lockPlatform(job.platform, {
          reasonCode: diag.errorCode,
          reasonMessage: diag.title,
        });
      }

      if (!dryRun && diag.exitCode === EXIT_CODES.RECONCILE_REQUIRED) {
        this.store.upsertRecord({
          platform: job.platform,
          source_key: job.source_key,
          source_path: sourcePath,
          title: previewItem.metadata?.title || '',
          state: SQLITE_STATES.PENDING_RECONCILE,
          draft_url: previewItem.existingRecord?.draft_url || buildPlatformDraftUrl(job.platform, null),
          last_error: diag.detail,
        });
      }

      this.store.updateJob(job.job_id, {
        stage: diag.exitCode === EXIT_CODES.RECONCILE_REQUIRED ? 'PENDING_RECONCILE' : 'FAILED',
        exit_code: diag.exitCode,
        error_code: diag.errorCode,
        error_message: diag.title,
        diagnosis: diag,
        finished_at: new Date().toISOString(),
      });
      this.store.appendAuditLog({
        jobId: job.job_id,
        platform: job.platform,
        stage: 'FAILED',
        exitCode: diag.exitCode,
        durationMs: Date.now() - startTs,
        message: `${diag.errorCode}: ${diag.detail}`,
      });
    } finally {
      sem.release();
    }
  }

  getBatchStatus(batchId) {
    const jobs = this.store.getBatchJobs(batchId).map((j) => ({
      ...j,
      warnings: j.warnings_json ? JSON.parse(j.warnings_json) : [],
      diagnosis: j.diagnosis_json ? JSON.parse(j.diagnosis_json) : null,
    }));
    const allFinished =
      jobs.length > 0 && jobs.every((j) => ['DONE', 'FAILED', 'PENDING_RECONCILE'].includes(j.stage));
    return { batchId, allFinished, jobs };
  }

  listRecords(filter = {}) {
    return this.store.listRecords(filter);
  }

  reconcileRecord({ platform, sourceKey, resolution, remoteId = null, draftUrl = null }) {
    const updated = this.store.reconcileRecord(platform, sourceKey, {
      resolution,
      remoteId,
      draftUrl: draftUrl || (remoteId ? buildPlatformDraftUrl(platform, remoteId) : null),
    });
    this.store.appendAuditLog({
      platform,
      stage: 'RECONCILE',
      exitCode: EXIT_CODES.OK,
      message: `人工核验 ${sourceKey} -> ${resolution}`,
    });
    return updated;
  }

  listAuditLogs(filter = {}) {
    return this.store.listAuditLogs(filter);
  }
}
