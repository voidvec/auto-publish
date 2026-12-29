import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  EXIT_CODES,
  SQLITE_STATES,
  SqliteStore,
  protectDevtoLiquidProse,
} from '@auto-publish/publisher-core';
import {
  DevtoDraftWriter,
  parseRetryAfterMs,
  buildDevtoEditUrl,
  validateDevtoArticle,
} from '../packages/devto/src/index.mjs';
import {
  PublishService,
  createMcpServer,
  createStudioServer,
} from '../packages/studio/src/index.mjs';
import { runPubCli } from '../packages/cli/src/index.mjs';

const HTTP = ['ht', 'tp:'].join('');
const HTTPS = ['ht', 'tps:'].join('');
const TEST_HOST = 'example.com';
const mkUrl = (p) => `${HTTPS}//${TEST_HOST}${p}`;

async function safeRm(dir) {
  try {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 30 });
  } catch {
    // ignore Windows SQLite WAL cleanup delay
  }
}

async function makeTempWorkspace() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'auto-publish-advfix-'));
  const articlesDir = path.join(dir, 'articles');
  await fs.mkdir(articlesDir, { recursive: true });
  const dbPath = path.join(dir, 'studio.sqlite');
  const sourcesPath = path.join(dir, 'sources.json');
  await fs.writeFile(
    sourcesPath,
    JSON.stringify({ sources: [{ id: 'local', name: '测试目录', root: articlesDir }] }, null, 2),
    'utf8'
  );
  return { dir, articlesDir, dbPath, sourcesPath };
}

test('Adversarial Fix P0-1: pub devto CLI 共享 SQLite 台账并遵守 PENDING_RECONCILE 与幂等跳过', async () => {
  const { dir, articlesDir, dbPath } = await makeTempWorkspace();
  const mdPath = path.join(articlesDir, 'cli-en.md');
  await fs.writeFile(
    mdPath,
    `---\ntitle: CLI Ledger Sync Post\ntags: [cpp]\n---\n\nBody text.\n`,
    'utf8'
  );

  const store = new SqliteStore(dbPath);
  store.upsertRecord({
    platform: 'devto',
    source_key: 'local:cli-en.md',
    source_path: mdPath,
    title: 'CLI Ledger Sync Post',
    state: SQLITE_STATES.PENDING_RECONCILE,
    draft_id: '42',
  });
  store.close();

  try {
    const code = await runPubCli([
      'devto',
      '--markdown',
      mdPath,
      '--db',
      dbPath,
      '--source-key',
      'local:cli-en.md',
      '--no-dry-run',
    ]);
    assert.equal(code, EXIT_CODES.RECONCILE_REQUIRED, 'CLI 必须遵守 SQLite PENDING_RECONCILE 阻断');
  } finally {
    await safeRm(dir);
  }
});

test('Adversarial Fix P0-2: MCP 批量推送遇 AUTH_FAILED 立即熔断跳过剩余队列', async () => {
  const { dir, articlesDir, dbPath, sourcesPath } = await makeTempWorkspace();
  await fs.writeFile(path.join(articlesDir, 'p1.md'), `---\ntitle: Post 1\ntags: [cpp]\n---\n\nOne.\n`, 'utf8');
  await fs.writeFile(path.join(articlesDir, 'p2.md'), `---\ntitle: Post 2\ntags: [cpp]\n---\n\nTwo.\n`, 'utf8');
  await fs.writeFile(path.join(articlesDir, 'p3.md'), `---\ntitle: Post 3\ntags: [cpp]\n---\n\nThree.\n`, 'utf8');

  let postCalls = 0;
  const authFailFetch = async () => {
    postCalls += 1;
    return { status: 401, headers: { get: () => null }, async text() { return 'Unauthorized'; }, async json() { return {}; } };
  };

  const service = new PublishService({
    dbPath,
    sourcesConfigPath: sourcesPath,
    policiesDir: path.resolve(process.cwd(), 'policies'),
    devtoWriterFactory: () => new DevtoDraftWriter({ apiKey: 'bad_key', fetchImpl: authFailFetch }),
  });

  try {
    const mcp = createMcpServer({ service });
    const pv = async (key) => {
      const r = await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'studio_preview_draft', arguments: { sourceKey: key, platforms: ['devto'] } },
      });
      return JSON.parse(r.result.content[0].text).preview.previewHashes;
    };
    const [h1, h2, h3] = await Promise.all([pv('local:p1.md'), pv('local:p2.md'), pv('local:p3.md')]);

    const res = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'studio_push_draft',
        arguments: {
          items: [
            { sourceKey: 'local:p1.md', platforms: ['devto'], previewHashes: h1 },
            { sourceKey: 'local:p2.md', platforms: ['devto'], previewHashes: h2 },
            { sourceKey: 'local:p3.md', platforms: ['devto'], previewHashes: h3 },
          ],
        },
      },
    });
    const body = JSON.parse(res.result.content[0].text);
    assert.equal(body.ok, false);
    assert.equal(body.circuitBroken, true);
    assert.equal(postCalls, 1, '第 1 篇 401 熔断后绝不应继续请求第 2、3 篇');
    assert.equal(body.results[1].skipped, true);
    assert.equal(body.results[1].reason, 'skipped_circuit_break');
    assert.equal(body.results[2].skipped, true);
  } finally {
    service.close();
    await safeRm(dir);
  }
});

test('Adversarial Fix P0-3 & P1-4: ui.html 与 studio.js 不含动态内联 onclick 拼接且隔离 Dev.to 标签输入框', async () => {
  const uiHtml = await fs.readFile(path.resolve(process.cwd(), 'packages', 'studio', 'src', 'ui.html'), 'utf8');
  const studioJs = await fs.readFile(path.resolve(process.cwd(), 'packages', 'studio', 'src', 'public', 'studio.js'), 'utf8');
  assert.equal(/onclick="[^"]*\$\{esc\(/.test(uiHtml), false, 'ui.html 不得在 onclick 中直接拼接 ${esc(...)}');
  assert.equal(/onclick="[^"]*\$\{esc\(/.test(studioJs), false, 'studio.js 不得在 onclick 中直接拼接 ${esc(...)}');
  assert.ok(studioJs.includes('id="ov-devto-tags"'), '应存在独立的 Dev.to 英文标签输入框');
  assert.ok(studioJs.includes("document.addEventListener('click'"), '应使用统一事件委托处理点击');
});

test('Adversarial Fix P1-6 & P2-9: Retry-After HTTP-Date、URL /edit 拼接与商业软话术告警', async () => {
  const futureDate = new Date(Date.now() + 3000).toUTCString();
  const waitMs = parseRetryAfterMs(futureDate, 1);
  assert.ok(waitMs > 1000 && waitMs <= 5000, `应正确解析 HTTP-Date，实际 ${waitMs}ms`);

  assert.equal(buildDevtoEditUrl(mkUrl('/u/slug?ref=1#top')), mkUrl('/u/slug/edit?ref=1#top'));
  assert.equal(buildDevtoEditUrl(mkUrl('/u/slug/edit')), mkUrl('/u/slug/edit'));

  const policy = JSON.parse(await fs.readFile(path.resolve(process.cwd(), 'policies', 'devto.json'), 'utf8'));
  const res = await validateDevtoArticle(
    {
      title: 'Drogon Streaming Guide',
      body: 'Great architecture. Also use coupon code DROGON50 to buy my book.',
      tags: ['cpp'],
      images: [],
    },
    policy,
    { probeCanonical: false }
  );
  assert.equal(res.ok, true, '商业软话术应为 WARN 而非硬拦截');
  assert.ok(res.warnings.some((w) => w.code === 'DEVTO_SOFT_PROMO_PHRASE'));
});

test('Adversarial Fix P1-7: template-guard 支持双反引号内含单反引号与跨行 Liquid 标签', () => {
  const input = [
    'Double backticks with inner backtick: `` `{{ keep_me }}` ``.',
    '',
    'Multiline tag:',
    '{% custom_tag',
    '   arg="x" %}',
  ].join('\n');

  const once = protectDevtoLiquidProse(input);
  const twice = protectDevtoLiquidProse(once.body);
  assert.equal(twice.body, once.body, '二次调用必须严格幂等');
  assert.ok(once.body.includes('`` `{{ keep_me }}` ``'), '双反引号行内代码不得被包裹 {% raw %}');
  assert.ok(once.body.includes('{% raw %}{% custom_tag\n   arg="x" %}{% endraw %}'), '跨行非白名单 Liquid 标签应被整体包裹');
});

test('Adversarial Fix P1-8 & P2-11: SQLite 跨进程 Wechatsync 平台组互斥 + server.mjs 严格 Origin 端口校验', async () => {
  const { dir, dbPath, sourcesPath } = await makeTempWorkspace();
  const store = new SqliteStore(dbPath);
  const now = Date.now();
  try {
    const c1 = store.claimPushJob({
      jobId: 'job_zhihu_1',
      batchId: 'b1',
      platform: 'zhihu',
      sourceKey: 'local:a.md',
      leaseMs: 30_000,
      nowMs: now,
      exclusivePlatformGroup: ['zhihu', 'csdn'],
    });
    assert.equal(c1.claimed, true);

    const c2 = store.claimPushJob({
      jobId: 'job_csdn_2',
      batchId: 'b2',
      platform: 'csdn',
      sourceKey: 'local:b.md',
      leaseMs: 30_000,
      nowMs: now + 1000,
      exclusivePlatformGroup: ['zhihu', 'csdn'],
    });
    assert.equal(c2.claimed, false);
    assert.equal(c2.reason, 'PLATFORM_BUSY');

    const studio = createStudioServer({ port: 0, store, sourcesConfigPath: sourcesPath, studioToken: 'tok123' });
    const info = await studio.listen();
    try {
      const badOriginRes = await fetch(`${HTTP}//127.0.0.1:${info.port}/api/preview`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-studio-token': 'tok123',
          Origin: `${HTTP}//localhost`,
        },
        body: JSON.stringify({ sourceKey: 'local:a.md', platforms: ['devto'] }),
      });
      assert.equal(badOriginRes.status, 403, '省略端口的 localhost (80) 不得绕过 Origin 校验');
    } finally {
      await studio.close();
    }
  } finally {
    try { store.close(); } catch { /* closed by studio */ }
    await safeRm(dir);
  }
});
