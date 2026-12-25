/**
 * Juejin real draft writer adapter (unofficial / internal community protocol).
 *
 * IMPORTANT NOTICE:
 * - 掘金（稀土掘金）目前**无官方公开的文章草稿/发布 API**。
 * - 以下接口与字段均基于社区实测与内部 Web 协议（截至 2026 年公开资料核实）：
 *     1. 创建草稿: POST https://api.juejin.cn/content_api/v1/article_draft/create
 *     2. 更新草稿: POST https://api.juejin.cn/content_api/v1/article_draft/update
 *     3. 公开发布: POST https://api.juejin.cn/content_api/v1/article/publish
 *        （部分环境下 publish 接口可能需要浏览器侧反爬签名 msToken / a_bogus，
 *          本适配器默认仅允许操作草稿，仅当显式传 --mode publish --confirm-publish
 *          且已有 draftId 时才允许调用发布接口。）
 * - 雪花 ID（draft_id / article_id / category_id / tag_ids）在 JS Number 下会超过
 *   Number.MAX_SAFE_INTEGER 导致精度丢失，必须全程保持字符串类型。
 */
import {
  AuthError,
  PolicyBlockedError,
  ReconcileRequiredError,
  TransportError,
  buildAuthHeaders,
  redactSecrets,
} from '@auto-publish/publisher-core';

export const JUEJIN_DRAFT_CREATE_URL = 'https://api.juejin.cn/content_api/v1/article_draft/create';
export const JUEJIN_DRAFT_UPDATE_URL = 'https://api.juejin.cn/content_api/v1/article_draft/update';
export const JUEJIN_ARTICLE_PUBLISH_URL = 'https://api.juejin.cn/content_api/v1/article/publish';
export const DEFAULT_JUEJIN_WRITE_TIMEOUT_MS = 15_000;
export const JUEJIN_API_NOTICE = 'UNOFFICIAL_INTERNAL_API: 掘金无官方公开写 API，基于已核实的社区/内部协议字段实现。';

const AUTH_EXPIRED_ERR_MSG_RE = /(未登录|登录已过期|登录失效|请先登录|not\s*login|invalid\s*session|unauthorized)/i;
const TIMEOUT_ERR_CODES = new Set(['ETIMEDOUT', 'ECONNRESET', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_CONNECT_TIMEOUT']);

/**
 * Safely parse JSON text while quoting unquoted integer values >= 15 digits
 * outside string literals, preventing 64-bit snowflake ID precision loss.
 *
 * @param {string} rawText
 * @returns {any}
 */
export function parseJsonPreserveSnowflakeIds(rawText) {
  const source = String(rawText ?? '');
  let out = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    if (ch >= '0' && ch <= '9') {
      let j = i;
      while (j < source.length && source[j] >= '0' && source[j] <= '9') j++;
      const digits = source.slice(i, j);
      const next = source[j];
      const isIntegerToken = next !== '.' && next !== 'e' && next !== 'E';
      if (isIntegerToken && digits.length >= 15) {
        out += `"${digits}"`;
      } else {
        out += digits;
      }
      i = j - 1;
      continue;
    }

    out += ch;
  }

  return JSON.parse(out);
}

/**
 * Normalize snowflake ID strictly to a non-empty trimmed string.
 * Throws if invalid/zero.
 *
 * @param {unknown} value
 * @param {string} fieldName
 * @returns {string}
 */
export function normalizeSnowflakeId(value, fieldName = 'id') {
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) {
      throw new TransportError(`无效的雪花 ID（${fieldName}）: ${value}`, { noRetry: true });
    }
    return String(Math.trunc(value));
  }
  const str = String(value ?? '').trim();
  if (!str || str === '0') {
    throw new TransportError(`无效或缺失的雪花 ID（${fieldName}）`, { noRetry: true });
  }
  return str;
}

function buildJuejinUrl(baseUrl, { aid = '2608', uuid = '', spider = '0' } = {}) {
  const url = new URL(baseUrl);
  url.searchParams.set('aid', String(aid));
  if (uuid) url.searchParams.set('uuid', String(uuid));
  url.searchParams.set('spider', String(spider));
  return url.toString();
}

function isTimeoutOrUnknownNetworkError(err) {
  if (!err) return false;
  if (err.name === 'AbortError' || err.name === 'TimeoutError') return true;
  if (err.code && TIMEOUT_ERR_CODES.has(err.code)) return true;
  if (err.cause?.code && TIMEOUT_ERR_CODES.has(err.cause.code)) return true;
  return /timeout|timed\s*out|abort/i.test(String(err.message || ''));
}

async function readJsonSafe(res) {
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

/**
 * In-memory mock writer for offline --writer mock tests.
 */
export class MockJuejinDraftWriter {
  constructor(options = {}) {
    this.nextDraftId = options.nextDraftId || '7467857238494020123';
    this.nextArticleId = options.nextArticleId || '7467857238494020999';
    this.calls = [];
  }

  async upsertDraft(payload) {
    const draftId = payload.existingDraftId
      ? normalizeSnowflakeId(payload.existingDraftId, 'existingDraftId')
      : this.nextDraftId;
    this.calls.push({ op: payload.existingDraftId ? 'update_draft' : 'create_draft', draftId, title: payload.title });
    return {
      draftId,
      action: payload.existingDraftId ? 'updated_draft' : 'created_draft',
      simulated: true,
    };
  }

  async publishDraft(payload) {
    if (payload.confirmPublish !== true) {
      throw new PolicyBlockedError('公开发布被拒绝：必须显式传入 --confirm-publish', [
        { level: 'ERROR', code: 'CONFIRM_PUBLISH_REQUIRED', field: 'confirmPublish', message: '缺少双重确认标识 confirmPublish=true' },
      ]);
    }
    const draftId = normalizeSnowflakeId(payload.draftId, 'draftId');
    this.calls.push({ op: 'publish_draft', draftId });
    return {
      draftId,
      articleId: this.nextArticleId,
      action: 'published',
      simulated: true,
    };
  }
}

/**
 * Real Juejin draft & publish HTTP writer adapter.
 */
export class JuejinDraftWriter {
  /**
   * @param {{
   *   creds: { cookie?: string, token?: string, alias?: string },
   *   fetchImpl?: typeof fetch,
   *   timeoutMs?: number,
   *   aid?: string,
   *   uuid?: string,
   *   spider?: string,
   *   userAgent?: string,
   *   logger?: (line: string) => void,
   * }} options
   */
  constructor(options = {}) {
    this.creds = options.creds || { cookie: '', token: '', alias: 'default' };
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_JUEJIN_WRITE_TIMEOUT_MS;
    this.aid = options.aid || '2608';
    this.uuid = options.uuid || '';
    this.spider = options.spider || '0';
    this.userAgent = options.userAgent || 'Mozilla/5.0 (compatible; auto-publish/0.1.0)';
    this.logger = typeof options.logger === 'function' ? options.logger : () => {};
    if (typeof this.fetchImpl !== 'function') {
      throw new TransportError('当前运行时缺少可用 fetch 实现，请注入 fetchImpl', { noRetry: true });
    }
  }

  log(message) {
    this.logger(redactSecrets(message));
  }

  buildHeaders() {
    return {
      ...buildAuthHeaders(this.creds, this.userAgent),
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Origin: 'https://juejin.cn',
      Referer: 'https://juejin.cn/',
    };
  }

  async postJsonWrite(baseUrl, body, { opName, externalSignal }) {
    if (!this.creds?.cookie && !this.creds?.token) {
      throw new AuthError('未提供掘金 Cookie/Token，拒绝发送真实写请求（Exit Code 2）');
    }

    const url = buildJuejinUrl(baseUrl, { aid: this.aid, uuid: this.uuid, spider: this.spider });
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error(`request timeout after ${this.timeoutMs}ms`));
    }, this.timeoutMs);

    const onExternalAbort = () => controller.abort(externalSignal?.reason);
    if (externalSignal) {
      if (externalSignal.aborted) {
        clearTimeout(timer);
        throw new AuthError('会话心跳已中止，取消真实写请求（Exit Code 2）');
      }
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    this.log(`[juejin-writer] ${opName} POST ${baseUrl} (account=${this.creds.alias || 'default'})`);

    try {
      const res = await this.fetchImpl(url, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      // 429 is safe to retry via RateLimitedTransport; 5xx on write endpoints may have already created a draft
      if (res.status === 429) {
        this.log(`[juejin-writer] ${opName} HTTP 429 (retryable)`);
        return { retryResponse: res, data: null };
      }

      if (res.status >= 500) {
        this.log(`[juejin-writer] ${opName} HTTP ${res.status} -> PENDING_RECONCILE (no blind retry)`);
        throw new ReconcileRequiredError(
          `掘金 ${opName} 返回服务端错误 HTTP ${res.status}，远端草稿状态未知，已转入 PENDING_RECONCILE 禁止盲目重试。`,
          {
            code: 'JUEJIN_5XX_RECONCILE',
            opName,
            status: res.status,
            state: 'PENDING_RECONCILE',
            noRetry: true,
          }
        );
      }

      if (res.status === 401 || res.status === 403) {
        this.log(`[juejin-writer] ${opName} HTTP ${res.status} auth failed`);
        throw new AuthError(`掘金写接口返回 HTTP ${res.status}（未登录或会话已失效），已触发 Exit Code 2 熔断`);
      }

      const data = await readJsonSafe(res);
      if (res.status < 200 || res.status >= 300) {
        const msg = redactSecrets(data?.err_msg || `HTTP ${res.status}`);
        throw new TransportError(`掘金 ${opName} 失败：${msg}`, { status: res.status, noRetry: true });
      }

      if (data && typeof data.err_no === 'number' && data.err_no !== 0) {
        const errMsg = String(data.err_msg || '');
        if (
          data.err_no === 401 ||
          data.err_no === 403 ||
          AUTH_EXPIRED_ERR_MSG_RE.test(errMsg)
        ) {
          this.log(`[juejin-writer] ${opName} err_no=${data.err_no} auth expired`);
          throw new AuthError(`掘金会话未登录或已失效（err_no=${data.err_no}: ${redactSecrets(errMsg)}）`);
        }
        throw new TransportError(`掘金 ${opName} 返回业务错误（err_no=${data.err_no}: ${redactSecrets(errMsg)}）`, {
          err_no: data.err_no,
          noRetry: true,
        });
      }

      return { retryResponse: null, data };
    } catch (err) {
      if (err instanceof AuthError || err instanceof PolicyBlockedError || err instanceof ReconcileRequiredError) {
        throw err;
      }
      if (err instanceof TransportError) {
        throw err;
      }
      if (timedOut || isTimeoutOrUnknownNetworkError(err)) {
        const reason = timedOut
          ? `掘金 ${opName} 请求超时（>${this.timeoutMs}ms），远端结果未知，已标记 PENDING_RECONCILE 且不盲目重发。`
          : `掘金 ${opName} 网络中断（${redactSecrets(err?.message || String(err))}），远端结果未知，已标记 PENDING_RECONCILE 且不盲目重发。`;
        this.log(`[juejin-writer] ${opName} PENDING_RECONCILE`);
        throw new ReconcileRequiredError(reason, {
          opName,
          state: 'PENDING_RECONCILE',
          noRetry: true,
        });
      }
      throw new TransportError(`掘金 ${opName} 请求异常：${redactSecrets(err?.message || String(err))}`, {
        noRetry: true,
      });
    } finally {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  /**
   * Create a new draft or update an existing draft (verified community schema).
   * Never publishes publicly.
   */
  async upsertDraft(payload) {
    const isUpdate = Boolean(payload.existingDraftId);
    const categoryId = normalizeSnowflakeId(payload.categoryId, 'category_id');
    const tagIds = (Array.isArray(payload.tagIds) ? payload.tagIds : []).map((id, idx) =>
      normalizeSnowflakeId(id, `tag_ids[${idx}]`)
    );
    if (!payload.title || !String(payload.title).trim()) {
      throw new TransportError('创建/更新草稿缺少 title', { noRetry: true });
    }
    if (tagIds.length === 0) {
      throw new TransportError('创建/更新草稿缺少 tag_ids', { noRetry: true });
    }

    const body = {
      category_id: categoryId,
      tag_ids: tagIds,
      link_url: String(payload.linkUrl || ''),
      cover_image: String(payload.coverImage || ''),
      title: String(payload.title),
      brief_content: String(payload.briefContent || ''),
      edit_type: 10, // 10 = Markdown
      html_content: 'deprecated',
      mark_content: String(payload.content ?? payload.markContent ?? ''),
    };
    if (isUpdate) {
      body.id = normalizeSnowflakeId(payload.existingDraftId, 'id');
    }

    const targetUrl = isUpdate ? JUEJIN_DRAFT_UPDATE_URL : JUEJIN_DRAFT_CREATE_URL;
    const opName = isUpdate ? 'draft_update' : 'draft_create';
    const { retryResponse, data } = await this.postJsonWrite(targetUrl, body, {
      opName,
      externalSignal: payload.signal,
    });
    if (retryResponse) return retryResponse;

    const rawDraftId = data?.data?.id ?? data?.data?.draft_id ?? (isUpdate ? payload.existingDraftId : null);
    const draftId = normalizeSnowflakeId(rawDraftId, 'draft_id');
    this.log(`[juejin-writer] ${opName} succeeded draftId=${draftId}`);
    return {
      draftId,
      action: isUpdate ? 'updated_draft' : 'created_draft',
      apiNotice: JUEJIN_API_NOTICE,
    };
  }

  /**
   * Publish an existing draft publicly.
   * Strictly requires confirmPublish === true AND an existing draftId.
   */
  async publishDraft(payload) {
    if (payload.confirmPublish !== true) {
      throw new PolicyBlockedError('公开发布被拒绝：必须显式传入 --confirm-publish', [
        { level: 'ERROR', code: 'CONFIRM_PUBLISH_REQUIRED', field: 'confirmPublish', message: '缺少双重确认标识 confirmPublish=true' },
      ]);
    }
    const draftId = normalizeSnowflakeId(payload.draftId, 'draft_id');
    const body = {
      draft_id: draftId,
      sync_to_org: Boolean(payload.syncToOrg),
      column_ids: Array.isArray(payload.columnIds) ? payload.columnIds.map(String) : [],
      theme_ids: Array.isArray(payload.themeIds) ? payload.themeIds.map(String) : [],
    };

    const { retryResponse, data } = await this.postJsonWrite(JUEJIN_ARTICLE_PUBLISH_URL, body, {
      opName: 'article_publish',
      externalSignal: payload.signal,
    });
    if (retryResponse) return retryResponse;

    const rawArticleId = data?.data?.article_id ?? data?.data?.id ?? null;
    const articleId = rawArticleId ? normalizeSnowflakeId(rawArticleId, 'article_id') : null;
    this.log(`[juejin-writer] article_publish succeeded draftId=${draftId} articleId=${articleId || 'pending'}`);
    return {
      draftId,
      articleId,
      action: 'published',
      apiNotice: JUEJIN_API_NOTICE,
    };
  }
}
