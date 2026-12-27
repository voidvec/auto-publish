import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  EXIT_CODES,
  PLATFORM_LOCK_STATUS,
  SQLITE_STATES,
  SqliteStore,
  Semaphore,
  sha256,
  expandHome,
  loadMarkdownArticle,
  loadPolicyConfig,
  runProseComplianceChecks,
  loadAccountCredentials,
  probeSession,
  buildPlatformDraftUrl,
  resolveWechatsyncToken,
  detectChromeExecutablePath,
  diagnosePublishError,
  PolicyBlockedError,
  ReconcileRequiredError,
  PublishCoreError,
  assertSafeImageFile,
  redactSecrets,
} from '@auto-publish/publisher-core';
import { loadTaxonomy, syncTaxonomy } from '../../juejin/src/taxonomy/index.mjs';
import { validateArticlePolicy } from '../../juejin/src/policy/index.mjs';
import { JuejinTransport, JuejinDraftWriter, MockJuejinDraftWriter } from '../../juejin/src/transport/index.mjs';
import {
  ImageUploadCache,
  LiveJuejinImageXAdapter,
  uploadLocalImages,
  replaceImagePaths,
} from '../../juejin/src/imagex/index.mjs';
import { ZhihuDraftAdapter, findDisallowedZhihuLinks } from '@auto-publish/zhihu';
import { CsdnDraftAdapter, prepareCsdnMarkdown } from '@auto-publish/csdn';
import {
  WechatDraftAdapter,
  detectBaoyuWechatSkillDir,
  runWechatAdapter,
} from '@auto-publish/wechat-adapter';
import {
  DevtoDraftWriter,
  validateDevtoArticle,
  prepareDevtoBody,
  normalizeDevtoTags,
  probeCanonicalUrl,
} from '../../devto/src/index.mjs';
import {
  exportHexoDraft,
  suggestSlugFromArticle,
} from '../../hexo/src/index.mjs';
import {
  PHASE_B_PLATFORMS,
  buildCopyPack,
  validateManualRegisteredUrl,
} from '../../copypack/src/index.mjs';
import {
  loadSourcesConfig,
  scanSourceArticles,
  resolveArticleBySourceKey,
  inferRecommendedPlatforms,
} from './sources.mjs';

const SUPPORTED_PLATFORMS = ['juejin', 'zhihu', 'csdn', 'wechat', 'devto'];
const JUEJIN_PROBE_URL = 'https://api.juejin.cn/user_api/v1/user/get';
const ALLOWED_BROWSER_HOSTS = [
  'juejin.cn',
  'zhihu.com',
  'csdn.net',
  'mp.weixin.qq.com',
  'dev.to',
];

function validateAllowedBrowserUrl(rawUrl) {
  if (!rawUrl || !String(rawUrl).trim()) return null;
  let parsed;
  try {
    parsed = new URL(String(rawUrl).trim());
  } catch {
    throw new PolicyBlockedError(`非法目标链接：${rawUrl}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new PolicyBlockedError(`仅允许打开 https 平台链接，拒绝协议：${parsed.protocol}`);
  }
  const host = parsed.hostname.toLowerCase();
  const allowed = ALLOWED_BROWSER_HOSTS.some((d) => host === d || host.endsWith(`.${d}`));
  if (!allowed) {
    throw new PolicyBlockedError(`仅允许在独立浏览器中打开受信任创作平台域名，拒绝：${host}`);
  }
  return parsed.toString();
}

const DEFAULT_TIMEOUTS = Object.freeze({
  probeMs: 5_000,
  juejinWriteMs: 15_000,
  wechatsyncMs: 45_000,
  batchDeadlineMs: 180_000,
});

const DEFAULT_PLATFORM_DEFAULTS = Object.freeze({
  juejin: { defaultCategory: '后端', defaultTags: [] },
  zhihu: {
    twoHopAllowlist: ['github.com/voidvec/*', 'blog.c0ding.cc', 'voidvec.github.io'],
    defaultAiDisclosure: 'none',
  },
  csdn: {
    stripLeadingComments: true,
    enableTocDefault: false,
    defaultColumn: '',
  },
  wechat: {
    command: 'baoyu-post-to-wechat',
    method: 'api',
    theme: 'default',
    color: '',
    skillDir: '',
    author: '',
  },
  devto: {
    defaultSeries: '',
    defaultTags: [],
    defaultAiDisclosure: '',
  },
  hexo: {
    hexoRepoDir: '',
    blogCanonicalBaseUrl: 'https://blog.c0ding.cc',
    permalinkPattern: 'posts/:abbrlink/',
    disableNunjucksDefault: true,
  },
});

function defaultChromeProfileDir() {
  if (process.platform === 'win32') {
    return 'D:\\work\\chrome-profiles\\publish-pilot';
  }
  return path.join(os.homedir(), '.auto-publish', 'chrome-profiles', 'publish-pilot');
}

function maskPreview(val) {
  const s = String(val || '').trim();
  if (!s) return null;
  if (s.length <= 6) return '***';
  return `${s.slice(0, 2)}***${s.slice(-2)}`;
}

async function countMarkdownFilesQuick(dirPath, maxDepth = 4, depth = 0) {
  if (depth > maxDepth) return 0;
  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch {
    return 0;
  }
  let count = 0;
  for (const e of entries) {
    if (e.isDirectory()) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      count += await countMarkdownFilesQuick(path.join(dirPath, e.name), maxDepth, depth + 1);
    } else if (e.isFile() && e.name.toLowerCase().endsWith('.md')) {
      count += 1;
    }
  }
  return count;
}

async function filterJuejinWhitelistedTags(rawTags, categoryName, taxonomyPath, maxTags = 3) {
  const input = Array.isArray(rawTags) ? rawTags.map((t) => String(t || '').trim()).filter(Boolean) : [];
  if (input.length === 0) return { tags: [], dropped: [], clamped: [] };
  let snapshot = null;
  try {
    const info = await loadTaxonomy(taxonomyPath);
    snapshot = info?.snapshot || null;
  } catch {
    return { tags: input.slice(0, maxTags), dropped: [], clamped: input.slice(maxTags) };
  }
  if (!snapshot || !Array.isArray(snapshot.tags)) {
    return { tags: input.slice(0, maxTags), dropped: [], clamped: input.slice(maxTags) };
  }
  const aliasMap = snapshot.alias_map || {};
  const mapAlias = (val) => aliasMap[val] || aliasMap[val.toLowerCase()] || val;
  const categories = snapshot.categories || [];
  const normCat = mapAlias(String(categoryName || '').trim()).toLowerCase();
  const matchedCat = categories.find(
    (c) => c.category_name.toLowerCase() === normCat || c.category_id === normCat
  );
  const pool = matchedCat
    ? snapshot.tags.filter((t) => t.category_id === matchedCat.category_id)
    : snapshot.tags;
  const byLower = new Map();
  for (const t of pool) {
    const k = String(t.tag_name || '').toLowerCase();
    if (k && !byLower.has(k)) byLower.set(k, t.tag_name);
  }
  const kept = [];
  const dropped = [];
  const seen = new Set();
  for (const raw of input) {
    const mapped = mapAlias(raw);
    const hit = byLower.get(mapped.toLowerCase());
    if (hit) {
      if (!seen.has(hit)) {
        seen.add(hit);
        kept.push(hit);
      }
    } else {
      dropped.push(raw);
    }
  }
  return { tags: kept.slice(0, maxTags), dropped, clamped: kept.slice(maxTags) };
}

const COVER_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);
const COVER_SUBDIRS = ['imgs', 'images', 'assets', 'img', 'covers', 'cover'];

function isWithinDir(targetPath, rootDir) {
  if (!rootDir) return true;
  const rel = path.relative(path.resolve(rootDir), path.resolve(targetPath));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

async function scanCandidateCoverImages(sourcePath, sourceRoot, bodyImages = []) {
  const articleDir = path.dirname(path.resolve(sourcePath));
  const rootResolved = sourceRoot ? path.resolve(sourceRoot) : articleDir;
  const dirsToScan = [articleDir];
  for (const sub of COVER_SUBDIRS) {
    dirsToScan.push(path.join(articleDir, sub));
  }
  const parentDir = path.dirname(articleDir);
  if (parentDir !== articleDir && isWithinDir(parentDir, rootResolved)) {
    for (const sub of COVER_SUBDIRS) {
      const candidateDir = path.join(parentDir, sub);
      if (isWithinDir(candidateDir, rootResolved)) dirsToScan.push(candidateDir);
    }
  }

  const seen = new Set();
  const results = [];
  const pushCandidate = async (absPath, priority) => {
    const resolved = path.resolve(absPath);
    if (!isWithinDir(resolved, rootResolved)) return;
    const ext = path.extname(resolved).toLowerCase();
    if (!COVER_IMAGE_EXTS.has(ext)) return;
    const relPosix = path.relative(articleDir, resolved).split(path.sep).join('/');
    if (!relPosix || seen.has(relPosix)) return;
    try {
      const st = await fs.stat(resolved);
      if (!st.isFile() || st.size <= 0) return;
      seen.add(relPosix);
      results.push({
        relPath: relPosix,
        fileName: path.basename(resolved),
        sizeBytes: st.size,
        priority,
      });
    } catch {
      // ignore unreadable entries
    }
  };

  for (const img of bodyImages || []) {
    if (img?.isLocal && img?.src) {
      await pushCandidate(path.resolve(articleDir, img.src), 0);
    }
  }

  for (let i = 0; i < dirsToScan.length; i += 1) {
    const dir = dirsToScan[i];
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      await pushCandidate(path.join(dir, ent.name), i === 0 ? 1 : 2);
    }
  }

  results.sort((a, b) => a.priority - b.priority || a.relPath.localeCompare(b.relPath));
  return results.slice(0, 50).map(({ relPath, fileName, sizeBytes }) => ({ relPath, fileName, sizeBytes }));
}

export class PublishService {
  constructor(options = {}) {
    this.store = options.store || new SqliteStore(options.dbPath || undefined);
    this.sourcesConfigPath = options.sourcesConfigPath || null;
    this.policiesDir = options.policiesDir || path.resolve(process.cwd(), 'policies');
    this.taxonomyPath =
      options.taxonomyPath || path.resolve(process.cwd(), '.cache', 'juejin-taxonomy.json');
    this.compiledDir =
      options.compiledDir || path.resolve(process.cwd(), '.cache', 'compiled');
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.wechatsyncExecImpl = options.wechatsyncExecImpl || undefined;
    this.wechatExecImpl = options.wechatExecImpl || undefined;
    this.browserSpawnImpl = options.browserSpawnImpl || spawn;
    this.juejinWriterFactory = options.juejinWriterFactory || null;
    this.juejinImageAdapterFactory = options.juejinImageAdapterFactory || null;
    this.imageCachePath = options.imageCachePath || path.resolve(process.cwd(), '.cache', 'juejin-image-cache.json');
    this.devtoWriterFactory = options.devtoWriterFactory || null;
    this.logger =
      typeof options.logger === 'function'
        ? options.logger
        : (line) => {
            if (!process.env.NODE_TEST_CONTEXT) {
              process.stderr.write(`${line}\n`);
            }
          };
    this.platformSemaphores = new Map(SUPPORTED_PLATFORMS.map((p) => [p, new Semaphore(1)]));
    this.activeBatches = new Map();
    this.canonicalProbeCache = new Map();
  }

  close() {
    this.store.close();
  }

  async getSettings() {
    const saved = this.store.getAllSettings();
    let sources = saved.sources;
    let configPath = 'sqlite:studio_settings';
    if (!Array.isArray(sources)) {
      const fromFile = await loadSourcesConfig(this.sourcesConfigPath);
      configPath = fromFile.configPath;
      sources = fromFile.sources.map((s) => ({ ...s, enabled: true }));
    }

    const savedPaths = saved.paths || {};
    const chromeAuto = detectChromeExecutablePath();
    const paths = {
      useIsolatedChrome: Boolean(savedPaths.useIsolatedChrome),
      chromeExecutablePath: String(savedPaths.chromeExecutablePath || '').trim(),
      chromeAutoDetected: chromeAuto,
      chromeProfileDir: String(savedPaths.chromeProfileDir || defaultChromeProfileDir()).trim(),
      taxonomyPath: String(savedPaths.taxonomyPath || this.taxonomyPath).trim(),
      compiledDir: String(savedPaths.compiledDir || this.compiledDir).trim(),
      dbPath: this.store.dbPath,
    };

    const savedDefaults = saved.defaults || {};
    const defaults = {
      juejin: { ...DEFAULT_PLATFORM_DEFAULTS.juejin, ...(savedDefaults.juejin || {}) },
      zhihu: { ...DEFAULT_PLATFORM_DEFAULTS.zhihu, ...(savedDefaults.zhihu || {}) },
      csdn: { ...DEFAULT_PLATFORM_DEFAULTS.csdn, ...(savedDefaults.csdn || {}) },
      wechat: { ...DEFAULT_PLATFORM_DEFAULTS.wechat, ...(savedDefaults.wechat || {}) },
      devto: { ...DEFAULT_PLATFORM_DEFAULTS.devto, ...(savedDefaults.devto || {}) },
      hexo: { ...DEFAULT_PLATFORM_DEFAULTS.hexo, ...(savedDefaults.hexo || {}) },
    };

    const timeouts = { ...DEFAULT_TIMEOUTS, ...(saved.timeouts || {}) };

    const juejinCreds = await loadAccountCredentials({
      envPrefix: 'JUEJIN',
      account: 'default',
      allowMissing: true,
    });
    const wechatTokenInfo = resolveWechatsyncToken();
    const wechatToken = wechatTokenInfo.token;
    const devtoApiKey = String(process.env.DEVTO_API_KEY || '').trim();

    return {
      configPath,
      sources,
      paths,
      defaults,
      timeouts,
      credentialsStatus: {
        juejin: {
          configured: Boolean(juejinCreds.cookie || juejinCreds.token),
          preview: juejinCreds.summary().cookiePreview || juejinCreds.summary().tokenPreview,
          source: juejinCreds.cookie || juejinCreds.token ? 'env' : 'none',
        },
        wechatsync: {
          configured: Boolean(wechatToken),
          preview: maskPreview(wechatToken),
          source: wechatTokenInfo.source,
        },
        devto: {
          configured: Boolean(devtoApiKey),
          preview: maskPreview(devtoApiKey),
          source: devtoApiKey ? 'env' : 'none',
        },
      },
    };
  }

  async updateSettings(patch = {}) {
    if (Array.isArray(patch.sources)) {
      const usedIds = new Set();
      const cleaned = patch.sources
        .filter((s) => s && String(s.root || '').trim())
        .map((s, idx) => {
          const baseId = String(s.id || `source-${idx + 1}`).trim() || `source-${idx + 1}`;
          let uniqueId = baseId;
          let suffix = 2;
          while (usedIds.has(uniqueId)) {
            uniqueId = `${baseId}-${suffix}`;
            suffix += 1;
          }
          usedIds.add(uniqueId);
          return {
            id: uniqueId,
            name: String(s.name || uniqueId || `目录 ${idx + 1}`).trim(),
            root: expandHome(String(s.root).trim()),
            enabled: s.enabled !== false,
          };
        });
      this.store.setSetting('sources', cleaned);
    }
    if (patch.paths && typeof patch.paths === 'object') {
      const prev = this.store.getSetting('paths', {}) || {};
      this.store.setSetting('paths', {
        ...prev,
        useIsolatedChrome:
          patch.paths.useIsolatedChrome !== undefined
            ? Boolean(patch.paths.useIsolatedChrome)
            : Boolean(prev.useIsolatedChrome),
        chromeExecutablePath: String(patch.paths.chromeExecutablePath ?? prev.chromeExecutablePath ?? '').trim(),
        chromeProfileDir: String(patch.paths.chromeProfileDir ?? prev.chromeProfileDir ?? defaultChromeProfileDir()).trim(),
        taxonomyPath: String(patch.paths.taxonomyPath ?? prev.taxonomyPath ?? this.taxonomyPath).trim(),
        compiledDir: String(patch.paths.compiledDir ?? prev.compiledDir ?? this.compiledDir).trim(),
      });
    }
    if (patch.defaults && typeof patch.defaults === 'object') {
      const prev = this.store.getSetting('defaults', {}) || {};
      const next = {
        juejin: { ...DEFAULT_PLATFORM_DEFAULTS.juejin, ...(prev.juejin || {}), ...(patch.defaults.juejin || {}) },
        zhihu: { ...DEFAULT_PLATFORM_DEFAULTS.zhihu, ...(prev.zhihu || {}), ...(patch.defaults.zhihu || {}) },
        csdn: { ...DEFAULT_PLATFORM_DEFAULTS.csdn, ...(prev.csdn || {}), ...(patch.defaults.csdn || {}) },
        wechat: { ...DEFAULT_PLATFORM_DEFAULTS.wechat, ...(prev.wechat || {}), ...(patch.defaults.wechat || {}) },
        devto: { ...DEFAULT_PLATFORM_DEFAULTS.devto, ...(prev.devto || {}), ...(patch.defaults.devto || {}) },
        hexo: { ...DEFAULT_PLATFORM_DEFAULTS.hexo, ...(prev.hexo || {}), ...(patch.defaults.hexo || {}) },
      };
      this.store.setSetting('defaults', next);
    }
    if (patch.timeouts && typeof patch.timeouts === 'object') {
      const prev = this.store.getSetting('timeouts', {}) || {};
      const clampMs = (v, fallback, min = 1000, max = 600_000) => {
        const n = Number(v);
        if (!Number.isFinite(n)) return fallback;
        return Math.max(min, Math.min(max, Math.round(n)));
      };
      this.store.setSetting('timeouts', {
        probeMs: clampMs(patch.timeouts.probeMs ?? prev.probeMs, DEFAULT_TIMEOUTS.probeMs),
        juejinWriteMs: clampMs(patch.timeouts.juejinWriteMs ?? prev.juejinWriteMs, DEFAULT_TIMEOUTS.juejinWriteMs),
        wechatsyncMs: clampMs(patch.timeouts.wechatsyncMs ?? prev.wechatsyncMs, DEFAULT_TIMEOUTS.wechatsyncMs),
        batchDeadlineMs: clampMs(patch.timeouts.batchDeadlineMs ?? prev.batchDeadlineMs, DEFAULT_TIMEOUTS.batchDeadlineMs),
      });
    }
    this.store.appendAuditLog({
      stage: 'SETTINGS_UPDATE',
      exitCode: EXIT_CODES.OK,
      message: '已更新 Studio 设置（即时生效）',
    });
    return this.getSettings();
  }

  async checkSourceDirectory(dirPath) {
    const resolved = expandHome(String(dirPath || '').trim());
    if (!resolved || !existsSync(resolved)) {
      return { exists: false, resolvedPath: resolved, markdownCount: 0 };
    }
    const stat = await fs.stat(resolved);
    if (!stat.isDirectory()) {
      return { exists: false, resolvedPath: resolved, markdownCount: 0, error: '路径不是文件夹' };
    }
    const markdownCount = await countMarkdownFilesQuick(resolved);
    return { exists: true, resolvedPath: resolved, markdownCount };
  }

  async syncJuejinTaxonomyNow() {
    const settings = await this.getSettings();
    const creds = await loadAccountCredentials({
      envPrefix: 'JUEJIN',
      account: 'default',
      allowMissing: true,
    });
    return syncTaxonomy({
      taxonomyPath: settings.paths.taxonomyPath,
      cookie: creds.cookie || '',
    });
  }

  async launchIsolatedBrowser(targetUrl = null) {
    const safeUrl = validateAllowedBrowserUrl(targetUrl);
    const settings = await this.getSettings();
    const detected = detectChromeExecutablePath();
    const chromePath =
      settings.paths.chromeExecutablePath ||
      (detected.exists ? detected.detectedPath : '');
    if (!chromePath || !existsSync(chromePath)) {
      throw new PublishCoreError(
        '未找到可用的 Chrome 可执行文件，请先到「设置」页点击自动检测或手动填写 chrome.exe 路径。',
        { code: 'CHROME_NOT_FOUND', exitCode: EXIT_CODES.ERROR }
      );
    }
    const profileDir = settings.paths.chromeProfileDir || defaultChromeProfileDir();
    await fs.mkdir(profileDir, { recursive: true });
    const args = [`--user-data-dir=${profileDir}`, '--no-first-run'];
    if (safeUrl) args.push(safeUrl);

    const child = this.browserSpawnImpl(chromePath, args, {
      detached: true,
      stdio: 'ignore',
      shell: false,
    });
    if (child && typeof child.unref === 'function') {
      child.unref();
    }
    this.store.appendAuditLog({
      stage: 'BROWSER_OPEN',
      exitCode: EXIT_CODES.OK,
      message: `已在独立 Chrome Profile 启动${safeUrl ? `：${safeUrl}` : ''}`,
    });
    return {
      chromePath,
      profileDir,
      url: safeUrl,
    };
  }

  async getSources() {
    const settings = await this.getSettings();
    return {
      configPath: settings.configPath,
      sources: settings.sources.filter((s) => s.enabled !== false),
    };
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
    const settings = await this.getSettings();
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
    const recommendedPlatforms = inferRecommendedPlatforms(
      path.basename(resolved.sourcePath),
      article.commentMeta?.platform || ''
    );
    let displayTags = article.tags;
    if (
      article.metadataSource !== 'frontmatter' &&
      recommendedPlatforms.includes('juejin') &&
      Array.isArray(article.tags) &&
      article.tags.length > 0
    ) {
      const cat = article.category || settings.defaults.juejin.defaultCategory || '';
      const filtered = await filterJuejinWhitelistedTags(
        article.tags,
        cat,
        settings.paths.taxonomyPath,
        3
      );
      if (filtered.tags.length > 0) {
        displayTags = filtered.tags;
      }
    }
    const overridesByPlatform = {};
    const recordsByPlatform = {};
    const rawTagsNorm = (article.tags || []).map((t) => String(t).trim().toLowerCase()).filter(Boolean).join(',');
    for (const p of SUPPORTED_PLATFORMS) {
      const ov = { ...(this.store.getOverrides(p, sourceKey) || {}) };
      if (p === 'juejin' && ov.tags && article.metadataSource !== 'frontmatter') {
        const ovArr = Array.isArray(ov.tags)
          ? ov.tags
          : String(ov.tags).split(/[、,，\n]+/).map((s) => s.trim()).filter(Boolean);
        const ovNorm = ovArr.map((t) => t.toLowerCase()).join(',');
        if (ovNorm === rawTagsNorm || ovArr.some((t) => t.toLowerCase() === 'drogon')) {
          delete ov.tags;
          this.store.saveOverrides(p, sourceKey, ov);
        }
      }
      overridesByPlatform[p] = ov;
      recordsByPlatform[p] = this.store.getRecord(p, sourceKey);
    }
    for (const p of PHASE_B_PLATFORMS) {
      overridesByPlatform[p] = this.store.getOverrides(p, sourceKey) || {};
      recordsByPlatform[p] = this.store.getRecord(p, sourceKey);
    }
    const candidateCovers = await scanCandidateCoverImages(
      resolved.sourcePath,
      resolved.source.root,
      article.images || []
    );
    return {
      sourceId: resolved.source.id,
      sourceName: resolved.source.name,
      sourceKey,
      sourcePath: resolved.sourcePath,
      fileName: path.basename(resolved.sourcePath),
      recommendedPlatforms,
      candidateCovers,
      suggestedSlug: article.slug || suggestSlugFromArticle(article.title, path.basename(resolved.sourcePath)),
      parsed: {
        title: article.title,
        category: article.category,
        categories: article.categories || [],
        tags: displayTags,
        briefContent: article.briefContent,
        coverImage: article.coverImage,
        canonicalUrl: article.canonicalUrl || '',
        series: article.series || '',
        slug: article.slug || '',
        abbrlink: article.abbrlink || '',
        subreddit: article.subreddit || '',
        submitUrl: article.submitUrl || '',
        hnType: article.hnType || '',
        redditMode: article.redditMode || '',
        aiDisclosureLevel: article.aiDisclosureLevel || '',
        metadataSource: article.metadataSource,
        rawFingerprint: article.rawFingerprint,
        bodyLength: article.body.length,
        bodyPreview: article.body.slice(0, 1200),
      },
      overridesByPlatform,
      recordsByPlatform,
    };
  }

  async resolveCoverPreviewFile(sourceKey, relPath) {
    const rawRel = String(relPath || '').trim();
    if (!rawRel || /^https?:\/\//i.test(rawRel)) {
      throw new PublishCoreError('无效的本地封面图路径', { exitCode: EXIT_CODES.ERROR });
    }
    const { sources } = await this.getSources();
    const resolved = await resolveArticleBySourceKey(sources, sourceKey);
    if (!resolved) {
      throw new PublishCoreError(`未找到稿件：${sourceKey}`, { exitCode: EXIT_CODES.ERROR });
    }
    const allowedRoots = sources.map((s) => s.root).filter(Boolean);
    const absPath = path.resolve(path.dirname(resolved.sourcePath), rawRel);
    const info = await assertSafeImageFile(absPath, allowedRoots);
    const mimeMap = {
      png: 'image/png',
      jpeg: 'image/jpeg',
      jpg: 'image/jpeg',
      gif: 'image/gif',
      webp: 'image/webp',
    };
    return {
      absPath: info.realPath || absPath,
      contentType: mimeMap[info.format] || 'application/octet-stream',
    };
  }

  saveArticleOverrides(platform, sourceKey, overrides = {}) {
    if (!SUPPORTED_PLATFORMS.includes(platform)) {
      throw new PublishCoreError(`不支持的平台：${platform}`, { exitCode: EXIT_CODES.ERROR });
    }
    return this.store.saveOverrides(platform, sourceKey, overrides);
  }

  async probePlatformHealth(platform, { liveNetwork = false } = {}) {
    const settings = await this.getSettings();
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
            timeoutMs: settings.timeouts.probeMs,
            fetchImpl: this.fetchImpl,
          });
        } catch (err) {
          return {
            platform,
            healthy: false,
            lock,
            detail: redactSecrets(err.message),
            diagnosis: diagnosePublishError(err, {
              platform,
              useIsolatedChrome: settings.paths.useIsolatedChrome,
              chromeExecutablePath: settings.paths.chromeExecutablePath,
              chromeProfileDir: settings.paths.chromeProfileDir,
            }),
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
      const wsToken = resolveWechatsyncToken();
      if (!wsToken.token) {
        return {
          platform,
          healthy: false,
          lock,
          detail: settings.paths.useIsolatedChrome
            ? '未检测到 Wechatsync Token（请运行 npx @wechatsync/cli pair 配对或写入 .env）'
            : '未检测到 Wechatsync Token（请运行 npx @wechatsync/cli pair 与当前 Chrome 配对，或写入 .env）',
          checkedAt,
        };
      }
      const sourceLabel =
        wsToken.source === 'wechatsync_pair_file' ? '自动读取自本地配对文件' : '来自 .env';
      return {
        platform,
        healthy: lock.status !== PLATFORM_LOCK_STATUS.LOCKED,
        lock,
        detail:
          lock.status === PLATFORM_LOCK_STATUS.LOCKED
            ? lock.reason_message
            : settings.paths.useIsolatedChrome
              ? `Wechatsync Token 已就绪（${sourceLabel}，需保持独立 Chrome 运行）`
              : `Wechatsync Token 已就绪（${sourceLabel}，需保持 Chrome 文章同步助手桥接开启）`,
        checkedAt,
      };
    }

    if (platform === 'devto') {
      const apiKey = String(process.env.DEVTO_API_KEY || '').trim();
      if (!apiKey && !this.devtoWriterFactory) {
        return {
          platform,
          healthy: false,
          lock,
          detail: '未检测到 DEVTO_API_KEY（请配置到 .env）',
          checkedAt,
        };
      }
      if (liveNetwork) {
        try {
          const writer = this.devtoWriterFactory
            ? this.devtoWriterFactory()
            : new DevtoDraftWriter({
                apiKey,
                fetchImpl: this.fetchImpl,
                probeTimeoutMs: settings.timeouts.probeMs,
              });
          await writer.probeUser();
        } catch (err) {
          return {
            platform,
            healthy: false,
            lock,
            detail: redactSecrets(err.message),
            diagnosis: diagnosePublishError(err, {
              platform,
              useIsolatedChrome: settings.paths.useIsolatedChrome,
              chromeExecutablePath: settings.paths.chromeExecutablePath,
              chromeProfileDir: settings.paths.chromeProfileDir,
            }),
            checkedAt,
          };
        }
      }
      return {
        platform,
        healthy: lock.status !== PLATFORM_LOCK_STATUS.LOCKED,
        lock,
        detail: lock.status === PLATFORM_LOCK_STATUS.LOCKED ? lock.reason_message : 'DEVTO_API_KEY 已就绪（官方 API 草稿箱）',
        checkedAt,
      };
    }

    const wxCfg = settings.defaults.wechat || {};
    const detectedWx = detectBaoyuWechatSkillDir(wxCfg.skillDir || '');
    const wxMethod = wxCfg.method || 'api';
    if (!detectedWx.found && !this.wechatExecImpl) {
      return {
        platform,
        healthy: false,
        lock,
        detail: `未检测到本地 baoyu-post-to-wechat 技能目录（可在设置中手动指定）`,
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
          : `baoyu-post-to-wechat 已就绪（模式：${wxMethod}，主题：${wxCfg.theme || 'default'}）`,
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
    const probe = await this.probePlatformHealth(platform, {
      liveNetwork: platform === 'juejin' || platform === 'devto',
    });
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
    const settings = await this.getSettings();
    const savedOverrides = this.store.getOverrides(platform, sourceKey);
    const mergedOverrides = { ...savedOverrides, ...(runtimeOverrides || {}) };
    const policyCfg = await loadPolicyConfig(this.policiesDir, platform);

    const hasExplicitTagOverride = Boolean(
      mergedOverrides.tags &&
        (Array.isArray(mergedOverrides.tags)
          ? mergedOverrides.tags.length > 0
          : String(mergedOverrides.tags).trim().length > 0)
    );
    const clampLimits =
      platform === 'juejin'
        ? hasExplicitTagOverride
          ? policyCfg.limits
          : { ...(policyCfg.limits || {}), maxTagsCount: undefined }
        : null;
    const article = await loadMarkdownArticle(sourcePath, {
      overrides: mergedOverrides,
      stripLeadingComments:
        platform === 'csdn' ? settings.defaults.csdn.stripLeadingComments !== false : true,
      stripLeadingH1WhenUnstructured: platform === 'juejin',
      clampNonFrontmatterLimits: clampLimits,
    });

    const finalCategory =
      article.category || (platform === 'juejin' ? settings.defaults.juejin.defaultCategory : '');
    const metadataWarnings = [...(article.metadataWarnings || [])];

    let finalTags =
      article.tags.length > 0
        ? article.tags
        : platform === 'juejin' && Array.isArray(settings.defaults.juejin.defaultTags)
          ? settings.defaults.juejin.defaultTags
          : [];

    if (
      platform === 'juejin' &&
      !hasExplicitTagOverride &&
      article.metadataSource !== 'frontmatter'
    ) {
      const maxTags = policyCfg.limits?.maxTagsCount || 3;
      const rawCandidateTags =
        Array.isArray(article.commentMeta?.tags) && article.commentMeta.tags.length > 0
          ? article.commentMeta.tags
          : finalTags;
      const filtered = await filterJuejinWhitelistedTags(
        rawCandidateTags,
        finalCategory,
        settings.paths.taxonomyPath,
        maxTags
      );
      if (filtered.dropped.length > 0) {
        metadataWarnings.push({
          level: 'WARN',
          code: 'AUTO_FILTERED_NON_WHITELIST_TAGS',
          field: 'tags',
          message: `已自动过滤非掘金白名单标签：${filtered.dropped.join('、')}`,
        });
      }
      if (filtered.clamped.length > 0) {
        metadataWarnings.push({
          level: 'WARN',
          code: 'AUTO_CLAMPED_TAGS',
          field: 'tags',
          message: `从注释头提取的掘金白名单标签超出上限 ${maxTags}，已临时截取前 ${maxTags} 个（忽略：${filtered.clamped.join('、')}，未修改原稿）`,
        });
      }
      if (filtered.tags.length > 0) {
        finalTags = filtered.tags;
      } else if (Array.isArray(settings.defaults.juejin.defaultTags) && settings.defaults.juejin.defaultTags.length > 0) {
        finalTags = settings.defaults.juejin.defaultTags.slice(0, maxTags);
      }
    }

    let rawTags = finalTags;
    if (platform === 'devto') {
      rawTags =
        finalTags.length > 0
          ? finalTags
          : Array.isArray(settings.defaults.devto.defaultTags)
            ? settings.defaults.devto.defaultTags
            : [];
      const tagRes = normalizeDevtoTags(rawTags, policyCfg, {
        isFromFrontmatter: article.metadataSource === 'frontmatter',
      });
      finalTags = tagRes.tags;
    }

    const enableToc =
      mergedOverrides.enableToc !== undefined
        ? Boolean(mergedOverrides.enableToc)
        : Boolean(settings.defaults.csdn.enableTocDefault);

    const body =
      platform === 'csdn'
        ? prepareCsdnMarkdown(article.body, {
            stripLeadingComments: settings.defaults.csdn.stripLeadingComments !== false,
            enableToc,
          })
        : platform === 'devto'
          ? prepareDevtoBody(article.body)
          : article.body;

    const canonicalUrl = String(mergedOverrides.canonicalUrl ?? article.canonicalUrl ?? '').trim();
    const series = String(
      mergedOverrides.series ?? article.series ?? (platform === 'devto' ? settings.defaults.devto.defaultSeries : '') ?? ''
    ).trim();
    const aiDisclosureLevel = String(
      mergedOverrides.aiDisclosureLevel ??
        article.aiDisclosureLevel ??
        (platform === 'devto' ? settings.defaults.devto.defaultAiDisclosure : '') ??
        ''
    ).trim();

    const compiled = {
      platform,
      sourceKey,
      sourcePath,
      title: article.title,
      category: finalCategory,
      tags: finalTags,
      rawTags,
      briefContent: article.briefContent,
      coverImage: article.coverImage,
      canonicalUrl,
      series,
      aiDisclosureLevel,
      body,
      images: article.images,
      rawFingerprint: article.rawFingerprint,
      metadataSource: article.metadataSource,
      metadataWarnings,
      enableToc,
      aiDisclosure: mergedOverrides.aiDisclosure || settings.defaults.zhihu.defaultAiDisclosure || 'none',
    };

    const hashPayload = {
      platform,
      sourceKey,
      title: compiled.title,
      category: compiled.category,
      tags: compiled.tags,
      briefContent: compiled.briefContent,
      body: compiled.body,
    };
    if (compiled.canonicalUrl) hashPayload.canonicalUrl = compiled.canonicalUrl;
    if (compiled.series) hashPayload.series = compiled.series;
    if (compiled.aiDisclosureLevel) hashPayload.aiDisclosureLevel = compiled.aiDisclosureLevel;
    const previewHash = sha256(JSON.stringify(hashPayload));

    return { compiled, policyCfg, previewHash, settings };
  }

  async previewDraft({ sourceKey, platforms = [], overridesByPlatform = {} }) {
    const settings = await this.getSettings();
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
        const allowedRoots = sources.map((s) => s.root).filter(Boolean);
        const localImgs = [...(compiled.images || []).filter((img) => img.isLocal)];
        if (compiled.coverImage && !/^https?:\/\//i.test(compiled.coverImage)) {
          localImgs.push({ src: compiled.coverImage, isLocal: true, line: 1 });
        }
        const verifiedLocalMap = {};
        for (const img of localImgs) {
          const absImg = path.resolve(path.dirname(resolved.sourcePath), img.src);
          try {
            await assertSafeImageFile(absImg, allowedRoots);
            verifiedLocalMap[img.src] = 'pending-imagex-upload';
          } catch (secErr) {
            issues.push({
              level: 'ERROR',
              code: 'IMAGEX_LOCAL_IMAGE_INVALID',
              field: 'images',
              line: img.line,
              message: `本地图片校验未通过 (${img.src})：${secErr?.message || String(secErr)}`,
            });
          }
        }
        if (Object.keys(verifiedLocalMap).length > 0) {
          issues.push({
            level: 'WARN',
            code: 'JUEJIN_LOCAL_IMAGES_WILL_UPLOAD',
            field: 'images',
            message: `检测到 ${Object.keys(verifiedLocalMap).length} 张合法本地图片，推送草稿时将自动经掘金 ImageX 上传并替换外链（不改原稿）`,
          });
        }
        const taxonomyInfo = await loadTaxonomy(settings.paths.taxonomyPath);
        const policy = validateArticlePolicy(compiled, {
          taxonomySnapshot: taxonomyInfo.snapshot,
          taxonomyGraceExpired: taxonomyInfo.graceExpired,
          taxonomyStale: taxonomyInfo.stale,
          limits: policyCfg.limits,
          resolvedImageUrls: verifiedLocalMap,
          allowSimulatedImages: false,
        });
        issues.push(...policy.issues);
        taxonomy = policy.taxonomy;
      } else if (platform === 'zhihu') {
        const allowlist =
          Array.isArray(settings.defaults.zhihu.twoHopAllowlist) &&
          settings.defaults.zhihu.twoHopAllowlist.length > 0
            ? settings.defaults.zhihu.twoHopAllowlist
            : policyCfg.two_hop_link_allowlist;
        const badLinks = findDisallowedZhihuLinks(compiled.body, allowlist);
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
        const maxTitle = policyCfg.limits?.maxTitleLength || 100;
        const maxWeighted = policyCfg.limits?.maxTitleWeightedLength || 100;
        const titleStr = String(compiled.title || '');
        const weightedLen = [...titleStr].reduce((acc, ch) => acc + (ch.charCodeAt(0) > 127 ? 2 : 1), 0);
        if (!titleStr.trim()) {
          issues.push({
            level: 'ERROR',
            code: 'CSDN_TITLE_MISSING',
            field: 'title',
            message: 'CSDN 文章标题不能为空',
          });
        } else if (titleStr.length > maxTitle || weightedLen > maxWeighted) {
          issues.push({
            level: 'ERROR',
            code: 'CSDN_TITLE_TOO_LONG',
            field: 'title',
            message: `CSDN 标题过长（当前 ${titleStr.length} 字符 / 加权长度 ${weightedLen}，CSDN 上限为 ${maxWeighted} 加权字符，即约 50 个汉字或 100 个英文字符），请在上方「元信息微调 → 标题」精简后再推`,
          });
        }
        issues.push(...runProseComplianceChecks(compiled.body, policyCfg));
      } else if (platform === 'wechat') {
        const maxTitle = policyCfg.limits?.maxTitleLength || 64;
        if (compiled.title && compiled.title.length > maxTitle) {
          issues.push({
            level: 'ERROR',
            code: 'WECHAT_TITLE_TOO_LONG',
            field: 'title',
            message: `公众号标题超过 ${maxTitle} 字上限（当前 ${compiled.title.length} 字）`,
          });
        }
        for (const img of compiled.images || []) {
          if (/\.svg(?:[?#].*)?$/i.test(String(img.src || ''))) {
            issues.push({
              level: 'ERROR',
              code: 'WECHAT_SVG_UNSUPPORTED',
              field: 'images',
              line: img.line,
              message: `微信公众号正文不支持 SVG 图片（${img.src}），请先转为 PNG/JPG`,
            });
          }
        }
        if (compiled.coverImage && !/^https?:\/\//i.test(compiled.coverImage)) {
          const allowedRoots = sources.map((s) => s.root).filter(Boolean);
          const absCover = path.resolve(path.dirname(resolved.sourcePath), compiled.coverImage);
          try {
            await assertSafeImageFile(absCover, allowedRoots);
          } catch (secErr) {
            issues.push({
              level: 'ERROR',
              code: 'WECHAT_COVER_INVALID',
              field: 'coverImage',
              message: `公众号本地封面图校验未通过 (${compiled.coverImage})：${secErr?.message || String(secErr)}`,
            });
          }
        }
        const wxMethod = settings.defaults.wechat?.method || 'api';
        if (wxMethod !== 'browser' && !compiled.coverImage && (compiled.images || []).length === 0) {
          issues.push({
            level: 'WARN',
            code: 'WECHAT_COVER_RECOMMENDED',
            field: 'coverImage',
            message: '公众号 API 模式需要封面图：未在文章内检测到封面或配图（将在文章同目录尝试回退 imgs/cover.png）',
          });
        }
        issues.push(...runProseComplianceChecks(compiled.body, policyCfg));
      } else if (platform === 'devto') {
        const cachedFetch = async (url, init) => {
          const key = String(url);
          const hit = this.canonicalProbeCache.get(key);
          if (hit && Date.now() - hit.ts < 60_000) {
            return {
              status: hit.status,
              headers: { get: () => null },
              async text() { return hit.body; },
            };
          }
          const res = await this.fetchImpl(url, init);
          const body = await res.text();
          this.canonicalProbeCache.set(key, { ts: Date.now(), status: res.status, body });
          return {
            status: res.status,
            headers: res.headers,
            async text() { return body; },
          };
        };
        const devtoPolicy = await validateDevtoArticle(
          {
            ...compiled,
            tags: compiled.rawTags ?? compiled.tags,
            hasFrontmatter: compiled.metadataSource === 'frontmatter',
          },
          policyCfg,
          {
            probeCanonical: true,
            fetchImpl: cachedFetch,
            probeTimeoutMs: settings.timeouts.probeMs,
          }
        );
        issues.push(...devtoPolicy.issues);
      }

      const errors = issues.filter((i) => i.level === 'ERROR');
      const warnings = issues.filter((i) => i.level === 'WARN');

      const diagCtx = {
        platform,
        draftUrl: evalRes.record?.draft_url,
        useIsolatedChrome: settings.paths.useIsolatedChrome,
        chromeExecutablePath: settings.paths.chromeExecutablePath,
        chromeProfileDir: settings.paths.chromeProfileDir,
      };

      let diagnosis = null;
      if (lock.status === PLATFORM_LOCK_STATUS.LOCKED) {
        diagnosis = diagnosePublishError(
          new ReconcileRequiredError(lock.reason_message || '平台已锁定', { code: lock.reason_code }),
          diagCtx
        );
      } else if (evalRes.action === 'blocked_reconcile') {
        diagnosis = diagnosePublishError(
          new ReconcileRequiredError(evalRes.reason, { code: 'LEDGER_PENDING_RECONCILE' }),
          diagCtx
        );
      } else if (errors.length > 0) {
        diagnosis = diagnosePublishError(
          new PolicyBlockedError(`预检未通过，共 ${errors.length} 个错误`, issues),
          diagCtx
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
          canonicalUrl: compiled.canonicalUrl || '',
          series: compiled.series || '',
          aiDisclosureLevel: compiled.aiDisclosureLevel || '',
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
    const settings = await this.getSettings();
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
    const batchTimer = setTimeout(
      () => batchController.abort(),
      settings.timeouts.batchDeadlineMs
    );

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
          settings,
        })
      )
    ).finally(() => {
      clearTimeout(batchTimer);
      this.activeBatches.delete(batchId);
    });

    this.activeBatches.set(batchId, runner);
    return { batchId, jobs, waitForCompletion: () => runner };
  }

  async executePlatformJob({ job, previewItem, sourcePath, overrides, dryRun, force, signal, settings }) {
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

      if (!dryRun) {
        const wxMethod = settings.defaults.wechat?.method || 'api';
        const exclusivePlatformGroup =
          job.platform === 'zhihu' || job.platform === 'csdn'
            ? ['zhihu', 'csdn']
            : job.platform === 'wechat' && wxMethod === 'browser'
              ? ['wechat']
              : null;
        const leaseMs = job.platform === 'wechat' ? Math.max(settings.timeouts.wechatsyncMs + 30_000, 75_000) : 30_000;
        const claim = this.store.claimPushJob({
          jobId: job.job_id,
          batchId: job.batch_id,
          platform: job.platform,
          sourceKey: job.source_key,
          previewHash: job.preview_hash,
          leaseMs,
          exclusivePlatformGroup,
        });
        if (!claim.claimed) {
          if (claim.reason === 'PENDING_RECONCILE') {
            throw new ReconcileRequiredError(
              '该文章存在未核验的异常记录（或刚回收过期僵尸任务），禁止自动重推，请先在 WebUI 对账。',
              { code: 'LEDGER_PENDING_RECONCILE' }
            );
          }
          if (claim.reason === 'PLATFORM_BUSY') {
            throw new PublishCoreError(
              '另一进程（Studio/MCP）正在占用 Wechatsync 9527 桥接推送知乎/CSDN，请稍后重试。',
              { code: 'JOB_ALREADY_RUNNING', exitCode: EXIT_CODES.ERROR }
            );
          }
          throw new PublishCoreError('同一篇文章在同一平台已有推送任务正在执行，已拒绝重复提交。', {
            code: 'JOB_ALREADY_RUNNING',
            exitCode: EXIT_CODES.ERROR,
          });
        }
      } else {
        this.store.updateJob(job.job_id, { stage: 'PUSHING' });
      }
      this.logger(
        `[${new Date().toISOString()}][studio][${job.platform}][PUSHING] source=${job.source_key} dryRun=${dryRun}`
      );
      let draftId = previewItem.existingRecord?.draft_id || null;
      let draftUrl = buildPlatformDraftUrl(job.platform, draftId);
      let extraAuditDetail = '';

      if (job.platform === 'juejin') {
        const creds = await loadAccountCredentials({
          envPrefix: 'JUEJIN',
          account: 'default',
          allowMissing: dryRun,
        });
        let finalBody = compiled.body;
        let finalCoverImage = compiled.coverImage;
        const localImgs = [...(compiled.images || []).filter((img) => img.isLocal)];
        const isLocalCover = Boolean(finalCoverImage && !/^https?:\/\//i.test(finalCoverImage));
        if (isLocalCover) {
          localImgs.push({ src: finalCoverImage, isLocal: true });
        }
        if (localImgs.length > 0) {
          const { sources } = await this.getSources();
          const allowedRoots = sources.map((s) => s.root).filter(Boolean);
          const imageAdapter = dryRun
            ? undefined
            : this.juejinImageAdapterFactory
              ? this.juejinImageAdapterFactory(creds)
              : new LiveJuejinImageXAdapter({
                  creds,
                  fetchImpl: this.fetchImpl,
                  timeoutMs: settings.timeouts.juejinWriteMs,
                });
          const uploadRes = await uploadLocalImages(localImgs, {
            baseDir: path.dirname(sourcePath),
            allowedRoots,
            cache: new ImageUploadCache(this.imageCachePath),
            dryRun,
            adapter: imageAdapter,
            concurrency: 2,
            signal,
            onBeforeRequest: () => (!dryRun ? this.store.renewJobLease(job.job_id, 30_000) : null),
          });
          if (!uploadRes.allSucceeded) {
            const failed = uploadRes.results.filter((r) => r.status === 'failed');
            throw new PolicyBlockedError(
              `掘金 ImageX 图片上传失败（${failed.length} 张），已中止建稿避免出现死链`,
              failed.map((f) => ({ level: 'ERROR', code: 'IMAGEX_UPLOAD_FAILED', field: 'images', message: `${f.src}: ${f.error}` }))
            );
          }
          finalBody = replaceImagePaths(finalBody, uploadRes.urlMap);
          if (isLocalCover && uploadRes.urlMap[finalCoverImage]) {
            finalCoverImage = uploadRes.urlMap[finalCoverImage];
          }
        }
        const writer = dryRun
          ? new MockJuejinDraftWriter()
          : this.juejinWriterFactory
            ? this.juejinWriterFactory(creds)
            : new JuejinDraftWriter({
                creds,
                fetchImpl: this.fetchImpl,
                timeoutMs: settings.timeouts.juejinWriteMs,
              });
        const transport = new JuejinTransport({ dryRun });
        const tx = await transport.createOrPublish({
          title: compiled.title,
          content: finalBody,
          categoryId: previewItem.taxonomy.category.category_id,
          tagIds: previewItem.taxonomy.tags.map((t) => t.tag_id),
          briefContent: compiled.briefContent,
          coverImage: finalCoverImage,
          existingDraftId: draftId,
          mode: 'draft',
          confirmPublish: false,
          writer,
          signal,
        });
        draftId = tx.draftId;
        draftUrl = buildPlatformDraftUrl('juejin', draftId);
      } else if (job.platform === 'zhihu') {
        const adapter = new ZhihuDraftAdapter({
          allowlist: settings.defaults.zhihu.twoHopAllowlist,
        });
        const res = await adapter.pushDraft({
          dryRun,
          markdownPath: sourcePath,
          compiledDir: settings.paths.compiledDir,
          title: compiled.title,
          content: compiled.body,
          token: resolveWechatsyncToken().token,
          timeoutMs: settings.timeouts.wechatsyncMs,
          signal,
          execImpl: this.wechatsyncExecImpl,
        });
        draftId = res.draftId || null;
        draftUrl = res.draftUrl || buildPlatformDraftUrl('zhihu', draftId);
        if (res.stdoutPreview) extraAuditDetail = ` | bridge输出: ${res.stdoutPreview}`; 
      } else if (job.platform === 'csdn') {
        const adapter = new CsdnDraftAdapter();
        const res = await adapter.pushDraft({
          dryRun,
          enableToc: compiled.enableToc,
          markdownPath: sourcePath,
          compiledDir: settings.paths.compiledDir,
          title: compiled.title,
          content: compiled.body,
          token: resolveWechatsyncToken().token,
          timeoutMs: settings.timeouts.wechatsyncMs,
          signal,
          execImpl: this.wechatsyncExecImpl,
        });
        draftId = res.draftId || null;
        draftUrl = res.draftUrl || buildPlatformDraftUrl('csdn', draftId);
        if (res.stdoutPreview) extraAuditDetail = ` | bridge输出: ${res.stdoutPreview}`;
      } else if (job.platform === 'wechat') {
        const wxCfg = settings.defaults.wechat || {};
        const adapter = new WechatDraftAdapter({
          method: wxCfg.method || 'api',
          theme: wxCfg.theme || 'default',
          color: wxCfg.color || '',
          skillDir: wxCfg.skillDir || '',
          author: wxCfg.author || '',
        });
        const res = await adapter.pushDraft({
          dryRun,
          markdownPath: sourcePath,
          title: compiled.title,
          summary: compiled.briefContent,
          coverImage: compiled.coverImage,
          timeoutMs: Math.max(settings.timeouts.wechatsyncMs, 60_000),
          signal,
          execImpl: this.wechatExecImpl,
          onBeforeRequest: () => (!dryRun ? this.store.renewJobLease(job.job_id, 30_000) : null),
        });
        draftId = res.draftId || null;
        draftUrl = res.draftUrl || buildPlatformDraftUrl('wechat', draftId);
      } else if (job.platform === 'devto') {
        if (dryRun) {
          draftUrl = buildPlatformDraftUrl('devto', draftId);
        } else {
          const writer = this.devtoWriterFactory
            ? this.devtoWriterFactory()
            : new DevtoDraftWriter({
                apiKey: process.env.DEVTO_API_KEY,
                fetchImpl: this.fetchImpl,
                probeTimeoutMs: settings.timeouts.probeMs,
                writeTimeoutMs: settings.timeouts.juejinWriteMs,
              });
          const tx = await writer.upsertDraft({
            title: compiled.title,
            bodyMarkdown: compiled.body,
            tags: compiled.tags,
            description: compiled.briefContent,
            series: compiled.series,
            canonicalUrl: compiled.canonicalUrl,
            mainImage: compiled.coverImage,
            aiDisclosureLevel: compiled.aiDisclosureLevel,
            existingDraftId: draftId,
            allowUpdatePublished: Boolean(overrides?.allowUpdatePublished),
            signal,
            onBeforeRequest: () => this.store.renewJobLease(job.job_id, 30_000),
          });
          draftId = tx.draftId;
          draftUrl = tx.draftUrl || buildPlatformDraftUrl('devto', draftId);
        }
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
      const okMsg = `${dryRun ? '[dry-run] ' : ''}草稿已写入 ${draftUrl}${extraAuditDetail || ''}`;
      this.store.appendAuditLog({
        jobId: job.job_id,
        platform: job.platform,
        stage: 'DONE',
        exitCode: EXIT_CODES.OK,
        durationMs: Date.now() - startTs,
        message: okMsg,
      });
      this.logger(
        `[${new Date().toISOString()}][studio][${job.platform}][DONE] (${Date.now() - startTs}ms) ${redactSecrets(okMsg)}`
      );
    } catch (err) {
      const diag = diagnosePublishError(err, {
        platform: job.platform,
        draftUrl: previewItem.existingRecord?.draft_url || buildPlatformDraftUrl(job.platform, null),
        useIsolatedChrome: settings.paths.useIsolatedChrome,
        chromeExecutablePath: settings.paths.chromeExecutablePath,
        chromeProfileDir: settings.paths.chromeProfileDir,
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
          draft_id: previewItem.existingRecord?.draft_id || null,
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
      const failMsg = `${diag.errorCode}: ${diag.detail}`;
      this.store.appendAuditLog({
        jobId: job.job_id,
        platform: job.platform,
        stage: diag.exitCode === EXIT_CODES.RECONCILE_REQUIRED ? 'PENDING_RECONCILE' : 'FAILED',
        exitCode: diag.exitCode,
        durationMs: Date.now() - startTs,
        message: failMsg,
      });
      this.logger(
        `[${new Date().toISOString()}][studio][${job.platform}][${diag.exitCode === EXIT_CODES.RECONCILE_REQUIRED ? 'PENDING_RECONCILE' : 'FAILED'}] (${Date.now() - startTs}ms) ${redactSecrets(failMsg)}`
      );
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

  unbindRemoteDraft({ platform, sourceKey }) {
    const updated = this.store.unbindRemoteDraft(platform, sourceKey);
    this.store.appendAuditLog({
      platform,
      stage: 'UNBIND',
      exitCode: EXIT_CODES.OK,
      message: `人工解绑远端草稿 ID：${sourceKey}`,
    });
    return updated;
  }

  async reconcileDevtoDraft({ sourceKey }) {
    const settings = await this.getSettings();
    const { sources } = await this.getSources();
    const resolved = await resolveArticleBySourceKey(sources, sourceKey);
    const existing = this.store.getRecord('devto', sourceKey);
    let title = existing?.title || '';
    let canonicalUrl = '';
    if (resolved) {
      const { compiled } = await this.compileForPlatform('devto', resolved.sourcePath, sourceKey);
      title = compiled.title || title;
      canonicalUrl = compiled.canonicalUrl || '';
    }
    const writer = this.devtoWriterFactory
      ? this.devtoWriterFactory()
      : new DevtoDraftWriter({
          apiKey: process.env.DEVTO_API_KEY,
          fetchImpl: this.fetchImpl,
          probeTimeoutMs: settings.timeouts.probeMs,
        });
    const res = await writer.reconcileDraft({
      existingDraftId: existing?.draft_id || null,
      canonicalUrl,
      title,
    });
    this.store.appendAuditLog({
      platform: 'devto',
      stage: 'RECONCILE_SCAN',
      exitCode: EXIT_CODES.OK,
      message: `Dev.to 分页对账 ${sourceKey} -> ${res.status}`,
    });
    return res;
  }

  async exportToHexoDraft({
    sourceKey,
    slug = '',
    categories = null,
    tags = null,
    disableNunjucks = undefined,
    force = false,
    dryRun = false,
  }) {
    const settings = await this.getSettings();
    const { sources } = await this.getSources();
    const resolved = await resolveArticleBySourceKey(sources, sourceKey);
    if (!resolved) {
      throw new PublishCoreError(`未找到文章：${sourceKey}`, { exitCode: EXIT_CODES.ERROR });
    }
    const hexoCfg = settings.defaults.hexo || DEFAULT_PLATFORM_DEFAULTS.hexo;
    const savedOv = this.store.getOverrides('hexo', sourceKey) || {};
    const article = await loadMarkdownArticle(resolved.sourcePath, {
      overrides: savedOv,
      stripLeadingComments: true,
    });
    const finalSlug = slug || savedOv.slug || article.slug || suggestSlugFromArticle(article.title, path.basename(resolved.sourcePath));
    const finalCategories = Array.isArray(categories) && categories.length > 0
      ? categories
      : article.categories || [];
    const finalTags = Array.isArray(tags) && tags.length > 0
      ? tags
      : article.tags || [];
    const existingRecord = this.store.getRecord('hexo', sourceKey);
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
        disableNunjucks: disableNunjucks !== undefined ? Boolean(disableNunjucks) : hexoCfg.disableNunjucksDefault !== false,
        existingRecord,
        force: Boolean(force),
        dryRun: Boolean(dryRun),
        images: article.images || [],
      });
    } catch (err) {
      const exitCode = typeof err?.exitCode === 'number' ? err.exitCode : EXIT_CODES.ERROR;
      this.store.appendAuditLog({
        platform: 'hexo',
        stage: exitCode === EXIT_CODES.POLICY_BLOCKED ? 'POLICY_BLOCKED' : 'FAILED',
        exitCode,
        message: redactSecrets(`Hexo 导出被拦截 (${finalSlug})：${err?.message || String(err)}`),
      });
      throw err;
    }

    if (!dryRun) {
      this.store.upsertRecord({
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
      this.store.appendAuditLog({
        platform: 'hexo',
        stage: 'HEXO_EXPORT',
        exitCode: EXIT_CODES.OK,
        message: `已导出 Hexo 草稿 ${res.relPath} (abbrlink=${res.abbrlink})`,
      });
    }
    return res;
  }

  async generateCopyPack({ sourceKey, overrides = {}, verifyLive = false }) {
    const settings = await this.getSettings();
    const { sources } = await this.getSources();
    const resolved = await resolveArticleBySourceKey(sources, sourceKey);
    if (!resolved) {
      throw new PublishCoreError(`未找到文章：${sourceKey}`, { exitCode: EXIT_CODES.ERROR });
    }
    const hexoCfg = settings.defaults.hexo || DEFAULT_PLATFORM_DEFAULTS.hexo;
    const hexoRec = this.store.getRecord('hexo', sourceKey);
    const devtoOv = this.store.getOverrides('devto', sourceKey) || {};
    const article = await loadMarkdownArticle(resolved.sourcePath, {
      overrides: { ...devtoOv, ...(overrides || {}) },
      stripLeadingComments: true,
    });
    const canonicalUrl = String(
      overrides?.canonicalUrl || article.canonicalUrl || hexoRec?.article_url || hexoRec?.draft_url || ''
    ).trim();
    const policy = await loadPolicyConfig(this.policiesDir, 'copypack');
    let canonicalProbe = null;
    if (verifyLive && canonicalUrl) {
      canonicalProbe = await probeCanonicalUrl(canonicalUrl, article.title, {
        fetchImpl: this.fetchImpl,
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
        medium: this.store.getRecord('medium', sourceKey),
        reddit: this.store.getRecord('reddit', sourceKey),
        hn: this.store.getRecord('hn', sourceKey),
      },
    };
  }

  async registerManualPlatformUrl({ platform, sourceKey, url }) {
    const settings = await this.getSettings();
    const hexoCfg = settings.defaults.hexo || DEFAULT_PLATFORM_DEFAULTS.hexo;
    let normalizedUrl;
    try {
      normalizedUrl = validateManualRegisteredUrl(platform, url, {
        blogCanonicalBaseUrl: hexoCfg.blogCanonicalBaseUrl,
      });
    } catch (err) {
      const exitCode = typeof err?.exitCode === 'number' ? err.exitCode : EXIT_CODES.POLICY_BLOCKED;
      this.store.appendAuditLog({
        platform: platform || 'copypack',
        stage: 'POLICY_BLOCKED',
        exitCode,
        message: redactSecrets(`外链登记被拦截 (${platform})：${err?.message || String(err)}`),
      });
      throw err;
    }
    const { sources } = await this.getSources();
    const resolved = await resolveArticleBySourceKey(sources, sourceKey);
    const existing = this.store.getRecord(platform, sourceKey);
    const record = this.store.upsertRecord({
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
    this.store.appendAuditLog({
      platform,
      stage: 'REGISTER_URL',
      exitCode: EXIT_CODES.OK,
      message: `人工登记已发布外链 (${platform})：${normalizedUrl}`,
    });
    return record;
  }

  async backfillDevtoCanonical({ sourceKey, canonicalUrl = '', force = false }) {
    const settings = await this.getSettings();
    const { sources } = await this.getSources();
    const resolved = await resolveArticleBySourceKey(sources, sourceKey);
    if (!resolved) {
      throw new PublishCoreError(`未找到文章：${sourceKey}`, { exitCode: EXIT_CODES.ERROR });
    }
    const hexoCfg = settings.defaults.hexo || DEFAULT_PLATFORM_DEFAULTS.hexo;
    const hexoRec = this.store.getRecord('hexo', sourceKey);
    const targetCanonical = String(canonicalUrl || hexoRec?.article_url || hexoRec?.draft_url || '').trim();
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
        fetchImpl: this.fetchImpl,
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
      this.store.appendAuditLog({
        platform: 'devto',
        stage: exitCode === EXIT_CODES.POLICY_BLOCKED ? 'POLICY_BLOCKED' : 'FAILED',
        exitCode,
        message: redactSecrets(`Dev.to Canonical 回填被拦截 (${sourceKey})：${err?.message || String(err)}`),
      });
      throw err;
    }

    const prevOv = this.store.getOverrides('devto', sourceKey) || {};
    this.store.saveOverrides('devto', sourceKey, { ...prevOv, canonicalUrl: validatedUrl });

    const devtoRec = this.store.getRecord('devto', sourceKey);
    let patched = null;
    if (devtoRec?.draft_id) {
      const writer = this.devtoWriterFactory
        ? this.devtoWriterFactory()
        : new DevtoDraftWriter({
            apiKey: process.env.DEVTO_API_KEY,
            fetchImpl: this.fetchImpl,
            probeTimeoutMs: settings.timeouts.probeMs,
            writeTimeoutMs: settings.timeouts.juejinWriteMs,
          });
      patched = await writer.patchCanonicalUrl(devtoRec.draft_id, validatedUrl);
      this.store.appendAuditLog({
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

  listAuditLogs(filter = {}) {
    return this.store.listAuditLogs(filter);
  }
}
