import {
  AuthError,
  EXIT_CODES,
  PolicyBlockedError,
  PublishCoreError,
  RateLimitError,
  ReconcileRequiredError,
  redactSecrets,
} from '@auto-publish/publisher-core';

const FOREM_ACCEPT = 'application/vnd.forem.api-v1+json';
const FOREM_BASE_URL = 'https://dev.to/api';
const NETWORK_RESET_CODES = new Set([
  'ETIMEDOUT',
  'ECONNRESET',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CONNECT_TIMEOUT',
]);

function isTimeoutOrResetError(err) {
  if (!err) return false;
  if (err.name === 'AbortError' || err.name === 'TimeoutError') return true;
  if (err.code && NETWORK_RESET_CODES.has(err.code)) return true;
  if (err.cause?.code && NETWORK_RESET_CODES.has(err.cause.code)) return true;
  return /timeout|timed\s*out|abort|econnreset|socket|epipe/i.test(String(err.message || ''));
}

async function defaultSleep(ms) {
  await new Promise((r) => setTimeout(r, ms));
}

export function parseRetryAfterMs(headerVal, attempt = 1) {
  const raw = String(headerVal || '').trim();
  if (raw) {
    const sec = Number(raw);
    if (Number.isFinite(sec) && sec > 0) return Math.min(60_000, Math.round(sec * 1000));
    const dateMs = Date.parse(raw);
    if (Number.isFinite(dateMs)) {
      const delta = dateMs - Date.now();
      if (delta > 0) return Math.min(60_000, delta);
    }
  }
  return Math.min(5000, 1000 * attempt);
}

export function buildDevtoEditUrl(rawUrl) {
  if (!rawUrl) return 'https://dev.to/dashboard';
  try {
    const u = new URL(String(rawUrl));
    const cleanPath = u.pathname.replace(/\/+$/, '');
    u.pathname = cleanPath.endsWith('/edit') ? cleanPath : `${cleanPath}/edit`;
    return u.toString();
  } catch {
    return `${String(rawUrl).replace(/\/+$/, '')}/edit`;
  }
}

export class DevtoDraftWriter {
  constructor(options = {}) {
    this.apiKey = String(options.apiKey ?? process.env.DEVTO_API_KEY ?? '').trim();
    this.baseUrl = String(options.baseUrl || FOREM_BASE_URL).replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.sleepFn = options.sleepFn || defaultSleep;
    this.probeTimeoutMs = options.probeTimeoutMs ?? 5_000;
    this.writeTimeoutMs = options.writeTimeoutMs ?? 15_000;
    this.maxRetries429 = options.maxRetries429 ?? 3;
    this.perPage = options.perPage ?? 1000;
    this.maxPages = options.maxPages ?? 10;
  }

  buildHeaders() {
    if (!this.apiKey) {
      throw new AuthError('未配置 DEVTO_API_KEY（请写入 .env）', { code: 'DEVTO_AUTH_FAILED' });
    }
    return {
      'api-key': this.apiKey,
      Accept: FOREM_ACCEPT,
      'Content-Type': 'application/json',
      'User-Agent': 'auto-publish-devto/0.1.0',
    };
  }

  async fetchWithTimeout(url, init, timeoutMs, externalSignal) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error(`timeout after ${timeoutMs}ms`));
    }, timeoutMs);

    const onAbort = () => controller.abort(externalSignal?.reason);
    if (externalSignal) {
      if (externalSignal.aborted) {
        clearTimeout(timer);
        throw new Error('aborted by parent signal');
      }
      externalSignal.addEventListener('abort', onAbort, { once: true });
    }

    try {
      const res = await this.fetchImpl(url, { ...init, signal: controller.signal });
      return { res, timedOut };
    } catch (err) {
      err._timedOut = timedOut;
      throw err;
    } finally {
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', onAbort);
    }
  }

  async probeUser({ signal } = {}) {
    const headers = this.buildHeaders();
    try {
      const { res } = await this.fetchWithTimeout(
        `${this.baseUrl}/users/me`,
        { method: 'GET', headers },
        this.probeTimeoutMs,
        signal
      );
      if (res.status === 401 || res.status === 403) {
        throw new AuthError(`Dev.to 鉴权失败（HTTP ${res.status}）`, { code: 'DEVTO_AUTH_FAILED' });
      }
      if (res.status < 200 || res.status >= 300) {
        throw new PublishCoreError(`Dev.to 探针返回 HTTP ${res.status}`, {
          code: 'DEVTO_PROBE_ERROR',
          exitCode: EXIT_CODES.ERROR,
        });
      }
      const data = await res.json();
      return { ok: true, username: data?.username || '', name: data?.name || '' };
    } catch (err) {
      if (err instanceof PublishCoreError) throw err;
      throw new PublishCoreError(`Dev.to 探针失败：${redactSecrets(err?.message || String(err))}`, {
        code: 'DEVTO_PROBE_ERROR',
        exitCode: EXIT_CODES.ERROR,
      });
    }
  }

  /**
   * Paginate GET /api/articles/me/all?per_page=1000 to inspect remote state or reconcile.
   * Calls `onBeforeRequest()` before each page to renew active job lease.
   */
  async listMyArticlesAll({ signal, onBeforeRequest } = {}) {
    const headers = this.buildHeaders();
    const all = [];
    for (let page = 1; page <= this.maxPages; page++) {
      if (typeof onBeforeRequest === 'function') onBeforeRequest();
      const url = `${this.baseUrl}/articles/me/all?page=${page}&per_page=${this.perPage}`;
      let res;
      try {
        ({ res } = await this.fetchWithTimeout(url, { method: 'GET', headers }, this.probeTimeoutMs, signal));
      } catch (err) {
        throw new PublishCoreError(
          `查询 Dev.to 文章列表失败（第 ${page} 页）：${redactSecrets(err?.message || String(err))}`,
          { code: 'DEVTO_STATUS_CHECK_FAILED', exitCode: EXIT_CODES.ERROR }
        );
      }

      if (res.status === 401 || res.status === 403) {
        throw new AuthError(`Dev.to 鉴权失败（HTTP ${res.status}）`, { code: 'DEVTO_AUTH_FAILED' });
      }
      if (res.status < 200 || res.status >= 300) {
        throw new PublishCoreError(`查询 Dev.to 列表返回 HTTP ${res.status}`, {
          code: 'DEVTO_STATUS_CHECK_FAILED',
          exitCode: EXIT_CODES.ERROR,
        });
      }

      const items = await res.json();
      if (!Array.isArray(items) || items.length === 0) break;
      all.push(...items);
      if (items.length < this.perPage) break;
    }
    return all;
  }

  async findRemoteArticleById(draftId, { signal, onBeforeRequest } = {}) {
    const target = String(draftId);
    const items = await this.listMyArticlesAll({ signal, onBeforeRequest });
    return items.find((item) => String(item.id) === target) || null;
  }

  /**
   * Paginated reconciliation against GET /api/articles/me/all.
   * - If `existingDraftId` is set: strictly matches by draftId (never drops it).
   * - If no `existingDraftId`: exact canonical_url match -> 1 candidate; title match -> human selection list.
   */
  async reconcileDraft({ existingDraftId = null, canonicalUrl = '', title = '', signal, onBeforeRequest } = {}) {
    const items = await this.listMyArticlesAll({ signal, onBeforeRequest });

    if (existingDraftId) {
      const hit = items.find((i) => String(i.id) === String(existingDraftId));
      if (hit) {
        return {
          status: 'matched_by_id',
          item: {
            draftId: String(hit.id),
            title: hit.title,
            published: Boolean(hit.published),
            draftUrl: buildDevtoEditUrl(hit.url),
            canonicalUrl: hit.canonical_url || null,
          },
        };
      }
      return { status: 'remote_not_found', existingDraftId: String(existingDraftId) };
    }

    const normCanonical = String(canonicalUrl || '').trim().replace(/\/+$/, '').toLowerCase();
    if (normCanonical) {
      const exact = items.filter(
        (i) => String(i.canonical_url || '').trim().replace(/\/+$/, '').toLowerCase() === normCanonical
      );
      if (exact.length === 1) {
        const hit = exact[0];
        return {
          status: 'exact_match',
          item: {
            draftId: String(hit.id),
            title: hit.title,
            published: Boolean(hit.published),
            draftUrl: buildDevtoEditUrl(hit.url),
          },
        };
      }
      if (exact.length > 1) {
        return {
          status: 'multiple_candidates',
          candidates: exact.map((i) => ({
            draftId: String(i.id),
            title: i.title,
            published: Boolean(i.published),
            url: i.url || 'https://dev.to/dashboard',
            createdAt: i.created_at || null,
          })),
        };
      }
    }

    const normTitle = String(title || '').trim().toLowerCase();
    const titleHits = normTitle
      ? items.filter((i) => String(i.title || '').trim().toLowerCase() === normTitle)
      : [];

    if (titleHits.length > 0) {
      return {
        status: 'multiple_candidates',
        candidates: titleHits.map((i) => ({
          draftId: String(i.id),
          title: i.title,
          published: Boolean(i.published),
          url: i.url || 'https://dev.to/dashboard',
          createdAt: i.created_at || null,
        })),
      };
    }

    return { status: 'no_match', scannedCount: items.length };
  }

  async sendWriteWith429Retry(method, url, body, { signal, onBeforeRequest }) {
    const headers = this.buildHeaders();
    let attempt = 0;

    while (true) {
      attempt += 1;
      if (typeof onBeforeRequest === 'function') onBeforeRequest();

      let res;
      try {
        ({ res } = await this.fetchWithTimeout(
          url,
          { method, headers, body: JSON.stringify(body) },
          this.writeTimeoutMs,
          signal
        ));
      } catch (err) {
        if (err._timedOut || isTimeoutOrResetError(err)) {
          throw new ReconcileRequiredError(
            `Dev.to ${method} 写草稿超时或连接中断，远端状态未知，已转入 PENDING_RECONCILE 禁止盲目重试。`,
            { code: 'DEVTO_5XX_RECONCILE' }
          );
        }
        throw new PublishCoreError(`Dev.to 写请求失败：${redactSecrets(err?.message || String(err))}`, {
          code: 'DEVTO_WRITE_ERROR',
          exitCode: EXIT_CODES.ERROR,
        });
      }

      if (res.status === 429) {
        if (attempt > this.maxRetries429) {
          throw new RateLimitError('Dev.to 触发频率限制（HTTP 429），退避重试已耗尽');
        }
        const waitMs = parseRetryAfterMs(res.headers?.get?.('retry-after'), attempt);
        await this.sleepFn(waitMs);
        continue;
      }

      if (res.status === 401 || res.status === 403) {
        throw new AuthError(`Dev.to 鉴权失败（HTTP ${res.status}）`, { code: 'DEVTO_AUTH_FAILED' });
      }

      if (res.status === 404 && method === 'PUT') {
        throw new ReconcileRequiredError(
          'Dev.to 远端草稿不存在（HTTP 404），可能已被手动删除，请在 WebUI 核验并手动解绑后重建。',
          { code: 'DEVTO_REMOTE_NOT_FOUND' }
        );
      }

      if (res.status === 422) {
        const text = redactSecrets(await res.text().catch(() => ''));
        const aiHint = body?.article?.ai_disclosure_level
          ? '（提示：若远端站点暂未启用 ai_disclosure_level 字段，可将 AI 披露留空后重试）'
          : '';
        throw new PolicyBlockedError(`Dev.to 拒绝了本次草稿字段（HTTP 422）：${text.slice(0, 300)}${aiHint}`, [
          { level: 'ERROR', code: 'DEVTO_UNPROCESSABLE', field: 'article', message: `${text.slice(0, 300)}${aiHint}` },
        ]);
      }

      if (res.status >= 500) {
        throw new ReconcileRequiredError(
          `Dev.to 写接口返回服务端错误 HTTP ${res.status}，远端状态未知，已转入 PENDING_RECONCILE 禁止盲目重试。`,
          { code: 'DEVTO_5XX_RECONCILE' }
        );
      }

      if (res.status < 200 || res.status >= 300) {
        const text = redactSecrets(await res.text().catch(() => ''));
        throw new PublishCoreError(`Dev.to 写接口返回 HTTP ${res.status}：${text.slice(0, 200)}`, {
          code: 'DEVTO_WRITE_ERROR',
          exitCode: EXIT_CODES.ERROR,
        });
      }

      return res.json();
    }
  }

  /**
   * Create a new draft (POST with published: false) OR update an existing draft
   * (paginated /me/all state check -> PUT omitting `published` so live articles are never unpublished).
   */
  async upsertDraft(payload = {}) {
    const {
      title,
      bodyMarkdown,
      tags = [],
      description = '',
      series = '',
      canonicalUrl = '',
      mainImage = '',
      aiDisclosureLevel = '',
      existingDraftId = null,
      allowUpdatePublished = false,
      signal = null,
      onBeforeRequest = null,
    } = payload;

    const articleObj = {
      title,
      body_markdown: bodyMarkdown,
      tags,
    };
    if (description) articleObj.description = description;
    if (series) articleObj.series = series;
    if (canonicalUrl) articleObj.canonical_url = canonicalUrl;
    if (mainImage) articleObj.main_image = mainImage;
    if (aiDisclosureLevel) articleObj.ai_disclosure_level = aiDisclosureLevel;

    if (existingDraftId) {
      // 1. Check remote state via paginated /me/all (network error throws retryable DEVTO_STATUS_CHECK_FAILED without mutating ledger)
      const remote = await this.findRemoteArticleById(existingDraftId, { signal, onBeforeRequest });
      if (!remote) {
        throw new ReconcileRequiredError(
          `未在 Dev.to 账号列表中找到草稿 ID=${existingDraftId}，可能已被远端删除。`,
          { code: 'DEVTO_REMOTE_NOT_FOUND' }
        );
      }
      if (remote.published === true && !allowUpdatePublished) {
        throw new PolicyBlockedError(
          `文章 ID=${existingDraftId} 在 Dev.to 已公开发布，默认禁止覆盖线上正文。`,
          [{ level: 'ERROR', code: 'DEVTO_ALREADY_PUBLISHED', field: 'published', message: '远端文章已公开发布' }]
        );
      }
      // 2. PUT strictly OMITS `published` field to never alter remote publication state
      const updated = await this.sendWriteWith429Retry(
        'PUT',
        `${this.baseUrl}/articles/${encodeURIComponent(String(existingDraftId))}`,
        { article: articleObj },
        { signal, onBeforeRequest }
      );
      const id = String(updated?.id || existingDraftId);
      const draftUrl = buildDevtoEditUrl(updated?.url);
      return {
        action: 'updated_draft',
        draftId: id,
        draftUrl,
        published: Boolean(updated?.published ?? remote.published),
      };
    }

    // Create new draft: always published: false
    articleObj.published = false;
    const created = await this.sendWriteWith429Retry(
      'POST',
      `${this.baseUrl}/articles`,
      { article: articleObj },
      { signal, onBeforeRequest }
    );
    const id = String(created?.id || '');
    const draftUrl = buildDevtoEditUrl(created?.url);
    return {
      action: 'created_draft',
      draftId: id,
      draftUrl,
      published: Boolean(created?.published ?? false),
    };
  }

  /**
   * Minimal canonical_url backfill: sends ONLY `{ article: { canonical_url } }` via PUT,
   * never modifying `published` state or overwriting `body_markdown` (safe for both drafts and published articles).
   */
  async patchCanonicalUrl(articleId, canonicalUrl, { signal = null, onBeforeRequest = null } = {}) {
    if (!articleId) {
      throw new PublishCoreError('缺少 Dev.to 文章 ID，无法回填 Canonical URL', { exitCode: EXIT_CODES.ERROR });
    }
    const updated = await this.sendWriteWith429Retry(
      'PUT',
      `${this.baseUrl}/articles/${encodeURIComponent(String(articleId))}`,
      { article: { canonical_url: String(canonicalUrl).trim() } },
      { signal, onBeforeRequest }
    );
    return {
      action: 'patched_canonical',
      draftId: String(updated?.id || articleId),
      draftUrl: buildDevtoEditUrl(updated?.url),
      canonicalUrl: String(updated?.canonical_url || canonicalUrl).trim(),
      published: Boolean(updated?.published ?? false),
    };
  }
}
