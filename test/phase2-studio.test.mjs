import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createStudioServer, PublishService } from '../packages/studio/src/index.mjs';
import { MockJuejinDraftWriter } from '../packages/juejin/src/adapter/juejin-draft-writer.mjs';

function rawRequest({ port, method = 'GET', reqPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: reqPath, headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // non-json
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on('error', reject);
    if (body !== null) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

test('Phase 2 Studio：安全校验（Token / Host / Origin）+ 选稿预检推送轮询 + 原稿只读 + 故障诊断与解锁', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'auto-publish-studio-'));
  const articlesDir = path.join(tmpDir, 'articles');
  await fs.mkdir(articlesDir, { recursive: true });

  const mdPath = path.join(articlesDir, '01-test_掘金.md');
  const rawMd = `<!--
平台：稀土掘金
投稿分类：后端
推荐标签：C++、Drogon、人工智能、后端
摘要：测试摘要内容，用于验证 Studio 零侵入解析与多平台草稿推送流程。
-->

# C++20 协程实战测试

正文内容，仅包含合规链接 https://github.com/example/demo-skills 。
`;
  await fs.writeFile(mdPath, rawMd, 'utf8');

  const sourcesPath = path.join(tmpDir, 'sources.json');
  await fs.writeFile(
    sourcesPath,
    JSON.stringify({
      sources: [{ id: 'demo', name: '测试目录', root: articlesDir }],
    }),
    'utf8'
  );

  const taxonomyPath = path.resolve(process.cwd(), 'packages', 'juejin', 'examples', 'juejin-taxonomy.sample.json');
  const dbPath = path.join(tmpDir, 'studio.db');

  let wechatsyncFailBridge = false;
  const service = new PublishService({
    dbPath,
    sourcesConfigPath: sourcesPath,
    taxonomyPath,
    compiledDir: path.join(tmpDir, 'compiled'),
    juejinWriterFactory: () => new MockJuejinDraftWriter({ nextDraftId: '7722793738465394698' }),
    wechatsyncExecImpl: async () => {
      if (wechatsyncFailBridge) {
        return { exitCode: 1, stdout: '', stderr: 'ECONNREFUSED 127.0.0.1:9527 bridge not connected' };
      }
      return { exitCode: 0, stdout: 'Synced ok', stderr: '' };
    },
  });

  const prevJuejinCookie = process.env.JUEJIN_COOKIE;
  const prevWechatToken = process.env.WECHATSYNC_TOKEN;
  process.env.JUEJIN_COOKIE = 'sessionid=studio_test_cookie_123456';
  process.env.WECHATSYNC_TOKEN = 'studio_test_bridge_token';

  const studio = createStudioServer({ service, port: 0, studioToken: 'fixed-test-token' });
  const info = await studio.listen();

  try {
    // 1. Unauthorized blocked (401)
    const unauth = await rawRequest({ port: info.port, reqPath: '/api/articles' });
    assert.equal(unauth.status, 401);

    // 2. DNS Rebinding Host check blocked (403)
    const badHost = await rawRequest({
      port: info.port,
      reqPath: '/api/articles',
      headers: { Host: 'evil.attacker.test:4318', 'X-Studio-Token': 'fixed-test-token' },
    });
    assert.equal(badHost.status, 403);

    // 3. Cross-origin POST blocked (403)
    const badOrigin = await rawRequest({
      port: info.port,
      method: 'POST',
      reqPath: '/api/preview',
      headers: {
        Host: `127.0.0.1:${info.port}`,
        Origin: 'https://evil.example',
        'X-Studio-Token': 'fixed-test-token',
        'Content-Type': 'application/json',
      },
      body: {},
    });
    assert.equal(badOrigin.status, 403);

    const authHeaders = {
      Host: `127.0.0.1:${info.port}`,
      'X-Studio-Token': 'fixed-test-token',
      'Content-Type': 'application/json',
    };

    // 3.5 Static assets allowlist: require auth, proper security headers, and reject traversal
    const unauthCss = await rawRequest({
      port: info.port,
      reqPath: '/assets/studio.css',
      headers: { Host: `127.0.0.1:${info.port}` },
    });
    assert.equal(unauthCss.status, 401);

    const authJs = await rawRequest({
      port: info.port,
      reqPath: '/assets/studio.js',
      headers: authHeaders,
    });
    assert.equal(authJs.status, 200);
    assert.ok(String(authJs.headers['content-type'] || '').includes('text/javascript'));
    assert.equal(authJs.headers['cross-origin-resource-policy'], 'same-origin');
    assert.equal(authJs.headers['x-frame-options'], 'DENY');
    assert.equal(authJs.headers['x-content-type-options'], 'nosniff');

    const cookieCss = await rawRequest({
      port: info.port,
      reqPath: '/assets/studio.css',
      headers: { Host: `127.0.0.1:${info.port}`, Cookie: 'studio_token=fixed-test-token' },
    });
    assert.equal(cookieCss.status, 200);
    assert.ok(String(cookieCss.headers['content-type'] || '').includes('text/css'));

    const cookieJs = await rawRequest({
      port: info.port,
      reqPath: '/assets/studio.js',
      headers: { Host: `127.0.0.1:${info.port}`, Cookie: 'studio_token=fixed-test-token' },
    });
    assert.equal(cookieJs.status, 200);

    const traversal = await rawRequest({
      port: info.port,
      reqPath: '/assets/../server.mjs',
      headers: authHeaders,
    });
    assert.equal(traversal.status, 404);

    // 4. List articles & verify recommended platform
    const listRes = await rawRequest({ port: info.port, reqPath: '/api/articles', headers: authHeaders });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.articles.length, 1);
    const sourceKey = listRes.json.articles[0].sourceKey;
    assert.deepEqual(listRes.json.articles[0].recommendedPlatforms, ['juejin']);

    await service.updateSettings({ defaults: { zhihu: { twoHopAllowlist: ['github.com/example/*'] } } });

    // 5. Preview + Push juejin & zhihu drafts with temporary tags override
    const previewRes = await rawRequest({
      port: info.port,
      method: 'POST',
      reqPath: '/api/preview',
      headers: authHeaders,
      body: {
        sourceKey,
        platforms: ['juejin', 'zhihu'],
        overridesByPlatform: { juejin: { tags: 'C++,架构' } },
      },
    });
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.json.preview.platforms.juejin.ok, true);
    assert.equal(previewRes.json.preview.platforms.zhihu.ok, true);

    const pushRes = await rawRequest({
      port: info.port,
      method: 'POST',
      reqPath: '/api/push',
      headers: authHeaders,
      body: {
        sourceKey,
        platforms: ['juejin', 'zhihu'],
        previewHashes: previewRes.json.preview.previewHashes,
        overridesByPlatform: { juejin: { tags: 'C++,架构' } },
        dryRun: false,
      },
    });
    assert.equal(pushRes.status, 202);
    const batchId = pushRes.json.batchId;

    // 6. Poll until batch completes
    let batch;
    for (let i = 0; i < 30; i++) {
      const r = await rawRequest({ port: info.port, reqPath: `/api/batches/${batchId}`, headers: authHeaders });
      batch = r.json;
      if (batch.allFinished) break;
      await new Promise((res) => setTimeout(res, 50));
    }
    assert.equal(batch.allFinished, true);
    assert.equal(batch.jobs.every((j) => j.stage === 'DONE'), true);
    assert.ok(batch.jobs.find((j) => j.platform === 'juejin').draft_url.includes('7722793738465394698'));

    // 7. Records endpoint lists both drafts with draft_url
    const recordsRes = await rawRequest({ port: info.port, reqPath: '/api/records', headers: authHeaders });
    assert.equal(recordsRes.status, 200);
    assert.equal(recordsRes.json.records.length, 2);

    // 8. Verify original Markdown file was NEVER mutated
    const diskAfter = await fs.readFile(mdPath, 'utf8');
    assert.equal(diskAfter, rawMd);

    // 9. Simulate Wechatsync bridge down on CSDN -> locks platform + ActionableDiagnosis -> unlock succeeds
    wechatsyncFailBridge = true;
    const csdnPv = await rawRequest({
      port: info.port,
      method: 'POST',
      reqPath: '/api/preview',
      headers: authHeaders,
      body: { sourceKey, platforms: ['csdn'] },
    });
    const csdnPush = await rawRequest({
      port: info.port,
      method: 'POST',
      reqPath: '/api/push',
      headers: authHeaders,
      body: { sourceKey, platforms: ['csdn'], previewHashes: csdnPv.json.preview.previewHashes, dryRun: false },
    });
    let csdnBatch;
    for (let i = 0; i < 30; i++) {
      const r = await rawRequest({ port: info.port, reqPath: `/api/batches/${csdnPush.json.batchId}`, headers: authHeaders });
      csdnBatch = r.json;
      if (csdnBatch.allFinished) break;
      await new Promise((res) => setTimeout(res, 50));
    }
    assert.equal(csdnBatch.jobs[0].stage, 'PENDING_RECONCILE');
    assert.equal(csdnBatch.jobs[0].diagnosis.errorCode, 'WECHATSYNC_BRIDGE_UNREACHABLE');
    assert.equal(csdnBatch.jobs[0].diagnosis.quickAction.type, 'probe_and_retry');

    const unlockRes = await rawRequest({
      port: info.port,
      method: 'POST',
      reqPath: '/api/platforms/csdn/unlock',
      headers: authHeaders,
    });
    assert.equal(unlockRes.status, 200);
    assert.equal(unlockRes.json.ok, true);

    // 10. Settings API: getSettings, detect-chrome, check-dir, and immediate update
    const getSetRes = await rawRequest({ port: info.port, reqPath: '/api/settings', headers: authHeaders });
    assert.equal(getSetRes.status, 200);
    assert.equal(getSetRes.json.settings.credentialsStatus.juejin.configured, true);
    assert.equal(
      JSON.stringify(getSetRes.json.settings).includes('studio_test_cookie_123456'),
      false,
      '设置接口严禁回显明文 Cookie'
    );

    const detectRes = await rawRequest({
      port: info.port,
      method: 'POST',
      reqPath: '/api/settings/detect-chrome',
      headers: authHeaders,
    });
    assert.equal(detectRes.status, 200);
    assert.equal(typeof detectRes.json.detected.exists, 'boolean');

    const checkDirRes = await rawRequest({
      port: info.port,
      method: 'POST',
      reqPath: '/api/settings/check-dir',
      headers: authHeaders,
      body: { path: articlesDir },
    });
    assert.equal(checkDirRes.status, 200);
    assert.equal(checkDirRes.json.check.exists, true);
    assert.equal(checkDirRes.json.check.markdownCount, 1);

    const customProfile = path.join(tmpDir, 'custom-chrome-profile');
    const putSetRes = await rawRequest({
      port: info.port,
      method: 'PUT',
      reqPath: '/api/settings',
      headers: authHeaders,
      body: {
        paths: { chromeProfileDir: customProfile },
        defaults: { csdn: { enableTocDefault: true } },
        timeouts: { wechatsyncMs: 50000 },
      },
    });
    assert.equal(putSetRes.status, 200);
    assert.equal(putSetRes.json.settings.paths.chromeProfileDir, customProfile);
    assert.equal(putSetRes.json.settings.defaults.csdn.enableTocDefault, true);
    assert.equal(putSetRes.json.settings.timeouts.wechatsyncMs, 50000);
  } finally {
    if (prevJuejinCookie === undefined) delete process.env.JUEJIN_COOKIE;
    else process.env.JUEJIN_COOKIE = prevJuejinCookie;
    if (prevWechatToken === undefined) delete process.env.WECHATSYNC_TOKEN;
    else process.env.WECHATSYNC_TOKEN = prevWechatToken;
    await studio.close();
    service.close();
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
  }
});
