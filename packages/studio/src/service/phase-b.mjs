import path from 'node:path';
import {
  EXIT_CODES,
  SQLITE_STATES,
  loadMarkdownArticle,
  loadPolicyConfig,
  PolicyBlockedError,
  PublishCoreError,
  redactSecrets,
} from '@auto-publish/publisher-core';
import { DevtoDraftWriter, probeCanonicalUrl } from '@auto-publish/devto';
import { exportHexoDraft, suggestSlugFromArticle } from '@auto-publish/hexo';
import { buildCopyPack, validateManualRegisteredUrl } from '@auto-publish/copypack';
import { resolveArticleBySourceKey } from '../sources.mjs';
import { DEFAULT_PLATFORM_DEFAULTS } from './constants.mjs';

/**
 * Phase B operations delegated from PublishService (strict one-way DAG; reads service state dynamically).
 */

export async function runExportToHexoDraft(
  service,
  {
    sourceKey,
    slug = '',
    categories = null,
    tags = null,
    disableNunjucks = undefined,
    force = false,
    dryRun = false,
  }
) {
  const settings = await service.getSettings();
  const { sources } = await service.getSources();
  const resolved = await resolveArticleBySourceKey(sources, sourceKey);
  if (!resolved) {
    throw new PublishCoreError(`未找到文章：${sourceKey}`, { exitCode: EXIT_CODES.ERROR });
  }
  const hexoCfg = settings.defaults.hexo || DEFAULT_PLATFORM_DEFAULTS.hexo;
  const savedOv = service.store.getOverrides('hexo', sourceKey) || {};
  const article = await loadMarkdownArticle(resolved.sourcePath, {
    overrides: savedOv,
    stripLeadingComments: true,
  });
  const finalSlug =
    slug ||
    savedOv.slug ||
    article.slug ||
    suggestSlugFromArticle(article.title, path.basename(resolved.sourcePath));
  const finalCategories = Array.isArray(categories) && categories.length > 0
    ? categories
    : article.categories || [];
  const finalTags = Array.isArray(tags) && tags.length > 0
    ? tags
    : article.tags || [];
  const existingRecord = service.store.getRecord('hexo', sourceKey);
  let res;
  try {
    res = await exportHexoDraft({
      hexoRepoDir: hexoCfg.hexoRepoDir,
      sourceRoots: sources.map((s) => s.root).filter(Boolean),
      blogCanonicalBaseUrl: hexoCfg.blogCanonicalBaseUrl,
      permalinkPattern: hexoCfg.permalinkPattern || 'posts/:abbrlink/',
      title: article.title,
      body: article.body,
      categories: finalCategories,
      tags: finalTags,
      description: article.briefContent,
      slug: finalSlug,
      abbrlink: article.abbrlink || existingRecord?.draft_id || '',
      disableNunjucks:
        disableNunjucks !== undefined
          ? Boolean(disableNunjucks)
          : hexoCfg.disableNunjucksDefault !== false,
      existingRecord,
      force: Boolean(force),
      dryRun: Boolean(dryRun),
      images: article.images || [],
    });
  } catch (err) {
    const exitCode = typeof err?.exitCode === 'number' ? err.exitCode : EXIT_CODES.ERROR;
    service.store.appendAuditLog({
      platform: 'hexo',
      stage: exitCode === EXIT_CODES.POLICY_BLOCKED ? 'POLICY_BLOCKED' : 'FAILED',
      exitCode,
      message: redactSecrets(`Hexo 导出被拦截 (${finalSlug})：${err?.message || String(err)}`),
    });
    throw err;
  }

  if (!dryRun) {
    service.store.upsertRecord({
      platform: 'hexo',
      source_key: sourceKey,
      source_path: resolved.sourcePath,
      title: article.title,
      content_hash: res.writtenSha256,
      state: SQLITE_STATES.DRAFT,
      draft_id: res.abbrlink,
      draft_url: res.canonicalUrl,
      last_error: null,
    });
    service.store.appendAuditLog({
      platform: 'hexo',
      stage: 'HEXO_EXPORT',
      exitCode: EXIT_CODES.OK,
      message: `已导出 Hexo 草稿 ${res.relPath} (abbrlink=${res.abbrlink})`,
    });
  }
  return res;
}

export async function runGenerateCopyPack(service, { sourceKey, overrides = {}, verifyLive = false }) {
  const settings = await service.getSettings();
  const { sources } = await service.getSources();
  const resolved = await resolveArticleBySourceKey(sources, sourceKey);
  if (!resolved) {
    throw new PublishCoreError(`未找到文章：${sourceKey}`, { exitCode: EXIT_CODES.ERROR });
  }
  const hexoCfg = settings.defaults.hexo || DEFAULT_PLATFORM_DEFAULTS.hexo;
  const hexoRec = service.store.getRecord('hexo', sourceKey);
  const devtoOv = service.store.getOverrides('devto', sourceKey) || {};
  const article = await loadMarkdownArticle(resolved.sourcePath, {
    overrides: { ...devtoOv, ...(overrides || {}) },
    stripLeadingComments: true,
  });
  const canonicalUrl = String(
    overrides?.canonicalUrl || article.canonicalUrl || hexoRec?.article_url || hexoRec?.draft_url || ''
  ).trim();
  const policy = await loadPolicyConfig(service.policiesDir, 'copypack');
  let canonicalProbe = null;
  if (verifyLive && canonicalUrl) {
    // SSRF guard: only allow live probing against the configured blogCanonicalBaseUrl origin
    const validatedUrl = validateManualRegisteredUrl('hexo', canonicalUrl, {
      blogCanonicalBaseUrl: hexoCfg.blogCanonicalBaseUrl,
    });
    canonicalProbe = await probeCanonicalUrl(validatedUrl, article.title, {
      fetchImpl: service.fetchImpl,
      timeoutMs: settings.timeouts.probeMs,
    });
  }
  const packs = buildCopyPack(
    { ...article, canonicalUrl },
    {
      policy,
      blogCanonicalBaseUrl: hexoCfg.blogCanonicalBaseUrl,
      canonicalProbe,
    }
  );
  return {
    sourceKey,
    canonicalUrl,
    canonicalProbe,
    packs,
    records: {
      hexo: hexoRec,
      medium: service.store.getRecord('medium', sourceKey),
      reddit: service.store.getRecord('reddit', sourceKey),
      hn: service.store.getRecord('hn', sourceKey),
    },
  };
}

export async function runRegisterManualPlatformUrl(service, { platform, sourceKey, url }) {
  const settings = await service.getSettings();
  const hexoCfg = settings.defaults.hexo || DEFAULT_PLATFORM_DEFAULTS.hexo;
  let normalizedUrl;
  try {
    normalizedUrl = validateManualRegisteredUrl(platform, url, {
      blogCanonicalBaseUrl: hexoCfg.blogCanonicalBaseUrl,
    });
  } catch (err) {
    const exitCode = typeof err?.exitCode === 'number' ? err.exitCode : EXIT_CODES.POLICY_BLOCKED;
    service.store.appendAuditLog({
      platform: platform || 'copypack',
      stage: 'POLICY_BLOCKED',
      exitCode,
      message: redactSecrets(`外链登记被拦截 (${platform})：${err?.message || String(err)}`),
    });
    throw err;
  }
  const { sources } = await service.getSources();
  const resolved = await resolveArticleBySourceKey(sources, sourceKey);
  const existing = service.store.getRecord(platform, sourceKey);
  const record = service.store.upsertRecord({
    platform,
    source_key: sourceKey,
    source_path: resolved?.sourcePath || existing?.source_path || null,
    title: existing?.title || path.basename(resolved?.sourcePath || sourceKey),
    content_hash: existing?.content_hash || null,
    state: SQLITE_STATES.PUBLISHED,
    draft_id: existing?.draft_id || null,
    draft_url: normalizedUrl,
    article_url: normalizedUrl,
    last_error: null,
  });
  service.store.appendAuditLog({
    platform,
    stage: 'REGISTER_URL',
    exitCode: EXIT_CODES.OK,
    message: `人工登记已发布外链 (${platform})：${normalizedUrl}`,
  });
  return record;
}

export async function runBackfillDevtoCanonical(
  service,
  { sourceKey, canonicalUrl = '', force = false }
) {
  const settings = await service.getSettings();
  const { sources } = await service.getSources();
  const resolved = await resolveArticleBySourceKey(sources, sourceKey);
  if (!resolved) {
    throw new PublishCoreError(`未找到文章：${sourceKey}`, { exitCode: EXIT_CODES.ERROR });
  }
  const hexoCfg = settings.defaults.hexo || DEFAULT_PLATFORM_DEFAULTS.hexo;
  const hexoRec = service.store.getRecord('hexo', sourceKey);
  const targetCanonical = String(
    canonicalUrl || hexoRec?.article_url || hexoRec?.draft_url || ''
  ).trim();
  let validatedUrl;
  let probe;
  try {
    if (!targetCanonical) {
      throw new PolicyBlockedError('缺少要回填的 Hexo Canonical URL，请先导出 Hexo 草稿或手动填写');
    }
    validatedUrl = validateManualRegisteredUrl('hexo', targetCanonical, {
      blogCanonicalBaseUrl: hexoCfg.blogCanonicalBaseUrl,
    });
    const article = await loadMarkdownArticle(resolved.sourcePath, { stripLeadingComments: true });
    probe = await probeCanonicalUrl(validatedUrl, article.title, {
      fetchImpl: service.fetchImpl,
      timeoutMs: settings.timeouts.probeMs,
    });
    if (!probe.ok && !force) {
      throw new PolicyBlockedError(
        `Canonical 活性探针未通过（${probe.message}），已阻止将尚未上线的链接回填到 Dev.to；请确认博客已部署上线，或勾选强制回填`,
        [{ level: 'ERROR', code: probe.reason || 'CANONICAL_PROBE_FAILED', field: 'canonicalUrl', message: probe.message }]
      );
    }
  } catch (err) {
    const exitCode = typeof err?.exitCode === 'number' ? err.exitCode : EXIT_CODES.POLICY_BLOCKED;
    service.store.appendAuditLog({
      platform: 'devto',
      stage: exitCode === EXIT_CODES.POLICY_BLOCKED ? 'POLICY_BLOCKED' : 'FAILED',
      exitCode,
      message: redactSecrets(`Dev.to Canonical 回填被拦截 (${sourceKey})：${err?.message || String(err)}`),
    });
    throw err;
  }

  const prevOv = service.store.getOverrides('devto', sourceKey) || {};
  service.store.saveOverrides('devto', sourceKey, { ...prevOv, canonicalUrl: validatedUrl });

  const devtoRec = service.store.getRecord('devto', sourceKey);
  let patched = null;
  if (devtoRec?.draft_id) {
    const writer = service.devtoWriterFactory
      ? service.devtoWriterFactory()
      : new DevtoDraftWriter({
          apiKey: process.env.DEVTO_API_KEY,
          fetchImpl: service.fetchImpl,
          probeTimeoutMs: settings.timeouts.probeMs,
          writeTimeoutMs: settings.timeouts.juejinWriteMs,
        });
    patched = await writer.patchCanonicalUrl(devtoRec.draft_id, validatedUrl);
    service.store.appendAuditLog({
      platform: 'devto',
      stage: 'CANONICAL_BACKFILL',
      exitCode: EXIT_CODES.OK,
      message: `已将 Hexo Canonical URL 回填到 Dev.to (id=${devtoRec.draft_id})：${validatedUrl}`,
    });
  }
  return {
    ok: true,
    canonicalUrl: validatedUrl,
    probe,
    overrideSaved: true,
    patchedRemote: Boolean(patched),
    patched,
  };
}
