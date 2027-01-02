import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createStudioServer, PublishService, inferRecommendedPlatforms } from '../packages/studio/src/index.mjs';
import { normalizeDevtoTags } from '../packages/devto/src/policy.mjs';
import { WechatDraftAdapter } from '../packages/wechat-adapter/src/index.mjs';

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

test('Bug 1.3: Dev.to policies/devto.json 支持常见中文技术标签映射（如 高并发/后端/架构）', async () => {
  const policyPath = path.resolve(process.cwd(), 'policies', 'devto.json');
  const policy = JSON.parse(await fs.readFile(policyPath, 'utf8'));
  const res = normalizeDevtoTags(['高并发', '后端', '架构', '人工智能'], policy);
  const errors = (res.issues || []).filter((i) => i.level === 'ERROR');
  assert.equal(errors.length, 0);
  assert.deepEqual(res.tags, ['concurrency', 'backend', 'architecture', 'ai']);
});

test('Bug 1.4: _blog.md 命名后缀识别为 hexo 而非 juejin', () => {
  assert.deepEqual(inferRecommendedPlatforms('01-drogon-intro_blog.md', 'articles/01-drogon-intro_blog.md'), ['hexo']);
  assert.deepEqual(inferRecommendedPlatforms('02-post_blog.md', '02-post_blog.md'), ['hexo']);
  assert.deepEqual(inferRecommendedPlatforms('03-post_掘金.md', '03-post_掘金.md'), ['juejin']);
});

test('Bug 1.2: WechatDraftAdapter api 模式未解析出 media_id 时抛出 ReconcileRequiredError (exitCode=5)', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pk-wx-mediaid-'));
  const skillDir = path.join(tmpDir, 'skill');
  await fs.mkdir(path.join(skillDir, 'scripts'), { recursive: true });
  await fs.writeFile(path.join(skillDir, 'scripts', 'wechat-api.ts'), '// mock', 'utf8');
  const mdPath = path.join(tmpDir, 'post.md');
  await fs.writeFile(mdPath, '# 标题\n\n正文内容', 'utf8');

  try {
    const adapter = new WechatDraftAdapter({
      method: 'api',
      skillDir,
    });
    await assert.rejects(
      () =>
        adapter.pushDraft({
          markdownPath: mdPath,
          title: '重复标题测试',
          dryRun: false,
          execImpl: async () => ({ stdout: 'Draft submitted without id', stderr: '' }),
        }),
      (err) => {
        assert.equal(err.code, 'WECHAT_MISSING_MEDIA_ID');
        assert.equal(err.exitCode, 5);
        return true;
      }
    );

    // 报错信息中必须剥离超长 "Command failed: ..." 命令行前缀，保留真实 stderr 错误原因
    const longCmd = `Command failed: ${'x'.repeat(420)}\nError: actual wechat api failure reason`;
    await assert.rejects(
      () =>
        adapter.pushDraft({
          markdownPath: mdPath,
          title: '报错透出测试',
          dryRun: false,
          execImpl: async () => {
            const e = new Error(longCmd);
            e.stderr = 'Error: cover image missing or invalid media_id';
            throw e;
          },
        }),
      (err) => {
        assert.equal(err.code, 'WECHAT_PUSH_FAILED');
        assert.ok(err.message.includes('cover image missing or invalid media_id'), '应保留真实 stderr 而非只剩 Command failed 命令行');
        assert.equal(err.message.includes('Command failed:'), false, '不应被超长 Command failed 命令行占满报错');
        return true;
      }
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Bug 1.1 + Bug 2 + Bug 3 + 全形态 Studio API: 失效 taxonomyPath 自动回退、预检错误入日志、官方 API 骨架预览、手动台账登记', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pk-studio-v22-'));
  const articlesDir = path.join(tmpDir, 'articles');
  await fs.mkdir(articlesDir, { recursive: true });

  // 故意写一篇缺少必填分类的掘金文章，触发预检失败
  const badMdPath = path.join(articlesDir, '01-bad_掘金.md');
  await fs.writeFile(badMdPath, '# 缺少分类和标签的测试文章\n\n正文内容。', 'utf8');

  const sourcesPath = path.join(tmpDir, 'sources.json');
  await fs.writeFile(
    sourcesPath,
    JSON.stringify({ sources: [{ id: 'demo', name: '测试目录', root: articlesDir }] }),
    'utf8'
  );

  const validTaxonomyPath = path.resolve(process.cwd(), 'packages', 'juejin', 'examples', 'juejin-taxonomy.sample.json');
  const dbPath = path.join(tmpDir, 'studio.db');

  const service = new PublishService({
    dbPath,
    sourcesConfigPath: sourcesPath,
    taxonomyPath: validTaxonomyPath,
    compiledDir: path.join(tmpDir, 'compiled'),
  });

  const token = 'fixed-v22-test-token';
  const studio = createStudioServer({ service, port: 0, studioToken: token });
  const { port } = await studio.listen();
  const authHeaders = {
    Host: `127.0.0.1:${port}`,
    'X-Studio-Token': token,
    'Content-Type': 'application/json',
  };
  const getHeaders = { Host: `127.0.0.1:${port}`, 'X-Studio-Token': token };

  try {
    // 1. 模拟旧仓库迁移后 SQLite 里残留不存在的 taxonomyPath
    const stalePath = path.join(tmpDir, 'nonexistent-old-repo', '.cache', 'juejin-taxonomy.json');
    service.store.setSetting('paths', { taxonomyPath: stalePath });
    const settingsRes = await rawRequest({
      port,
      method: 'GET',
      reqPath: '/api/settings',
      headers: getHeaders,
    });
    assert.equal(settingsRes.status, 200);
    assert.equal(settingsRes.json.settings.paths.taxonomyPath, validTaxonomyPath);
    assert.equal(settingsRes.json.settings.paths.taxonomyMigratedFrom, stalePath);

    // 2. 预检失败必须写入 audit_logs (PRECHECK_FAILED)
    const listRes = await rawRequest({
      port,
      method: 'GET',
      reqPath: '/api/articles',
      headers: getHeaders,
    });
    assert.equal(listRes.status, 200);
    const sourceKey = listRes.json.articles[0].sourceKey;

    const previewRes = await rawRequest({
      port,
      method: 'POST',
      reqPath: '/api/preview',
      headers: authHeaders,
      body: { sourceKey, platforms: ['juejin'] },
    });
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.json.preview.platforms.juejin.ok, false);

    const auditAfterPreview = await rawRequest({
      port,
      method: 'GET',
      reqPath: '/api/audit?platform=juejin&limit=20',
      headers: getHeaders,
    });
    assert.equal(auditAfterPreview.status, 200);
    const precheckLog = auditAfterPreview.json.logs.find((l) => l.stage === 'PRECHECK_FAILED' && l.platform === 'juejin');
    assert.ok(precheckLog, '预检失败应写入 audit_logs 且 stage 为 PRECHECK_FAILED');
    assert.notEqual(precheckLog.exit_code, 0);

    // 3. 官方 API 骨架 Dry-Run 预览接口（YouTube / Creem / Gumroad / Leanpub）
    const ytRes = await rawRequest({
      port,
      method: 'POST',
      reqPath: '/api/official-adapters/preview',
      headers: authHeaders,
      body: {
        platform: 'youtube',
        payload: { title: 'Drogon C++20 Tutorial Ep.1', description: 'Lesson 1', fileBytes: 1024000, tags: ['cpp', 'drogon'] },
      },
    });
    assert.equal(ytRes.status, 200);
    assert.equal(ytRes.json.result.dryRun, true);
    assert.equal(ytRes.json.result.platform, 'youtube');

    const creemRes = await rawRequest({
      port,
      method: 'POST',
      reqPath: '/api/official-adapters/preview',
      headers: authHeaders,
      body: {
        platform: 'creem',
        payload: {
          product: { name: 'C++ Backend Guide', productType: 'file' },
          files: [{ filename: 'guide.pdf', content: 'sample-pdf-bytes' }],
        },
      },
    });
    assert.equal(creemRes.status, 200);
    assert.equal(creemRes.json.result.dryRun, true);

    const leanpubRes = await rawRequest({
      port,
      method: 'POST',
      reqPath: '/api/official-adapters/preview',
      headers: authHeaders,
      body: {
        platform: 'leanpub',
        payload: { slug: 'cpp-backend-guide', action: 'preview', hasPaidAuthorPlan: true },
      },
    });
    assert.equal(leanpubRes.status, 200);
    assert.equal(leanpubRes.json.result.dryRun, true);

    // 4. 手动发版台账登记（覆盖全形态 21 平台，如 bilibili / mianbaoduo）
    const markRes = await rawRequest({
      port,
      method: 'POST',
      reqPath: '/api/records/mark-manual',
      headers: authHeaders,
      body: { platform: 'bilibili', title: '第 1 课视频发布', state: 'PUBLISHED' },
    });
    assert.equal(markRes.status, 200);
    assert.equal(markRes.json.record.platform, 'bilibili');
    assert.equal(markRes.json.record.state, 'PUBLISHED');

    const recListRes = await rawRequest({
      port,
      method: 'GET',
      reqPath: '/api/records?platform=bilibili',
      headers: getHeaders,
    });
    assert.equal(recListRes.status, 200);
    assert.equal(recListRes.json.records.length, 1);
    assert.equal(recListRes.json.records[0].title, '第 1 课视频发布');

    // 5. 校验 ui.html 已升级为 6 Tab 全形态中心 + 4 分区设置与抽屉，且无动态 onclick
    const uiRes = await rawRequest({
      port,
      method: 'GET',
      reqPath: '/',
      headers: getHeaders,
    });
    assert.equal(uiRes.status, 200);
    for (const tabId of ['tab-publish', 'tab-video-social', 'tab-products', 'tab-records', 'tab-logs', 'tab-settings']) {
      assert.ok(uiRes.text.includes(`id="${tabId}"`), `ui.html 应包含 ${tabId}`);
    }
    for (const setId of ['settings-sec-channels', 'settings-sec-creator', 'settings-sec-sources', 'settings-sec-system', 'channel-drawer']) {
      assert.ok(uiRes.text.includes(`id="${setId}"`), `ui.html 设置页应包含 ${setId}`);
    }
    assert.equal(/onclick\s*=/i.test(uiRes.text), false, 'ui.html 不得包含内联 onclick');

    // 6. 设置页重构零回退实证：局部保存隔离 + 新增 creator/commerce 持久化 + 4 个官方 API 只读脱敏体检
    const prevEnv = {
      YOUTUBE_ACCESS_TOKEN: process.env.YOUTUBE_ACCESS_TOKEN,
      CREEM_API_KEY: process.env.CREEM_API_KEY,
      GUMROAD_ACCESS_TOKEN: process.env.GUMROAD_ACCESS_TOKEN,
      LEANPUB_API_KEY: process.env.LEANPUB_API_KEY,
    };
    const mockSecret = 'pk_test_demo_secret_998877';
    process.env.YOUTUBE_ACCESS_TOKEN = mockSecret;
    process.env.CREEM_API_KEY = mockSecret;
    process.env.GUMROAD_ACCESS_TOKEN = mockSecret;
    process.env.LEANPUB_API_KEY = mockSecret;
    try {
      // 先写入掘金和超时基线，再只局部 patch creator & commerce，验证互不覆盖
      const basePut = await rawRequest({
        port,
        method: 'PUT',
        reqPath: '/api/settings',
        headers: authHeaders,
        body: {
          defaults: { juejin: { defaultCategory: '后端', defaultTags: ['C++', '架构'] } },
          timeouts: { probeMs: 6500 },
        },
      });
      assert.equal(basePut.status, 200);

      const scopedPut = await rawRequest({
        port,
        method: 'PUT',
        reqPath: '/api/settings',
        headers: authHeaders,
        body: {
          defaults: {
            creator: { defaultAuthor: 'PressKit Author', defaultAiDisclosure: 'assisted' },
            commerce: { defaultCurrency: 'CNY', defaultBillingType: 'recurring' },
          },
        },
      });
      assert.equal(scopedPut.status, 200);
      const after = scopedPut.json.settings;
      // 验证既有配置零回退（掘金、超时、源目录全部完好）
      assert.equal(after.defaults.juejin.defaultCategory, '后端');
      assert.deepEqual(after.defaults.juejin.defaultTags, ['C++', '架构']);
      assert.equal(after.timeouts.probeMs, 6500);
      assert.equal(after.sources.length, 1);
      // 验证新增持久化字段生效
      assert.equal(after.defaults.creator.defaultAuthor, 'PressKit Author');
      assert.equal(after.defaults.creator.defaultAiDisclosure, 'assisted');
      assert.equal(after.defaults.commerce.defaultCurrency, 'CNY');
      assert.equal(after.defaults.commerce.defaultBillingType, 'recurring');
      // 验证 4 个官方 API 凭据只读脱敏体检（绝不暴露明文且不入库）
      for (const k of ['youtube', 'creem', 'gumroad', 'leanpub']) {
        assert.equal(after.credentialsStatus[k].configured, true, `${k} 应识别为已配置`);
        assert.ok(after.credentialsStatus[k].preview && !after.credentialsStatus[k].preview.includes('demo_secret'), `${k} 预览必须脱敏`);
      }
      const rawSettingsBlob = JSON.stringify(service.store.getAllSettings());
      assert.equal(rawSettingsBlob.includes(mockSecret), false, 'SQLite 中绝不能落盘任何明文密钥');
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }

    // 7. 跨重启回读验证：重新实例化 PublishService 读取同一 SQLite DB
    const reopened = new PublishService({
      dbPath,
      sourcesConfigPath: sourcesPath,
      taxonomyPath: validTaxonomyPath,
      compiledDir: path.join(tmpDir, 'compiled'),
    });
    try {
      const persisted = await reopened.getSettings();
      assert.equal(persisted.defaults.creator.defaultAuthor, 'PressKit Author');
      assert.equal(persisted.defaults.commerce.defaultCurrency, 'CNY');
      assert.equal(persisted.defaults.commerce.defaultBillingType, 'recurring');
      assert.equal(persisted.defaults.juejin.defaultCategory, '后端');
    } finally {
      reopened.close();
    }
  } finally {
    await studio.close();
    service.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
