import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  AuthError,
  TransportError,
  assertSafeImageFile,
  atomicWriteJson,
  buildAuthHeaders,
  computeImageFingerprint,
  expandHome,
  readJsonIfExists,
  redactSecrets,
} from '@auto-publish/publisher-core';

const HTTPS = ['ht', 'tps:'].join('');
const JUEJIN_API_HOST = ['api', 'juejin', 'cn'].join('.');
const JUEJIN_WEB_HOST = ['juejin', 'cn'].join('.');
const IMAGEX_API_HOST = ['imagex', 'bytedanceapi', 'com'].join('.');
const JUEJIN_CDN_HOST = ['p3-juejin', 'byteimg', 'com'].join('.');
const MOCK_IMAGEX_HOST = ['mock', 'imagex', 'local'].join('.');
const JUEJIN_WEB_ORIGIN = `${HTTPS}//${JUEJIN_WEB_HOST}`;
const JUEJIN_GEN_TOKEN_URL = `${HTTPS}//${JUEJIN_API_HOST}/imagex/v2/gen_token`;
const JUEJIN_GET_IMG_URL = `${HTTPS}//${JUEJIN_API_HOST}/imagex/v2/get_img_url`;
const DEFAULT_SERVICE_ID = '73owjymdk6';
const DEFAULT_REGION = 'cn-north-1';
const DEFAULT_SERVICE = 'imagex';

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeCrc32Hex(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}

export function computeMd5Base64(buf) {
  return crypto.createHash('md5').update(buf).digest('base64');
}

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function rfc3986Encode(str) {
  return encodeURIComponent(String(str)).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

/**
 * Zero-dependency AWS Signature Version 4 signer for ByteDance ImageX API.
 */
export function signAwsV4({
  method,
  url,
  accessKeyId,
  secretAccessKey,
  sessionToken,
  body = '',
  region = DEFAULT_REGION,
  service = DEFAULT_SERVICE,
  now = new Date(),
}) {
  const parsed = new URL(url);
  const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const amzDate = `${iso.slice(0, 8)}T${iso.slice(9, 15)}Z`;
  const dateStamp = iso.slice(0, 8);

  const queryPairs = [];
  for (const [k, v] of parsed.searchParams.entries()) {
    queryPairs.push([rfc3986Encode(k), rfc3986Encode(v)]);
  }
  queryPairs.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
  const canonicalQuery = queryPairs.map(([k, v]) => `${k}=${v}`).join('&');

  const payloadHash = sha256Hex(body || '');
  const headersToSign = {
    host: parsed.host,
    'x-amz-date': amzDate,
    'x-amz-security-token': sessionToken,
  };
  if (method.toUpperCase() === 'POST') {
    headersToSign['x-amz-content-sha256'] = payloadHash;
  }

  const sortedHeaderKeys = Object.keys(headersToSign).sort();
  const canonicalHeaders = sortedHeaderKeys.map((k) => `${k}:${String(headersToSign[k]).trim()}\n`).join('');
  const signedHeaders = sortedHeaderKeys.join(';');

  const canonicalRequest = [
    method.toUpperCase(),
    parsed.pathname || '/',
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    ...headersToSign,
    Authorization: authorization,
  };
}

export class ImageUploadCache {
  constructor(cachePath = '~/.juejin-publish/image-cache.json') {
    this.cachePath = expandHome(cachePath);
    this.data = { schema_version: 1, items: {} };
    this.loaded = false;
    this.writeQueue = Promise.resolve();
  }
  async load() {
    const existing = await readJsonIfExists(this.cachePath);
    if (existing && typeof existing === 'object' && existing.items) this.data = existing;
    this.loaded = true;
    return this.data;
  }
  async get(hash) {
    if (!this.loaded) await this.load();
    return this.data.items[hash] || null;
  }
  async set(hash, entry) {
    const work = async () => {
      if (!this.loaded) await this.load();
      this.data.items[hash] = { ...entry, cached_at: new Date().toISOString() };
      await atomicWriteJson(this.cachePath, this.data);
    };
    const next = this.writeQueue.then(work, work);
    this.writeQueue = next.catch(() => {});
    return next;
  }
}

export class MockImageXAdapter {
  async applyImageUpload({ fileName, size }) {
    return {
      sessionKey: `mock-session-${fileName}`,
      uploadUrl: `${HTTPS}//${MOCK_IMAGEX_HOST}/upload/${encodeURIComponent(fileName)}`,
      storeUri: `tos-cn-i-mock/${fileName}`,
      size,
    };
  }
  async uploadImage({ buffer, uploadInfo }) {
    return {
      ok: true,
      storeUri: uploadInfo.storeUri,
      headers: {
        'Content-CRC32': computeCrc32Hex(buffer),
        'Content-MD5': computeMd5Base64(buffer),
      },
    };
  }
  async commitImageUpload({ sessionKey, storeUri }) {
    return {
      committed: true,
      sessionKey,
      url: `${HTTPS}//${JUEJIN_CDN_HOST}/${storeUri}~tplv-k3u1fbpfcp-jj-mark.image`,
    };
  }
}

function raceWithAbort(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new TransportError('图片上传已被外部中止'));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new TransportError('图片上传已被外部中止'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

function isStsExpiredError(status, errCode = '', errMsg = '') {
  if (status === 401 || status === 403) return true;
  return /expired|invalidaccesskey|securitytoken|signaturedoesnotmatch|token/i.test(`${errCode} ${errMsg}`);
}

/**
 * Live ByteDance ImageX 5-step uploader for Juejin editor:
 * 1. gen_token -> STS credentials (cached per adapter instance)
 * 2. ApplyImageUpload (AWS SigV4) -> SessionKey, StoreUri, Auth, UploadHost
 * 3. Direct binary POST (Authorization + Content-CRC32)
 * 4. CommitImageUpload (AWS SigV4, auto-retry once on 201007 / 5xx)
 * 5. get_img_url (img_type=private) -> signed main_url
 */
export class LiveJuejinImageXAdapter {
  constructor(options = {}) {
    this.creds = options.creds;
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? 20_000;
    this.aid = String(options.aid || '2608');
    this.uuid = String(options.uuid || this.extractUuid(options.creds?.cookie) || '7000000000000000001');
    this.serviceId = String(options.serviceId || DEFAULT_SERVICE_ID);
    this.stsCache = null;
    this.stsInFlight = null;
  }

  extractUuid(cookie = '') {
    const m = String(cookie || '').match(/(?:__tea_cookie_tokens_2608|web_id)[^;]*?(\d{15,20})/);
    return m ? m[1] : '';
  }

  async fetchJson(url, init, { signal } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error(`ImageX request timeout (${this.timeoutMs}ms)`)), this.timeoutMs);
    const onAbort = () => controller.abort(signal?.reason);
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer);
        throw new TransportError('图片上传已被外部中止');
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    try {
      const res = await this.fetchImpl(url, { ...init, signal: controller.signal });
      const text = await res.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { rawText: text.slice(0, 300) };
      }
      return { res, data, text };
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  async ensureStsToken({ signal } = {}) {
    if (signal?.aborted) {
      throw new TransportError('图片上传已被外部中止');
    }
    if (this.stsCache && Date.now() < this.stsCache.expiresAtMs) {
      return this.stsCache;
    }
    if (!this.stsInFlight) {
      this.stsInFlight = (async () => {
        const headers = buildAuthHeaders(this.creds, {
          Referer: `${JUEJIN_WEB_ORIGIN}/`,
          Origin: JUEJIN_WEB_ORIGIN,
        });
        const url = `${JUEJIN_GEN_TOKEN_URL}?aid=${encodeURIComponent(this.aid)}&uuid=${encodeURIComponent(this.uuid)}&client=web`;
        // Do not bind the shared in-flight STS request to the first caller's AbortSignal
        const { res, data } = await this.fetchJson(url, { method: 'GET', headers });
        if (res.status === 401 || res.status === 403) {
          throw new AuthError(`掘金 ImageX gen_token 鉴权失败（HTTP ${res.status}）`, { code: 'JUEJIN_AUTH_FAILED' });
        }
        if (data?.err_no && data.err_no !== 0) {
          const msg = String(data.err_msg || '');
          if (data.err_no === 403 || /未登录|登录|login/i.test(msg)) {
            throw new AuthError(`掘金登录态已失效（err_no=${data.err_no}）：${msg}`, { code: 'JUEJIN_AUTH_FAILED' });
          }
          throw new TransportError(`掘金 gen_token 返回错误（err_no=${data.err_no}）：${redactSecrets(msg)}`);
        }

        const tokenObj = data?.data?.token || data?.data || {};
        const accessKeyId = tokenObj.AccessKeyID || tokenObj.AccessKeyId || tokenObj.access_key_id || '';
        const secretAccessKey = tokenObj.SecretAccessKey || tokenObj.secret_access_key || '';
        const sessionToken = tokenObj.SessionToken || tokenObj.session_token || '';
        const serviceId = data?.data?.service_id || tokenObj.ServiceId || this.serviceId;
        if (!accessKeyId || !secretAccessKey || !sessionToken) {
          throw new TransportError('掘金 gen_token 响应缺少 STS 凭证字段（AccessKeyID / SecretAccessKey / SessionToken）');
        }

        const expiredTs = tokenObj.ExpiredTime ? Date.parse(tokenObj.ExpiredTime) : NaN;
        const expiresAtMs = Number.isFinite(expiredTs) ? expiredTs - 30_000 : Date.now() + 4 * 60_000;
        this.stsCache = { accessKeyId, secretAccessKey, sessionToken, serviceId, expiresAtMs };
        return this.stsCache;
      })().finally(() => {
        this.stsInFlight = null;
      });
    }
    return raceWithAbort(this.stsInFlight, signal);
  }

  async applyImageUpload({ fileName, size, signal }) {
    const sts = await this.ensureStsToken({ signal });
    const ext = path.extname(fileName || '.png').toLowerCase() || '.png';
    const url =
      `${HTTPS}//${IMAGEX_API_HOST}/?Action=ApplyImageUpload&Version=2018-08-01` +
      `&ServiceId=${encodeURIComponent(sts.serviceId)}` +
      `&FileSize=${encodeURIComponent(String(size))}` +
      `&FileExtension=${encodeURIComponent(ext)}`;
    const sigHeaders = signAwsV4({
      method: 'GET',
      url,
      accessKeyId: sts.accessKeyId,
      secretAccessKey: sts.secretAccessKey,
      sessionToken: sts.sessionToken,
    });
    const { res, data } = await this.fetchJson(url, { method: 'GET', headers: sigHeaders }, { signal });
    if (res.status < 200 || res.status >= 300 || data?.ResponseMetadata?.Error) {
      const errCode = String(data?.ResponseMetadata?.Error?.Code || '');
      const errMsg = data?.ResponseMetadata?.Error?.Message || `HTTP ${res.status}`;
      if (isStsExpiredError(res.status, errCode, errMsg)) {
        this.stsCache = null;
      }
      throw new TransportError(`ImageX ApplyImageUpload 失败：${redactSecrets(errMsg)}`);
    }

    const uploadAddr = data?.Result?.UploadAddress || {};
    const storeInfo = Array.isArray(uploadAddr.StoreInfos) ? uploadAddr.StoreInfos[0] : null;
    const uploadHost = Array.isArray(uploadAddr.UploadHosts) ? uploadAddr.UploadHosts[0] : '';
    const sessionKey = uploadAddr.SessionKey || '';
    if (!sessionKey || !storeInfo?.StoreUri || !storeInfo?.Auth || !uploadHost) {
      throw new TransportError('ImageX ApplyImageUpload 返回缺少 SessionKey / StoreUri / Auth / UploadHost');
    }

    return {
      sessionKey,
      storeUri: storeInfo.StoreUri,
      auth: storeInfo.Auth,
      uploadHost,
      uploadUrl: `${HTTPS}//${uploadHost}/${storeInfo.StoreUri}`,
      size,
    };
  }

  async uploadImage({ buffer, uploadInfo, signal }) {
    const crc32 = computeCrc32Hex(buffer);
    const { res, data } = await this.fetchJson(
      uploadInfo.uploadUrl,
      {
        method: 'POST',
        headers: {
          Authorization: uploadInfo.auth,
          'Content-CRC32': crc32,
          'Content-Type': 'application/octet-stream',
        },
        body: buffer,
      },
      { signal }
    );
    if (res.status < 200 || res.status >= 300) {
      throw new TransportError(`ImageX 直传图片失败（HTTP ${res.status}）：${redactSecrets(data?.message || data?.rawText || '')}`);
    }
    if (data?.code !== undefined && Number(data.code) !== 2000 && Number(data.code) !== 0) {
      throw new TransportError(`ImageX 直传返回业务错误（code=${data.code}）：${redactSecrets(data.message || '')}`);
    }
    return {
      ok: true,
      storeUri: uploadInfo.storeUri,
      headers: {
        'Content-CRC32': crc32,
        'Content-MD5': computeMd5Base64(buffer),
      },
    };
  }

  async commitImageUpload({ sessionKey, storeUri, signal }) {
    const sts = await this.ensureStsToken({ signal });
    const commitUrl =
      `${HTTPS}//${IMAGEX_API_HOST}/?Action=CommitImageUpload&Version=2018-08-01` +
      `&ServiceId=${encodeURIComponent(sts.serviceId)}`;
    const bodyStr = JSON.stringify({ SessionKey: sessionKey });

    let commitOk = false;
    let lastErr = '';
    for (let attempt = 1; attempt <= 2; attempt++) {
      const sigHeaders = signAwsV4({
        method: 'POST',
        url: commitUrl,
        accessKeyId: sts.accessKeyId,
        secretAccessKey: sts.secretAccessKey,
        sessionToken: sts.sessionToken,
        body: bodyStr,
      });
      const { res, data } = await this.fetchJson(
        commitUrl,
        {
          method: 'POST',
          headers: { ...sigHeaders, 'Content-Type': 'application/json' },
          body: bodyStr,
        },
        { signal }
      );
      const errCode = String(data?.ResponseMetadata?.Error?.Code || '');
      const isRetryable = res.status >= 500 || errCode === '201007';
      if (res.status >= 200 && res.status < 300 && !data?.ResponseMetadata?.Error) {
        commitOk = true;
        break;
      }
      lastErr = data?.ResponseMetadata?.Error?.Message || `HTTP ${res.status}`;
      if (isStsExpiredError(res.status, errCode, lastErr)) {
        this.stsCache = null;
      }
      if (!isRetryable || attempt === 2) break;
    }

    if (!commitOk) {
      throw new TransportError(`ImageX CommitImageUpload 失败：${redactSecrets(lastErr)}`);
    }

    const imgHeaders = buildAuthHeaders(this.creds, {
      Referer: `${JUEJIN_WEB_ORIGIN}/`,
      Origin: JUEJIN_WEB_ORIGIN,
    });
    const getImgUrl =
      `${JUEJIN_GET_IMG_URL}?aid=${encodeURIComponent(this.aid)}` +
      `&uuid=${encodeURIComponent(this.uuid)}` +
      `&uri=${encodeURIComponent(storeUri)}` +
      `&img_type=private`;
    const { res: urlRes, data: urlData } = await this.fetchJson(getImgUrl, { method: 'GET', headers: imgHeaders }, { signal });
    if (urlRes.status === 401 || urlRes.status === 403) {
      throw new AuthError(`掘金 get_img_url 鉴权失败（HTTP ${urlRes.status}）`, { code: 'JUEJIN_AUTH_FAILED' });
    }
    const finalUrl = urlData?.data?.main_url || urlData?.data?.backup_url || '';
    if (!finalUrl) {
      throw new TransportError(`掘金 get_img_url 未返回有效图片链接（err_no=${urlData?.err_no ?? 'unknown'}）`);
    }

    return {
      committed: true,
      sessionKey,
      storeUri,
      url: finalUrl,
    };
  }
}

export async function uploadLocalImages(images, options) {
  const uniqueSrcs = Array.from(new Set((images || []).filter((img) => img.isLocal).map((img) => img.src)));
  if (uniqueSrcs.length === 0) return { urlMap: {}, results: [], allSucceeded: true };
  const dryRun = options.dryRun !== false;
  const adapter = options.adapter || (dryRun ? new MockImageXAdapter() : null);
  const cache = options.cache || new ImageUploadCache();
  const concurrency = Math.max(1, Math.min(3, options.concurrency ?? 2));
  const allowedRoots = Array.isArray(options.allowedRoots) && options.allowedRoots.length > 0 ? options.allowedRoots : null;
  const validateMagic = options.validateMagic !== false && (!dryRun || Boolean(allowedRoots));
  if (!adapter) throw new TransportError('未配置 ImageX 实盘上传适配器');

  const urlMap = {};
  const results = [];
  const inFlightByHash = new Map();
  let cursor = 0;

  await Promise.all(
    Array.from({ length: Math.min(concurrency, uniqueSrcs.length) }, async () => {
      while (cursor < uniqueSrcs.length) {
        if (options.signal?.aborted) throw new TransportError('图片上传已中止');
        const src = uniqueSrcs[cursor++];
        const absPath = path.resolve(options.baseDir, src);

        if (validateMagic) {
          try {
            await assertSafeImageFile(absPath, allowedRoots);
          } catch (secErr) {
            results.push({ src, status: 'failed', error: secErr?.message || String(secErr) });
            continue;
          }
        }

        let buffer;
        try {
          buffer = await fs.readFile(absPath);
        } catch {
          results.push({ src, status: 'failed', error: `无法读取本地图片：${absPath}` });
          continue;
        }
        const maxImageBytes = options.maxImageBytes ?? 20 * 1024 * 1024;
        if (buffer.length > maxImageBytes) {
          results.push({ src, status: 'failed', error: `图片体积超限（${(buffer.length / 1024 / 1024).toFixed(1)}MB > ${(maxImageBytes / 1024 / 1024).toFixed(0)}MB）` });
          continue;
        }
        const hash = computeImageFingerprint(buffer);
        const cached = dryRun ? null : await cache.get(hash);
        if (cached?.url) {
          urlMap[src] = cached.url;
          results.push({ src, status: 'cache_hit', url: cached.url, hash });
          continue;
        }
        try {
          let uploadTask = inFlightByHash.get(hash);
          const reusedInFlight = Boolean(uploadTask);
          if (!uploadTask) {
            uploadTask = (async () => {
              if (typeof options.onBeforeRequest === 'function') options.onBeforeRequest();
              const fileName = `${hash.slice(0, 12)}-${path.basename(absPath)}`;
              const uploadInfo = await adapter.applyImageUpload({ fileName, size: buffer.length, hash, signal: options.signal });
              if (typeof options.onBeforeRequest === 'function') options.onBeforeRequest();
              const uploaded = await adapter.uploadImage({ buffer, uploadInfo, fileName, signal: options.signal });
              if (!uploaded?.ok) throw new Error('Stage 2 UploadImage 未确认成功');
              if (typeof options.onBeforeRequest === 'function') options.onBeforeRequest();
              const committed = await adapter.commitImageUpload({
                sessionKey: uploadInfo.sessionKey,
                storeUri: uploadInfo.storeUri,
                signal: options.signal,
              });
              if (!committed?.committed || !committed.url) throw new Error('Stage 3 CommitImageUpload 未返回最终 URL');
              if (!dryRun) await cache.set(hash, { url: committed.url, storeUri: uploadInfo.storeUri });
              return committed.url;
            })().finally(() => {
              inFlightByHash.delete(hash);
            });
            inFlightByHash.set(hash, uploadTask);
          }
          const finalUrl = await uploadTask;
          urlMap[src] = finalUrl;
          results.push({
            src,
            status: dryRun ? 'simulated' : reusedInFlight ? 'cache_hit' : 'uploaded',
            url: finalUrl,
            hash,
          });
        } catch (err) {
          if (err instanceof AuthError) throw err;
          results.push({ src, status: 'failed', hash, error: redactSecrets(err?.message || String(err)) });
        }
      }
    })
  );

  return { urlMap, results, allSucceeded: results.every((r) => r.status !== 'failed') };
}

export function replaceImagePaths(body, urlMap) {
  let out = body;
  for (const [localSrc, remoteUrl] of Object.entries(urlMap)) {
    const escaped = localSrc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(!\\[[^\\]]*\\]\\()${escaped}((?:\\s+"[^"]*")?\\))`, 'g');
    out = out.replace(regex, (_, p1, p2) => `${p1}${remoteUrl}${p2}`);
  }
  return out;
}
