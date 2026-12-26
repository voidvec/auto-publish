import path from 'node:path';
import {
  sha256,
  PublishCoreError,
  EXIT_CODES,
  atomicWriteJson,
  expandHome,
  readJsonIfExists,
} from '@auto-publish/publisher-core';
import { parseJsonPreserveSnowflakeIds } from '../adapter/juejin-draft-writer.mjs';

export class TaxonomyError extends PublishCoreError {
  constructor(message, details = null) {
    super(message, {
      code: 'TAXONOMY_ERROR',
      exitCode: EXIT_CODES.POLICY_BLOCKED,
      details,
    });
  }
}

export const TAXONOMY_SCHEMA_VERSION = 1;
export const DEFAULT_TTL_SECONDS = 86_400;
export const MAX_GRACE_SECONDS = 7 * 86_400;
export const MAX_SHRINK_RATIO = 0.30;
export const DEFAULT_CATEGORY_BRIEFS_URL = 'https://api.juejin.cn/tag_api/v1/query_category_briefs';
export const DEFAULT_TAG_LIST_URL = 'https://api.juejin.cn/tag_api/v1/query_tag_list';
export const DEFAULT_TAG_PAGE_LIMIT = 100;
export const DEFAULT_TAG_SORT_TYPE = 1;
export const DEFAULT_MAX_TAG_PAGES = 20;

const RETRY_DELAYS_MS = [1000, 2000, 4000];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function levenshtein(a, b) {
  const s = a.toLowerCase();
  const t = b.toLowerCase();
  const dp = Array.from({ length: s.length + 1 }, () => new Array(t.length + 1).fill(0));
  for (let i = 0; i <= s.length; i++) dp[i][0] = i;
  for (let j = 0; j <= t.length; j++) dp[0][j] = j;
  for (let i = 1; i <= s.length; i++) {
    for (let j = 1; j <= t.length; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[s.length][t.length];
}

export function suggestCandidates(target, candidates, limit = 3) {
  const needle = String(target || '').trim().toLowerCase();
  if (!needle) return candidates.slice(0, limit);
  return candidates
    .map((name) => {
      const lower = name.toLowerCase();
      const matchedSubstr =
        (needle.length >= 2 && lower.includes(needle)) ||
        (lower.length >= 3 && needle.includes(lower));
      const bonus = matchedSubstr ? -100 : 0;
      return { name, score: bonus + levenshtein(needle, lower) };
    })
    .sort((a, b) => a.score - b.score || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map((x) => x.name);
}

async function readJsonPreserveIds(res) {
  if (res && typeof res.text === 'function') {
    const raw = await res.text();
    if (!raw || !raw.trim()) return null;
    return parseJsonPreserveSnowflakeIds(raw);
  }
  if (res && typeof res.json === 'function') {
    return res.json();
  }
  return null;
}

async function fetchWithRetry(url, init, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const retryDelays = options.retryDelaysMs ?? RETRY_DELAYS_MS;
  let lastErr = null;
  for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    try {
      const res = await fetchImpl(url, { ...init, signal: controller.signal });
      clearTimeout(timer);
      if (res.status === 429 || res.status >= 500) {
        if (attempt < retryDelays.length) {
          await sleep(retryDelays[attempt]);
          continue;
        }
        throw new TaxonomyError(`同步请求失败（HTTP ${res.status}，已重试 ${retryDelays.length} 次）`, { url, status: res.status });
      }
      if (res.status !== 200) {
        throw new TaxonomyError(`同步请求返回非 200 状态码：HTTP ${res.status}`, { url, status: res.status });
      }
      const json = await readJsonPreserveIds(res);
      if (!json || json.err_no !== 0) {
        throw new TaxonomyError(`同步响应 err_no 非 0（err_no=${json?.err_no}）`, { url, err_msg: json?.err_msg });
      }
      return json;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      if (err instanceof TaxonomyError && !/HTTP (429|5\d\d)/.test(err.message)) throw err;
      if (attempt < retryDelays.length) {
        await sleep(retryDelays[attempt]);
        continue;
      }
    }
  }
  throw lastErr instanceof TaxonomyError
    ? lastErr
    : new TaxonomyError(`同步请求失败：${lastErr?.message || String(lastErr)}`, { url });
}

export function validateTaxonomySnapshot(snapshot, previous = null) {
  if (!snapshot || typeof snapshot !== 'object') throw new TaxonomyError('taxonomy 数据为空或格式非法');
  if (!Array.isArray(snapshot.categories) || snapshot.categories.length === 0) {
    throw new TaxonomyError('taxonomy categories 为空列表（Fail-closed 阻断）');
  }
  if (!Array.isArray(snapshot.tags) || snapshot.tags.length === 0) {
    throw new TaxonomyError('taxonomy tags 为空列表（Fail-closed 阻断）');
  }
  const catIds = new Set();
  for (const cat of snapshot.categories) {
    if (!cat || !cat.category_id || !cat.category_name) throw new TaxonomyError('taxonomy category 缺失关键字段');
    if (catIds.has(cat.category_id)) throw new TaxonomyError(`taxonomy category 主键重复：${cat.category_id}`);
    catIds.add(cat.category_id);
  }
  const tagKeys = new Set();
  for (const tag of snapshot.tags) {
    if (!tag || !tag.tag_id || !tag.tag_name || !tag.category_id) throw new TaxonomyError('taxonomy tag 缺失关键字段');
    const key = `${tag.category_id}::${tag.tag_id}`;
    if (tagKeys.has(key)) throw new TaxonomyError(`taxonomy tag 主键重复：${key}`);
    tagKeys.add(key);
  }
  if (previous && Array.isArray(previous.categories) && previous.categories.length > 0) {
    const catShrink = (previous.categories.length - snapshot.categories.length) / previous.categories.length;
    if (catShrink > MAX_SHRINK_RATIO) {
      throw new TaxonomyError(
        `分类数量缩水 ${(catShrink * 100).toFixed(1)}% 超过阈值 30%（${previous.categories.length} -> ${snapshot.categories.length}），已阻断覆盖并保留 last-good 快照`
      );
    }
  }
  if (previous && Array.isArray(previous.tags) && previous.tags.length > 0) {
    const tagShrink = (previous.tags.length - snapshot.tags.length) / previous.tags.length;
    if (tagShrink > MAX_SHRINK_RATIO) {
      throw new TaxonomyError(
        `标签数量缩水 ${(tagShrink * 100).toFixed(1)}% 超过阈值 30%（${previous.tags.length} -> ${snapshot.tags.length}），已阻断覆盖并保留 last-good 快照`
      );
    }
  }
  return true;
}

export function getLastGoodPath(taxonomyPath) {
  const resolved = path.resolve(expandHome(taxonomyPath));
  return resolved.endsWith('.json') ? `${resolved.slice(0, -5)}.last-good.json` : `${resolved}.last-good.json`;
}

async function mapWithConcurrency(items, concurrency, fn) {
  const results = new Array(items.length);
  let idx = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (idx < items.length) {
        const cur = idx++;
        results[cur] = await fn(items[cur], cur);
      }
    })
  );
  return results;
}

function extractTagItems(tagResp, categoryId) {
  const rawItems = Array.isArray(tagResp?.data)
    ? tagResp.data
    : (Array.isArray(tagResp?.data?.tags) ? tagResp.data.tags : []);
  return rawItems
    .map((t) => {
      const tagObj = t?.tag && typeof t.tag === 'object' ? t.tag : t;
      return {
        tag_id: String(tagObj?.tag_id ?? t?.tag_id ?? '').trim(),
        tag_name: String(tagObj?.tag_name ?? t?.tag_name ?? '').trim(),
        category_id: String(categoryId),
      };
    })
    .filter((t) => t.tag_id && t.tag_name);
}

/**
 * Fetch tags for a single category using Juejin's POST cursor-paginated
 * `tag_api/v1/query_tag_list` endpoint.
 */
const DEFAULT_TAXONOMY_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36';

function buildTaxonomyHeaders(options = {}, extra = {}) {
  const headers = {
    Accept: 'application/json, text/plain, */*',
    Origin: 'https://juejin.cn',
    Referer: 'https://juejin.cn/',
    'User-Agent': options.userAgent || DEFAULT_TAXONOMY_UA,
    ...extra,
  };
  const cookie = String(options.cookie || '').trim();
  if (cookie) headers.Cookie = cookie;
  return headers;
}

async function fetchTagsForCategory(tagUrl, category, options = {}) {
  const limit = Math.max(1, Number(options.tagPageLimit ?? DEFAULT_TAG_PAGE_LIMIT));
  const sortType = Number(options.tagSortType ?? DEFAULT_TAG_SORT_TYPE);
  const maxPages = Math.max(1, Number(options.maxTagPages ?? DEFAULT_MAX_TAG_PAGES));
  const pageDelayMs = Number(options.pageDelayMs ?? (options.fetchImpl ? 0 : 50));
  const seenIds = new Set();
  const collected = [];

  let cursor = '0';
  for (let page = 0; page < maxPages; page++) {
    if (page > 0 && pageDelayMs > 0) await sleep(pageDelayMs);
    const body = {
      cursor: String(cursor),
      limit,
      sort_type: sortType,
      category_id: String(category.category_id),
    };
    const tagResp = await fetchWithRetry(
      tagUrl,
      {
        method: 'POST',
        headers: buildTaxonomyHeaders(options, {
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify(body),
      },
      options
    );
    const items = extractTagItems(tagResp, category.category_id);
    for (const item of items) {
      if (seenIds.has(item.tag_id)) continue;
      seenIds.add(item.tag_id);
      collected.push(item);
    }
    const hasMore = Boolean(tagResp?.has_more);
    const nextCursor = tagResp?.cursor !== undefined && tagResp?.cursor !== null
      ? String(tagResp.cursor)
      : '';
    if (!hasMore || items.length === 0 || !nextCursor || nextCursor === cursor) {
      break;
    }
    cursor = nextCursor;
  }
  return collected;
}

export async function syncTaxonomy(options = {}) {
  const taxonomyPath = expandHome(options.taxonomyPath || '.cache/juejin-taxonomy.json');
  const lastGoodPath = getLastGoodPath(taxonomyPath);
  const categoryUrl = options.categoryUrl || DEFAULT_CATEGORY_BRIEFS_URL;
  const tagUrl = options.tagUrl || DEFAULT_TAG_LIST_URL;
  const concurrency = Math.max(1, Math.min(3, options.concurrency ?? 2));
  const previous = (await readJsonIfExists(lastGoodPath)) || (await readJsonIfExists(taxonomyPath));

  const catResp = await fetchWithRetry(
    categoryUrl,
    { method: 'GET', headers: buildTaxonomyHeaders(options) },
    options
  );
  const categories = (Array.isArray(catResp.data) ? catResp.data : [])
    .map((c) => ({
      category_id: String(c.category_id ?? '').trim(),
      category_name: String(c.category_name ?? '').trim(),
      category_url: String(c.category_url ?? '').trim(),
    }))
    .filter((c) => c.category_id && c.category_name);
  if (categories.length === 0) throw new TaxonomyError('分类接口返回空列表（Fail-closed 阻断）');

  const emptyCategoryIds = [];
  const tagBatches = await mapWithConcurrency(categories, concurrency, async (cat) => {
    const items = await fetchTagsForCategory(tagUrl, cat, options);
    if (items.length === 0) {
      emptyCategoryIds.push(cat.category_id);
    }
    return items;
  });
  const tags = tagBatches.flat().filter((t) => t.tag_id && t.tag_name);
  const sourceChecksum = sha256(JSON.stringify({ categories, tags }));
  const snapshot = {
    schema_version: TAXONOMY_SCHEMA_VERSION,
    synced_at: new Date().toISOString(),
    ttl_seconds: DEFAULT_TTL_SECONDS,
    source_checksum: sourceChecksum,
    categories,
    tags,
    alias_map: options.aliasMap || previous?.alias_map || {},
  };

  validateTaxonomySnapshot(snapshot, previous);
  await atomicWriteJson(taxonomyPath, snapshot);
  await atomicWriteJson(lastGoodPath, snapshot);
  return {
    taxonomyPath,
    lastGoodPath,
    categoriesCount: categories.length,
    tagsCount: tags.length,
    emptyCategoriesCount: emptyCategoryIds.length,
    sourceChecksum,
    syncedAt: snapshot.synced_at,
  };
}

export async function loadTaxonomy(taxonomyPath = '.cache/juejin-taxonomy.json', options = {}) {
  const resolved = expandHome(taxonomyPath);
  const lastGoodPath = getLastGoodPath(resolved);
  let snapshot = null;
  let usedFallback = false;
  try {
    snapshot = await readJsonIfExists(resolved);
    if (snapshot) validateTaxonomySnapshot(snapshot, null);
  } catch {
    snapshot = await readJsonIfExists(lastGoodPath);
    if (snapshot) {
      validateTaxonomySnapshot(snapshot, null);
      usedFallback = true;
    }
  }
  if (!snapshot) {
    throw new TaxonomyError(`未找到有效的掘金白名单缓存（${resolved}）。请先运行 --sync-taxonomy。`);
  }
  const nowMs = options.nowMs ?? Date.now();
  const syncedMs = Date.parse(snapshot.synced_at || '');
  const ageSeconds = Number.isFinite(syncedMs) ? Math.max(0, (nowMs - syncedMs) / 1000) : Infinity;
  const ttlSeconds = Number(snapshot.ttl_seconds || DEFAULT_TTL_SECONDS);
  return {
    snapshot,
    taxonomyPath: resolved,
    usedFallback,
    stale: ageSeconds > ttlSeconds,
    graceExpired: ageSeconds > MAX_GRACE_SECONDS,
    ageSeconds,
  };
}

export function resolveTaxonomySelection(snapshot, categoryInput, tagInputs) {
  const aliasMap = snapshot.alias_map || {};
  const mapAlias = (val) => {
    const key = String(val || '').trim();
    return aliasMap[key] || aliasMap[key.toLowerCase()] || key;
  };
  const errors = [];
  const categories = snapshot.categories || [];
  const tags = snapshot.tags || [];
  const normalizedCat = mapAlias(categoryInput);
  const catMatches = categories.filter(
    (c) => c.category_name.toLowerCase() === normalizedCat.toLowerCase() || c.category_id === normalizedCat
  );
  let matchedCategory = null;
  if (catMatches.length === 0) {
    errors.push({
      code: 'CATEGORY_NOT_WHITELISTED',
      field: 'category',
      value: categoryInput,
      message: `分类 "${categoryInput}" 不在白名单内`,
      candidates: suggestCandidates(categoryInput, categories.map((c) => c.category_name), 3),
    });
  } else if (catMatches.length > 1) {
    errors.push({
      code: 'CATEGORY_AMBIGUOUS',
      field: 'category',
      value: categoryInput,
      message: `分类 "${categoryInput}" 存在映射歧义`,
      candidates: catMatches.slice(0, 3).map((c) => c.category_name),
    });
  } else {
    matchedCategory = catMatches[0];
  }

  const matchedTags = [];
  const categoryTags = matchedCategory ? tags.filter((t) => t.category_id === matchedCategory.category_id) : tags;
  for (const rawTag of tagInputs || []) {
    const normalizedTag = mapAlias(rawTag);
    const inCategory = categoryTags.filter(
      (t) => t.tag_name.toLowerCase() === normalizedTag.toLowerCase() || t.tag_id === normalizedTag
    );
    if (inCategory.length === 1) {
      matchedTags.push(inCategory[0]);
      continue;
    }
    const candidatePool = Array.from(new Set(categoryTags.map((t) => t.tag_name)));
    const inOther = tags.filter(
      (t) => t.tag_name.toLowerCase() === normalizedTag.toLowerCase() || t.tag_id === normalizedTag
    );
    errors.push({
      code: inCategory.length > 1 ? 'TAG_AMBIGUOUS' : (matchedCategory && inOther.length > 0 ? 'TAG_CATEGORY_MISMATCH' : 'TAG_NOT_WHITELISTED'),
      field: 'tags',
      value: rawTag,
      message: inCategory.length > 1
        ? `标签 "${rawTag}" 存在映射歧义`
        : (matchedCategory && inOther.length > 0 ? `标签 "${rawTag}" 不属于分类 "${matchedCategory.category_name}"` : `标签 "${rawTag}" 不在白名单内`),
      candidates: suggestCandidates(rawTag, candidatePool, 3),
    });
  }
  return { ok: errors.length === 0, category: matchedCategory, tags: matchedTags, errors };
}
