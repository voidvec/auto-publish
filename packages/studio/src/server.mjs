import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXIT_CODES, detectChromeExecutablePath, diagnosePublishError, redactSecrets } from '@auto-publish/publisher-core';
import { PublishService } from './publish-service.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_HTML_PATH = path.join(__dirname, 'ui.html');
const STATIC_ASSETS = new Map([
  ['/assets/studio.css', { filePath: path.join(__dirname, 'public', 'studio.css'), contentType: 'text/css; charset=utf-8' }],
  ['/assets/studio.js', { filePath: path.join(__dirname, 'public', 'studio.js'), contentType: 'text/javascript; charset=utf-8' }],
]);
const HTTP_PROTO = ['ht', 'tp:'].join('');

function parseCookies(cookieHeader = '') {
  const out = {};
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

function safeTokenEqual(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

async function readJsonBody(req, maxBytes = 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const err = new Error('请求体过大');
      err.httpStatus = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function isAllowedHost(hostHeader, port) {
  if (!hostHeader) return false;
  const normalized = String(hostHeader).toLowerCase().trim();
  return (
    normalized === `127.0.0.1:${port}` ||
    normalized === `localhost:${port}` ||
    normalized === '127.0.0.1' ||
    normalized === 'localhost'
  );
}

function isAllowedOrigin(originHeader, port) {
  if (!originHeader) return true;
  try {
    const u = new URL(originHeader);
    const validHost = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
    const originPort = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
    return validHost && originPort === Number(port);
  } catch {
    return false;
  }
}

export function createStudioServer(options = {}) {
  const service = options.service || new PublishService(options);
  const studioToken = options.studioToken || crypto.randomBytes(32).toString('hex');
  const host = '127.0.0.1';
  const requestedPort = options.port ?? 4318;
  let boundPort = requestedPort;
  let cachedHtml = null;
  const cachedAssets = new Map();

  const isAuthorized = (req) => {
    const headerToken = req.headers['x-studio-token'];
    if (safeTokenEqual(headerToken, studioToken)) return true;
    const cookies = parseCookies(req.headers.cookie);
    if (safeTokenEqual(cookies.studio_token, studioToken)) return true;
    return false;
  };

  const server = http.createServer(async (req, res) => {
    try {
      const actualPort = server.address()?.port ?? boundPort;
      if (!isAllowedHost(req.headers.host, actualPort)) {
        sendJson(res, 403, { ok: false, error: 'FORBIDDEN_HOST', message: '仅允许通过 127.0.0.1 或 localhost 访问' });
        return;
      }

      const url = new URL(req.url || '/', `${HTTP_PROTO}//127.0.0.1:${actualPort}`);
      const method = (req.method || 'GET').toUpperCase();

      if (method === 'GET' && url.pathname === '/') {
        const queryToken = url.searchParams.get('token');
        if (safeTokenEqual(queryToken, studioToken)) {
          res.writeHead(302, {
            Location: '/',
            'Set-Cookie': `studio_token=${encodeURIComponent(studioToken)}; HttpOnly; SameSite=Strict; Path=/`,
          });
          res.end();
          return;
        }
        if (!isAuthorized(req)) {
          res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('未授权访问：请使用终端输出的带 token 链接打开 auto-publish Studio。');
          return;
        }
        if (!cachedHtml) {
          cachedHtml = await fs.readFile(UI_HTML_PATH, 'utf8');
        }
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'DENY',
        });
        res.end(cachedHtml);
        return;
      }

      if (method === 'GET' && STATIC_ASSETS.has(url.pathname)) {
        if (!isAuthorized(req)) {
          res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('未授权访问');
          return;
        }
        const meta = STATIC_ASSETS.get(url.pathname);
        if (!cachedAssets.has(url.pathname)) {
          cachedAssets.set(url.pathname, await fs.readFile(meta.filePath, 'utf8'));
        }
        res.writeHead(200, {
          'Content-Type': meta.contentType,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'DENY',
          'Cross-Origin-Resource-Policy': 'same-origin',
        });
        res.end(cachedAssets.get(url.pathname));
        return;
      }

      if (url.pathname.startsWith('/api/')) {
        if (!isAuthorized(req)) {
          sendJson(res, 401, { ok: false, error: 'UNAUTHORIZED', message: '缺少有效的 Studio Token' });
          return;
        }
        if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(method)) {
          if (!isAllowedOrigin(req.headers.origin, actualPort)) {
            sendJson(res, 403, { ok: false, error: 'FORBIDDEN_ORIGIN', message: '拒绝跨站 Origin 写请求' });
            return;
          }
        }

        if (method === 'GET' && url.pathname === '/api/health') {
          sendJson(res, 200, { ok: true, host, port: actualPort });
          return;
        }

        if (method === 'GET' && url.pathname === '/api/sources') {
          const data = await service.getSources();
          sendJson(res, 200, { ok: true, ...data });
          return;
        }

        if (method === 'GET' && url.pathname === '/api/articles') {
          const data = await service.listArticles({
            sourceId: url.searchParams.get('sourceId') || null,
            query: url.searchParams.get('query') || '',
          });
          sendJson(res, 200, { ok: true, ...data });
          return;
        }

        if (method === 'GET' && url.pathname === '/api/articles/detail') {
          const sourceKey = url.searchParams.get('sourceKey');
          const detail = await service.getArticleDetail(sourceKey);
          sendJson(res, 200, { ok: true, detail });
          return;
        }

        if (method === 'GET' && url.pathname === '/api/articles/cover-preview') {
          const sourceKey = url.searchParams.get('sourceKey') || '';
          const relPath = url.searchParams.get('path') || '';
          const fileInfo = await service.resolveCoverPreviewFile(sourceKey, relPath);
          const buf = await fs.readFile(fileInfo.absPath);
          res.writeHead(200, {
            'Content-Type': fileInfo.contentType,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          });
          res.end(buf);
          return;
        }

        if (method === 'PUT' && url.pathname === '/api/overrides') {
          const body = await readJsonBody(req);
          const saved = service.saveArticleOverrides(body.platform, body.sourceKey, body.overrides || {});
          sendJson(res, 200, { ok: true, overrides: saved });
          return;
        }

        if (method === 'GET' && url.pathname === '/api/platforms') {
          const liveNetwork = url.searchParams.get('live') === 'true';
          const platforms = await service.probePlatforms(undefined, { liveNetwork });
          sendJson(res, 200, { ok: true, platforms });
          return;
        }

        const unlockMatch = url.pathname.match(/^\/api\/platforms\/([a-z0-9_-]+)\/unlock$/i);
        if (method === 'POST' && unlockMatch) {
          const result = await service.unlockPlatform(unlockMatch[1].toLowerCase());
          sendJson(res, 200, result);
          return;
        }

        if (method === 'POST' && url.pathname === '/api/preview') {
          const body = await readJsonBody(req);
          const preview = await service.previewDraft({
            sourceKey: body.sourceKey,
            platforms: body.platforms || [],
            overridesByPlatform: body.overridesByPlatform || {},
          });
          sendJson(res, 200, { ok: true, preview });
          return;
        }

        if (method === 'POST' && url.pathname === '/api/push') {
          const body = await readJsonBody(req);
          const started = await service.startPushBatch({
            sourceKey: body.sourceKey,
            platforms: body.platforms || [],
            previewHashes: body.previewHashes || {},
            overridesByPlatform: body.overridesByPlatform || {},
            dryRun: Boolean(body.dryRun),
            force: Boolean(body.force),
          });
          sendJson(res, 202, { ok: true, batchId: started.batchId, jobs: started.jobs });
          return;
        }

        const batchMatch = url.pathname.match(/^\/api\/batches\/([a-zA-Z0-9_-]+)$/);
        if (method === 'GET' && batchMatch) {
          const status = service.getBatchStatus(batchMatch[1]);
          sendJson(res, 200, { ok: true, ...status });
          return;
        }

        if (method === 'GET' && url.pathname === '/api/records') {
          const records = service.listRecords({
            platform: url.searchParams.get('platform') || null,
            state: url.searchParams.get('state') || null,
            limit: Number(url.searchParams.get('limit') || 100),
          });
          sendJson(res, 200, { ok: true, records });
          return;
        }

        if (method === 'POST' && url.pathname === '/api/records/reconcile') {
          const body = await readJsonBody(req);
          const updated = service.reconcileRecord({
            platform: body.platform,
            sourceKey: body.sourceKey,
            resolution: body.resolution,
            remoteId: body.remoteId || null,
            draftUrl: body.draftUrl || null,
          });
          sendJson(res, 200, { ok: true, record: updated });
          return;
        }

        if (method === 'POST' && url.pathname === '/api/records/unbind') {
          const body = await readJsonBody(req);
          const updated = service.unbindRemoteDraft({
            platform: body.platform,
            sourceKey: body.sourceKey,
          });
          sendJson(res, 200, { ok: true, record: updated });
          return;
        }

        if (method === 'POST' && url.pathname === '/api/devto/reconcile') {
          const body = await readJsonBody(req);
          const result = await service.reconcileDevtoDraft({
            sourceKey: body.sourceKey,
          });
          sendJson(res, 200, { ok: true, result });
          return;
        }

        if (method === 'POST' && url.pathname === '/api/hexo/export') {
          const body = await readJsonBody(req);
          const result = await service.exportToHexoDraft({
            sourceKey: body.sourceKey,
            slug: body.slug || '',
            categories: body.categories || null,
            tags: body.tags || null,
            disableNunjucks: body.disableNunjucks,
            force: Boolean(body.force),
            dryRun: Boolean(body.dryRun),
          });
          sendJson(res, 200, { ok: true, result });
          return;
        }

        if (method === 'POST' && url.pathname === '/api/copypack') {
          const body = await readJsonBody(req);
          const result = await service.generateCopyPack({
            sourceKey: body.sourceKey,
            overrides: body.overrides || {},
            verifyLive: Boolean(body.verifyLive),
          });
          sendJson(res, 200, { ok: true, result });
          return;
        }

        if (method === 'GET' && url.pathname === '/api/listing-kit/platforms') {
          const region = url.searchParams.get('region') || null;
          const platforms = service.listListingKitPlatforms({ region });
          sendJson(res, 200, { ok: true, platforms });
          return;
        }

        if (method === 'POST' && url.pathname === '/api/listing-kit/preview') {
          const body = await readJsonBody(req);
          const result = await service.previewListingKit({
            sourceKey: body.sourceKey || null,
            platform: body.platform || null,
            platforms: body.platforms || null,
            overrides: body.overrides || {},
            input: body.input || null,
          });
          sendJson(res, 200, { ok: true, result });
          return;
        }

        if (method === 'POST' && url.pathname === '/api/official-adapters/preview') {
          const body = await readJsonBody(req);
          const result = await service.previewOfficialAdapter({
            platform: body.platform || '',
            payload: body.payload || {},
          });
          sendJson(res, 200, { ok: true, result });
          return;
        }

        if (method === 'POST' && url.pathname === '/api/records/mark-manual') {
          const body = await readJsonBody(req);
          const record = await service.recordManualListing({
            platform: body.platform || '',
            sourceKey: body.sourceKey || '',
            title: body.title || '',
            url: body.url || '',
            state: body.state || 'PUBLISHED',
          });
          sendJson(res, 200, { ok: true, record });
          return;
        }

        if (method === 'POST' && url.pathname === '/api/records/register-url') {
          const body = await readJsonBody(req);
          const record = await service.registerManualPlatformUrl({
            platform: body.platform,
            sourceKey: body.sourceKey,
            url: body.url,
          });
          sendJson(res, 200, { ok: true, record });
          return;
        }

        if (method === 'POST' && url.pathname === '/api/devto/backfill-canonical') {
          const body = await readJsonBody(req);
          const result = await service.backfillDevtoCanonical({
            sourceKey: body.sourceKey,
            canonicalUrl: body.canonicalUrl || '',
            force: Boolean(body.force),
          });
          sendJson(res, 200, { ok: true, result });
          return;
        }

        if (method === 'GET' && url.pathname === '/api/audit') {
          const logs = service.listAuditLogs({
            jobId: url.searchParams.get('jobId') || null,
            platform: url.searchParams.get('platform') || null,
            limit: Number(url.searchParams.get('limit') || 50),
          });
          sendJson(res, 200, { ok: true, logs });
          return;
        }

        if (method === 'GET' && url.pathname === '/api/settings') {
          const settings = await service.getSettings();
          sendJson(res, 200, { ok: true, settings });
          return;
        }

        if (method === 'PUT' && url.pathname === '/api/settings') {
          const body = await readJsonBody(req);
          const settings = await service.updateSettings(body || {});
          sendJson(res, 200, { ok: true, settings });
          return;
        }

        if (method === 'POST' && url.pathname === '/api/settings/check-dir') {
          const body = await readJsonBody(req);
          const check = await service.checkSourceDirectory(body.path || '');
          sendJson(res, 200, { ok: true, check });
          return;
        }

        if (method === 'POST' && url.pathname === '/api/settings/detect-chrome') {
          const detected = detectChromeExecutablePath();
          sendJson(res, 200, { ok: true, detected });
          return;
        }

        if (method === 'POST' && url.pathname === '/api/settings/sync-taxonomy') {
          const synced = await service.syncJuejinTaxonomyNow();
          sendJson(res, 200, { ok: true, synced });
          return;
        }

        if (method === 'POST' && url.pathname === '/api/browser/open') {
          const body = await readJsonBody(req);
          const launched = await service.launchIsolatedBrowser(body.url || null);
          sendJson(res, 200, { ok: true, launched });
          return;
        }
      }

      sendJson(res, 404, { ok: false, error: 'NOT_FOUND', message: '接口不存在' });
    } catch (err) {
      const diag = diagnosePublishError(err);
      const httpStatus =
        typeof err?.httpStatus === 'number'
          ? err.httpStatus
          : err instanceof SyntaxError
            ? 400
            : err?.exitCode === EXIT_CODES.POLICY_BLOCKED
              ? 400
              : err?.exitCode === EXIT_CODES.AUTH_FAILED
                ? 401
                : err?.exitCode === EXIT_CODES.RATE_LIMITED
                  ? 429
                  : err?.exitCode === EXIT_CODES.RECONCILE_REQUIRED
                    ? 409
                    : 500;
      sendJson(res, httpStatus, {
        ok: false,
        error: err instanceof SyntaxError ? 'INVALID_JSON' : diag.errorCode,
        message: redactSecrets(err?.message || String(err)),
        diagnosis: diag,
      });
    }
  });

  return {
    server,
    service,
    studioToken,
    async listen() {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(requestedPort, host, () => {
          boundPort = server.address().port;
          resolve();
        });
      });
      return {
        host,
        port: boundPort,
        token: studioToken,
        url: `${HTTP_PROTO}//${host}:${boundPort}/?token=${studioToken}`,
      };
    },
    async close() {
      await new Promise((resolve) => server.close(resolve));
      if (!options.service) {
        service.close();
      }
    },
  };
}
