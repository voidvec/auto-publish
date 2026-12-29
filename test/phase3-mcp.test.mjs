import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SQLITE_STATES, SqliteStore } from '@auto-publish/publisher-core';
import { DevtoDraftWriter } from '../packages/devto/src/index.mjs';
import {
  PublishService,
  createMcpServer,
  MCP_ALLOWED_TOOLS,
  MCP_MAX_BATCH_ITEMS,
  sanitizeMcpOverrides,
} from '../packages/studio/src/index.mjs';

const PROTO = 'https:';
const TEST_HOST = 'example.com';
const mkUrl = (p) => `${PROTO}//${TEST_HOST}${p}`;

async function safeRm(dir) {
  try {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 30 });
  } catch {
    // ignore transient Windows SQLite WAL handle delay
  }
}

async function makeTempWorkspace() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'auto-publish-phase3-'));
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

function mockJsonResponse(status, data) {
  return {
    status,
    headers: { get: () => null },
    async json() {
      return data;
    },
    async text() {
      return typeof data === 'string' ? data : JSON.stringify(data);
    },
  };
}

function parseToolJson(rpcRes) {
  assert.ok(rpcRes?.result?.content?.[0]?.text, 'MCP 工具返回应包含 text JSON');
  return JSON.parse(rpcRes.result.content[0].text);
}

test('Phase 3-1: MCP 严格权限边界（仅开放 8 个安全工具，高危解锁/对账/解绑/改设置/回填全部拒绝）', async () => {
  const { dir, articlesDir, dbPath, sourcesPath } = await makeTempWorkspace();
  await fs.writeFile(
    path.join(articlesDir, 'a1_en.md'),
    '# Zero-Overhead C++20 Logging\n\nPractical systems engineering notes.\n',
    'utf8'
  );
  const service = new PublishService({ dbPath, sourcesConfigPath: sourcesPath });
  try {
    const mcp = createMcpServer({ service });

    const init = await mcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    assert.equal(init.result.serverInfo.name, 'auto-publish-studio');

    const list = await mcp.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const names = list.result.tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      'studio_export_hexo_draft',
      'studio_generate_copypack',
      'studio_get_batch_status',
      'studio_list_articles',
      'studio_list_records',
      'studio_preview_draft',
      'studio_probe_platforms',
      'studio_push_draft',
    ]);
    assert.equal(names.length, MCP_ALLOWED_TOOLS.length);

    // High-risk actions must be rejected with -32601
    for (const forbidden of [
      'studio_unlock_platform',
      'studio_reconcile_record',
      'studio_reconcile_devto',
      'studio_unbind_remote_draft',
      'studio_update_settings',
      'studio_backfill_devto_canonical',
      'studio_register_manual_url',
    ]) {
      const res = await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: { name: forbidden, arguments: {} },
      });
      assert.equal(res.error?.code, -32601, `高危动作 ${forbidden} 必须被 MCP 拒绝`);
      assert.ok(res.error.message.includes('WebUI'));
    }

    // Phase B read-only CopyPack tool works strictly offline
    const cpRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'studio_generate_copypack', arguments: { sourceKey: 'local:a1_en.md' } },
    });
    const cpJson = parseToolJson(cpRes);
    assert.equal(cpJson.ok, true);
    assert.equal(cpJson.canonicalProbe, null, 'MCP CopyPack must not perform live SSRF probes');
    assert.ok(cpJson.packs?.medium && cpJson.packs?.reddit && cpJson.packs?.hn);

    // Override sanitizer must strip allowUpdatePublished / confirmPublish / published
    const clean = sanitizeMcpOverrides({
      devto: { title: 'ok', allowUpdatePublished: true, confirmPublish: true, published: true },
    });
    assert.deepEqual(clean, { devto: { title: 'ok' } });
  } finally {
    service.close();
    await safeRm(dir);
  }
});

test('Phase 3-2: 禁止盲推（缺 previewHashes）、单次批量上限 5 篇、禁止覆盖远端已发布文章', async () => {
  const { dir, articlesDir, dbPath, sourcesPath } = await makeTempWorkspace();
  const mdPath = path.join(articlesDir, 'live-en.md');
  await fs.writeFile(
    mdPath,
    `---\ntitle: Live Published Post\ntags: [cpp]\n---\n\nAlready published remotely.\n`,
    'utf8'
  );

  const store = new SqliteStore(dbPath);
  store.upsertRecord({
    platform: 'devto',
    source_key: 'local:live-en.md',
    source_path: mdPath,
    title: 'Live Published Post',
    content_hash: 'old_hash',
    state: SQLITE_STATES.DRAFT,
    draft_id: '777',
    draft_url: mkUrl('/u/live/edit'),
  });

  const mockFetch = async (url, init) => {
    if (init.method === 'GET' && url.includes('/articles/me/all')) {
      return mockJsonResponse(200, [{ id: 777, title: 'Live Published Post', published: true, url: mkUrl('/u/live') }]);
    }
    throw new Error('Published article must never reach PUT!');
  };

  const service = new PublishService({
    store,
    sourcesConfigPath: sourcesPath,
    policiesDir: path.resolve(process.cwd(), 'policies'),
    devtoWriterFactory: () => new DevtoDraftWriter({ apiKey: 'test_key', fetchImpl: mockFetch }),
  });

  try {
    const mcp = createMcpServer({ service });

    // 1. Missing previewHashes -> rejected
    const blindRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'studio_push_draft',
        arguments: { sourceKey: 'local:live-en.md', platforms: ['devto'] },
      },
    });
    assert.equal(blindRes.result.isError, true);
    const blindBody = parseToolJson(blindRes);
    assert.ok(blindBody.issues?.some((i) => i.code === 'PREVIEW_HASH_REQUIRED'));

    // 2. Batch size > 5 -> rejected
    const tooMany = Array.from({ length: MCP_MAX_BATCH_ITEMS + 1 }, (_, i) => ({
      sourceKey: `local:a${i}.md`,
      platforms: ['devto'],
      previewHashes: { devto: 'abc' },
    }));
    const capRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'studio_push_draft',
        arguments: { items: tooMany },
      },
    });
    assert.equal(capRes.result.isError, true);
    const capBody = parseToolJson(capRes);
    assert.ok(capBody.issues?.some((i) => i.code === 'MCP_BATCH_LIMIT_EXCEEDED'));

    // 3. Even if Agent passes allowUpdatePublished: true, MCP strips it and remote-published guard blocks PUT
    const prevRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'studio_preview_draft',
        arguments: { sourceKey: 'local:live-en.md', platforms: ['devto'] },
      },
    });
    const preview = parseToolJson(prevRes).preview;
    const pushRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'studio_push_draft',
        arguments: {
          sourceKey: 'local:live-en.md',
          platforms: ['devto'],
          previewHashes: preview.previewHashes,
          overridesByPlatform: { devto: { allowUpdatePublished: true } },
        },
      },
    });
    const pushBody = parseToolJson(pushRes);
    assert.equal(pushBody.ok, false);
    assert.equal(pushBody.results[0].jobs[0].stage, 'FAILED');
    assert.equal(pushBody.results[0].jobs[0].error_code, 'POLICY_BLOCKED');
  } finally {
    service.close();
    await safeRm(dir);
  }
});

test('Phase 3-3: 端到端串行批量推草稿 + 共享 SQLite 台账查询 + 真实 stdio 子进程纯净 JSON-RPC 帧验证', async () => {
  const { dir, articlesDir, dbPath, sourcesPath } = await makeTempWorkspace();
  await fs.writeFile(
    path.join(articlesDir, 'first-en.md'),
    `---\ntitle: First Serial Post\ntags: [C++20, backend]\n---\n\nFirst body.\n`,
    'utf8'
  );
  await fs.writeFile(
    path.join(articlesDir, 'second-en.md'),
    `---\ntitle: Second Serial Post\ntags: [cpp]\n---\n\nSecond body.\n`,
    'utf8'
  );

  const callOrder = [];
  let nextId = 1000;
  const mockFetch = async (url, init) => {
    if (init.method === 'POST') {
      const body = JSON.parse(init.body);
      callOrder.push(body.article.title);
      assert.equal(body.article.published, false);
      const id = ++nextId;
      return mockJsonResponse(201, { id, url: mkUrl(`/u/post-${id}`), published: false });
    }
    return mockJsonResponse(200, []);
  };

  const service = new PublishService({
    dbPath,
    sourcesConfigPath: sourcesPath,
    policiesDir: path.resolve(process.cwd(), 'policies'),
    devtoWriterFactory: () => new DevtoDraftWriter({ apiKey: 'test_key', fetchImpl: mockFetch }),
  });

  try {
    const mcp = createMcpServer({ service });

    // 1. List articles
    const listRes = parseToolJson(
      await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'studio_list_articles', arguments: {} },
      })
    );
    assert.equal(listRes.count, 2);

    // 2. Preview both
    const p1 = parseToolJson(
      await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'studio_preview_draft',
          arguments: { sourceKey: 'local:first-en.md', platforms: ['devto'] },
        },
      })
    ).preview;
    const p2 = parseToolJson(
      await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'studio_preview_draft',
          arguments: { sourceKey: 'local:second-en.md', platforms: ['devto'] },
        },
      })
    ).preview;

    // 3. Serial batch push of 2 articles
    const pushBody = parseToolJson(
      await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'studio_push_draft',
          arguments: {
            items: [
              { sourceKey: 'local:first-en.md', platforms: ['devto'], previewHashes: p1.previewHashes },
              { sourceKey: 'local:second-en.md', platforms: ['devto'], previewHashes: p2.previewHashes },
            ],
          },
        },
      })
    );
    assert.equal(pushBody.ok, true);
    assert.equal(pushBody.serialCount, 2);
    assert.deepEqual(callOrder, ['First Serial Post', 'Second Serial Post']);

    // 4. Get batch status & list records
    const batchStatus = parseToolJson(
      await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'studio_get_batch_status',
          arguments: { batchId: pushBody.results[0].batchId },
        },
      })
    );
    assert.equal(batchStatus.allFinished, true);
    assert.equal(batchStatus.jobs[0].stage, 'DONE');

    const records = parseToolJson(
      await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'studio_list_records', arguments: { platform: 'devto' } },
      })
    );
    assert.equal(records.count, 2);
    service.close();

    // 5. Real stdio child-process framing check (stdout must be pure JSON-RPC lines only)
    const child = spawn(
      process.execPath,
      [
        path.resolve(process.cwd(), 'packages', 'cli', 'bin', 'pub.mjs'),
        'mcp',
        '--sources',
        sourcesPath,
        '--db',
        dbPath,
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    );
    let stdoutBuf = '';
    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
    child.stdin.end();

    const exitCode = await new Promise((resolve) => child.once('close', resolve));
    assert.equal(exitCode, 0);
    const lines = stdoutBuf.trim().split(/\r?\n/).filter(Boolean);
    assert.equal(lines.length, 2, 'stdout 应仅输出纯净的 2 条 JSON-RPC 响应');
    const r1 = JSON.parse(lines[0]);
    const r2 = JSON.parse(lines[1]);
    assert.equal(r1.id, 1);
    assert.equal(r2.id, 2);
    assert.equal(r2.result.tools.length, MCP_ALLOWED_TOOLS.length);
  } finally {
    try {
      service.close();
    } catch {
      // already closed
    }
    await safeRm(dir);
  }
});
