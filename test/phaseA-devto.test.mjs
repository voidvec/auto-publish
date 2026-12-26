import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  EXIT_CODES,
  SQLITE_STATES,
  SqliteStore,
  loadMarkdownArticle,
  protectDevtoLiquidProse,
  convertIndentedCodeToFenced,
} from '@auto-publish/publisher-core';
import {
  DevtoDraftWriter,
  normalizeDevtoTags,
  prepareDevtoBody,
  validateDevtoArticle,
} from '../packages/devto/src/index.mjs';
import { PublishService } from '../packages/studio/src/publish-service.mjs';

const PROTO = 'https:';
const TEST_HOST = 'example.com';
const mkUrl = (host, p) => `${PROTO}//${host}${p}`;

async function safeRm(dir) {
  try {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 30 });
  } catch {
    // ignore transient Windows SQLite WAL handle delay
  }
}

async function makeTempWorkspace() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'auto-publish-phaseA-'));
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

function mockJsonResponse(status, data, headers = {}) {
  return {
    status,
    headers: {
      get(k) {
        return headers[String(k).toLowerCase()] ?? null;
      },
    },
    async json() {
      return data;
    },
    async text() {
      return typeof data === 'string' ? data : JSON.stringify(data);
    },
  };
}

test('Phase A-1: 国内双指纹零漂移 + 旧 SQLite 表幂等 ALTER TABLE 迁移', async () => {
  const { dir, articlesDir, dbPath, sourcesPath } = await makeTempWorkspace();
  try {
    const legacyDb = new DatabaseSync(dbPath);
    legacyDb.exec(`
      CREATE TABLE publish_jobs (
        job_id TEXT PRIMARY KEY,
        batch_id TEXT NOT NULL,
        platform TEXT NOT NULL,
        source_key TEXT NOT NULL,
        stage TEXT NOT NULL,
        preview_hash TEXT,
        exit_code INTEGER,
        error_code TEXT,
        error_message TEXT,
        draft_url TEXT,
        warnings_json TEXT,
        diagnosis_json TEXT,
        started_at TEXT NOT NULL,
        finished_at TEXT
      );
      INSERT INTO publish_jobs (job_id, batch_id, platform, source_key, stage, started_at)
      VALUES ('legacy_job_1', 'legacy_batch_1', 'juejin', 'local:cn.md', 'DONE', '2026-01-01T00:00:00.000Z');
    `);
    legacyDb.close();

    const store = new SqliteStore(dbPath);
    const cols = store.db.prepare('PRAGMA table_info(publish_jobs)').all().map((c) => c.name);
    assert.ok(cols.includes('owner_pid'), 'owner_pid 应已通过 ALTER TABLE 迁移');
    assert.ok(cols.includes('lease_expires_at'), 'lease_expires_at 应已通过 ALTER TABLE 迁移');
    const legacyRow = store.getJob('legacy_job_1');
    assert.equal(legacyRow.stage, 'DONE');

    const cnFile = path.join(articlesDir, 'cn-juejin.md');
    await fs.writeFile(
      cnFile,
      `---\ntitle: 现代 C++20 协程实战\ncategory: 后端\ntags: [C++, 后端]\nbrief: 简短摘要\n---\n\n正文内容。\n`,
      'utf8'
    );
    const parsed = await loadMarkdownArticle(cnFile);
    assert.equal(parsed.canonicalUrl, '');
    assert.equal(parsed.series, '');

    // Verify Windows PowerShell UTF-8 BOM frontmatter parses cleanly
    const bomFile = path.join(articlesDir, 'bom-en.md');
    await fs.writeFile(
      bomFile,
      `\uFEFF---\ntitle: BOM Test Title\ntags: [C++20, backend]\n---\n\nHello BOM.\n`,
      'utf8'
    );
    const bomParsed = await loadMarkdownArticle(bomFile);
    assert.equal(bomParsed.title, 'BOM Test Title');
    assert.equal(bomParsed.metadataSource, 'frontmatter');

    const service = new PublishService({
      store,
      sourcesConfigPath: sourcesPath,
      policiesDir: path.resolve(process.cwd(), 'policies'),
    });
    const { compiled, previewHash } = await service.compileForPlatform('juejin', cnFile, 'local:cn-juejin.md');
    assert.equal(compiled.canonicalUrl, '');
    assert.equal(compiled.series, '');
    assert.ok(previewHash.length === 64);
    service.close();
  } finally {
    await safeRm(dir);
  }
});

test('Phase A-2: 更新预检失败(/me/all 超时) 返回 DEVTO_STATUS_CHECK_FAILED 且不污染台账，可直接重试', async () => {
  const { dir, articlesDir, dbPath, sourcesPath } = await makeTempWorkspace();
  try {
    const mdPath = path.join(articlesDir, 'drogon-en.md');
    await fs.writeFile(
      mdPath,
      `---\ntitle: Building High-Throughput C++20 APIs with Drogon\ntags: [cpp, backend]\ndescription: Practical guide to Drogon\n---\n\nHello Dev.to world.\n`,
      'utf8'
    );
    const store = new SqliteStore(dbPath);
    store.upsertRecord({
      platform: 'devto',
      source_key: 'local:drogon-en.md',
      source_path: mdPath,
      title: 'Building High-Throughput C++20 APIs with Drogon',
      content_hash: 'old_hash_triggers_update',
      state: SQLITE_STATES.DRAFT,
      draft_id: '998877',
      draft_url: mkUrl(TEST_HOST, '/user/slug/edit'),
    });

    const failingFetch = async () => {
      const err = new Error('network timeout');
      err.name = 'AbortError';
      throw err;
    };
    const service = new PublishService({
      store,
      sourcesConfigPath: sourcesPath,
      policiesDir: path.resolve(process.cwd(), 'policies'),
      devtoWriterFactory: () => new DevtoDraftWriter({ apiKey: 'test_key', fetchImpl: failingFetch }),
    });

    const batch = await service.startPushBatch({
      sourceKey: 'local:drogon-en.md',
      platforms: ['devto'],
      dryRun: false,
    });
    await batch.waitForCompletion();

    const status = service.getBatchStatus(batch.batchId);
    assert.equal(status.jobs[0].stage, 'FAILED');
    assert.equal(status.jobs[0].error_code, 'DEVTO_STATUS_CHECK_FAILED');

    const rec = store.getRecord('devto', 'local:drogon-en.md');
    assert.equal(rec.state, SQLITE_STATES.DRAFT);
    assert.equal(rec.draft_id, '998877');
    service.close();
  } finally {
    await safeRm(dir);
  }
});

test('Phase A-3 & A-4: 新建 5xx 转 PENDING_RECONCILE + 跨页分页对账命中 + 同名多草稿不自动绑定', async () => {
  const { dir, articlesDir, dbPath, sourcesPath } = await makeTempWorkspace();
  try {
    const mdPath = path.join(articlesDir, 'post-en.md');
    const canonical = mkUrl(TEST_HOST, '/2026/drogon-guide/');
    await fs.writeFile(
      mdPath,
      `---\ntitle: Drogon Coroutines Deep Dive\ntags: [cpp, backend]\ncanonical_url: ${canonical}\n---\n\nPure technical content.\n`,
      'utf8'
    );
    const store = new SqliteStore(dbPath);
    let mode = 'create_502';
    const seenUrls = [];

    const mockFetch = async (url, init) => {
      seenUrls.push(`${init.method} ${url}`);
      if (url === canonical) {
        return mockJsonResponse(
          200,
          `<head><link rel="canonical" href="${canonical}"><title>Drogon Coroutines Deep Dive</title></head>`
        );
      }
      if (mode === 'create_502' && init.method === 'POST') {
        return mockJsonResponse(502, { error: 'Bad Gateway' });
      }
      if (mode === 'reconcile_paginated' && init.method === 'GET') {
        if (url.includes('page=1')) {
          return mockJsonResponse(200, [
            { id: 101, title: 'Other Post 1', published: false, canonical_url: null, url: mkUrl(TEST_HOST, '/u/other-1') },
            { id: 102, title: 'Other Post 2', published: true, canonical_url: null, url: mkUrl(TEST_HOST, '/u/other-2') },
          ]);
        }
        return mockJsonResponse(200, [
          { id: 555, title: 'Drogon Coroutines Deep Dive', published: false, canonical_url: canonical, url: mkUrl(TEST_HOST, '/u/drogon') },
        ]);
      }
      if (mode === 'reconcile_duplicates' && init.method === 'GET') {
        return mockJsonResponse(200, [
          { id: 701, title: 'Duplicate Title', published: false, canonical_url: null, url: mkUrl(TEST_HOST, '/u/dup-1') },
          { id: 702, title: 'Duplicate Title', published: false, canonical_url: null, url: mkUrl(TEST_HOST, '/u/dup-2') },
        ]);
      }
      return mockJsonResponse(200, []);
    };

    const service = new PublishService({
      store,
      sourcesConfigPath: sourcesPath,
      policiesDir: path.resolve(process.cwd(), 'policies'),
      fetchImpl: mockFetch,
      devtoWriterFactory: () =>
        new DevtoDraftWriter({ apiKey: 'test_key', fetchImpl: mockFetch, perPage: 2, maxPages: 5 }),
    });

    const batch = await service.startPushBatch({
      sourceKey: 'local:post-en.md',
      platforms: ['devto'],
      dryRun: false,
    });
    await batch.waitForCompletion();
    const rec = store.getRecord('devto', 'local:post-en.md');
    assert.equal(rec.state, SQLITE_STATES.PENDING_RECONCILE);

    mode = 'reconcile_paginated';
    const scanRes = await service.reconcileDevtoDraft({ sourceKey: 'local:post-en.md' });
    assert.equal(scanRes.status, 'exact_match');
    assert.equal(scanRes.item.draftId, '555');
    assert.ok(seenUrls.some((u) => u.includes('page=2&per_page=2')));

    mode = 'reconcile_duplicates';
    const writer = new DevtoDraftWriter({ apiKey: 'test_key', fetchImpl: mockFetch, perPage: 1000 });
    const dupRes = await writer.reconcileDraft({ title: 'Duplicate Title' });
    assert.equal(dupRes.status, 'multiple_candidates');
    assert.equal(dupRes.candidates.length, 2);

    service.close();
  } finally {
    await safeRm(dir);
  }
});

test('Phase A-5: 并发互斥拒绝 + 僵尸租约回收先 COMMIT PENDING_RECONCILE 并拒绝重推 + 续租', async () => {
  const { dir, dbPath } = await makeTempWorkspace();
  try {
    const store = new SqliteStore(dbPath);
    const now = Date.now();

    const first = store.claimPushJob({
      jobId: 'job_active_1',
      batchId: 'batch_1',
      platform: 'devto',
      sourceKey: 'local:a.md',
      leaseMs: 30_000,
      nowMs: now,
    });
    assert.equal(first.claimed, true);

    const second = store.claimPushJob({
      jobId: 'job_active_2',
      batchId: 'batch_2',
      platform: 'devto',
      sourceKey: 'local:a.md',
      leaseMs: 30_000,
      nowMs: now + 5_000,
    });
    assert.equal(second.claimed, false);
    assert.equal(second.reason, 'JOB_ALREADY_RUNNING');

    const renewedIso = store.renewJobLease('job_active_1', 30_000, now + 20_000);
    const jobAfterRenew = store.getJob('job_active_1');
    assert.equal(jobAfterRenew.lease_expires_at, renewedIso);

    const afterExpiry = store.claimPushJob({
      jobId: 'job_after_zombie',
      batchId: 'batch_3',
      platform: 'devto',
      sourceKey: 'local:a.md',
      leaseMs: 30_000,
      nowMs: now + 120_000,
    });
    assert.equal(afterExpiry.claimed, false);
    assert.equal(afterExpiry.reason, 'PENDING_RECONCILE');
    assert.equal(afterExpiry.reclaimedCount, 1);

    assert.equal(store.getJob('job_active_1').stage, 'PENDING_RECONCILE');
    assert.equal(store.getRecord('devto', 'local:a.md').state, SQLITE_STATES.PENDING_RECONCILE);
    assert.equal(store.getJob('job_after_zombie'), null, '被拒绝的任务不得插入为 PUSHING');

    store.close();
  } finally {
    await safeRm(dir);
  }
});

test('Phase A-6: 远端已发布保护 + PUT 严格不传 published + PUT 404 保留 draft_id 与人工解绑', async () => {
  const { dir, dbPath } = await makeTempWorkspace();
  try {
    let lastPutBody = null;
    let scenario = 'published';

    const mockFetch = async (url, init) => {
      if (init.method === 'GET' && url.includes('/articles/me/all')) {
        if (scenario === 'published') {
          return mockJsonResponse(200, [{ id: 888, title: 'Live', published: true, url: mkUrl(TEST_HOST, '/u/live') }]);
        }
        return mockJsonResponse(200, [{ id: 888, title: 'Draft', published: false, url: mkUrl(TEST_HOST, '/u/draft') }]);
      }
      if (init.method === 'PUT') {
        lastPutBody = JSON.parse(init.body);
        if (scenario === 'put_404') {
          return mockJsonResponse(404, { error: 'Not Found' });
        }
        return mockJsonResponse(200, { id: 888, url: mkUrl(TEST_HOST, '/u/draft'), published: false });
      }
      return mockJsonResponse(200, {});
    };

    const writer = new DevtoDraftWriter({ apiKey: 'test_key', fetchImpl: mockFetch });

    await assert.rejects(
      () => writer.upsertDraft({ title: 'Live', bodyMarkdown: 'Body', existingDraftId: '888' }),
      (err) => err.exitCode === EXIT_CODES.POLICY_BLOCKED && err.issues?.some((i) => i.code === 'DEVTO_ALREADY_PUBLISHED')
    );

    scenario = 'draft_update';
    const upd = await writer.upsertDraft({ title: 'Draft', bodyMarkdown: 'Updated body', existingDraftId: '888' });
    assert.equal(upd.action, 'updated_draft');
    assert.equal('published' in lastPutBody.article, false, 'PUT 请求体绝对禁止携带 published 字段');

    scenario = 'put_404';
    await assert.rejects(
      () => writer.upsertDraft({ title: 'Draft', bodyMarkdown: 'Updated body', existingDraftId: '888' }),
      (err) => err.code === 'DEVTO_REMOTE_NOT_FOUND' && err.exitCode === EXIT_CODES.RECONCILE_REQUIRED
    );

    const store = new SqliteStore(dbPath);
    store.upsertRecord({
      platform: 'devto',
      source_key: 'local:del.md',
      title: 'Deleted Remote',
      state: SQLITE_STATES.PENDING_RECONCILE,
      draft_id: '888',
      draft_url: mkUrl(TEST_HOST, '/u/draft/edit'),
    });
    const unbound = store.unbindRemoteDraft('devto', 'local:del.md');
    assert.equal(unbound.draft_id, null);
    assert.equal(unbound.state, SQLITE_STATES.FAILED);
    store.close();
  } finally {
    await safeRm(dir);
  }
});

test('Phase A-7: 仅修改 tags 或 canonicalUrl 改变 previewHash 并触发 update_draft', async () => {
  const { dir, articlesDir, dbPath, sourcesPath } = await makeTempWorkspace();
  try {
    const mdPath = path.join(articlesDir, 'meta-en.md');
    await fs.writeFile(
      mdPath,
      `---\ntitle: Drogon Meta Test\ntags: [cpp]\n---\n\nUnchanged body.\n`,
      'utf8'
    );
    const store = new SqliteStore(dbPath);
    const service = new PublishService({
      store,
      sourcesConfigPath: sourcesPath,
      policiesDir: path.resolve(process.cwd(), 'policies'),
    });

    const p1 = await service.compileForPlatform('devto', mdPath, 'local:meta-en.md', {});
    store.upsertRecord({
      platform: 'devto',
      source_key: 'local:meta-en.md',
      title: p1.compiled.title,
      content_hash: p1.previewHash,
      state: SQLITE_STATES.DRAFT,
      draft_id: '321',
    });

    const p2 = await service.compileForPlatform('devto', mdPath, 'local:meta-en.md', {
      tags: 'cpp,backend',
    });
    assert.notEqual(p1.previewHash, p2.previewHash);
    assert.equal(store.evaluateRecord('devto', 'local:meta-en.md', p2.previewHash).action, 'update_draft');

    const p3 = await service.compileForPlatform('devto', mdPath, 'local:meta-en.md', {
      canonicalUrl: mkUrl(TEST_HOST, '/p/meta'),
    });
    assert.notEqual(p1.previewHash, p3.previewHash);
    service.close();
  } finally {
    await safeRm(dir);
  }
});

test('Phase A-8: 模板保护幂等性 + 5 类场景（围栏/行内/裸变量/已有raw与白名单enddetails/4空格缩进）', () => {
  const input = [
    'Use `{{ inline_var }}` in inline code.',
    '',
    'Prose brace {{ user_var }} and {% unknown_tag %} here.',
    '',
    '{% raw %}Already raw {{ keep_me }}{% endraw %}',
    '',
    '{% details Summary %}',
    'Inside details.',
    '{% enddetails %}',
    '',
    '```cpp',
    'auto x = {{1, 2}};',
    '```',
  ].join('\n');

  const once = protectDevtoLiquidProse(input);
  const twice = protectDevtoLiquidProse(once.body);

  assert.equal(twice.body, once.body, '模板保护二次调用必须严格幂等');
  assert.equal(twice.wrappedCount, 0, '二次调用不应再包裹任何标签');
  assert.ok(once.body.includes('Use `{{ inline_var }}` in inline code.'), '行内反引号内绝不能包 raw');
  assert.ok(once.body.includes('```cpp\nauto x = {{1, 2}};\n```'), '围栏代码块内绝不能包 raw');
  assert.ok(once.body.includes('{% raw %}{{{% endraw %} user_var {% raw %}}}{% endraw %}'));
  assert.ok(once.body.includes('{% raw %}{% unknown_tag %}{% endraw %}'));
  assert.ok(once.body.includes('{% raw %}Already raw {{ keep_me }}{% endraw %}'));
  assert.equal(once.body.includes('{% raw %}{% raw %}'), false);
  assert.ok(once.body.includes('{% details Summary %}'));
  assert.ok(once.body.includes('{% enddetails %}'));

  const indented = 'Intro:\n\n    int main() { return 0; }\n\nOutro.';
  const fenced = convertIndentedCodeToFenced(indented);
  assert.ok(fenced.includes('```\nint main() { return 0; }\n```'));
});

test('Phase A-9: Dev.to 合规拦截商业成交页 + 标签别名映射 + 软 404 Canonical 告警', async () => {
  const policy = JSON.parse(
    await fs.readFile(path.resolve(process.cwd(), 'policies', 'devto.json'), 'utf8')
  );

  const tagRes = normalizeDevtoTags(['C++20', 'Node.js', 'CI/CD', 'Web Development'], policy);
  assert.deepEqual(tagRes.tags, ['cpp', 'nodejs', 'cicd', 'webdev']);

  const soft404Fetch = async () =>
    mockJsonResponse(200, '<html><head><title>Home Page</title></head><body>Not found</body></html>');

  const blockedHost = policy.blocked_commercial_domains[0];
  const res = await validateDevtoArticle(
    {
      title: 'Drogon Zero-Copy Streaming',
      body: prepareDevtoBody(`Check out my book at ${mkUrl(blockedHost, '/buy/drogon')}`),
      tags: ['C++20', 'backend'],
      canonicalUrl: mkUrl(TEST_HOST, '/2026/drogon-streaming/'),
      images: [],
    },
    policy,
    { probeCanonical: true, fetchImpl: soft404Fetch }
  );

  assert.equal(res.ok, false);
  assert.ok(res.issues.some((i) => i.code === 'DEVTO_COMMERCIAL_LINK_BLOCKED' && i.level === 'ERROR'));
  assert.ok(res.issues.some((i) => i.code === 'DEVTO_CANONICAL_PROBE_WARN' && i.level === 'WARN'));
});
