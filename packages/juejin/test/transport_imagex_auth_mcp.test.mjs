import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  TokenBucket,
  parseRetryAfterMs,
  computeBackoffMs,
  probeSession,
  checkCredentialFilePermissions,
  redactSecrets,
  EXIT_CODES,
} from '@auto-publish/publisher-core';
import { JuejinTransport } from '../src/transport/index.mjs';
import { computeCrc32Hex, computeMd5Base64, uploadLocalImages, replaceImagePaths } from '../src/imagex/index.mjs';
import { createJuejinMcpHandler } from '../src/mcp/index.mjs';

test('juejin 迁移：TokenBucket / AIMD / Retry-After / 严格先建草稿再发布', async () => {
  let nowMs = 0;
  const sleeps = [];
  const bucket = new TokenBucket({ rate: 2, burst: 2, now: () => nowMs, sleepFn: async (ms) => { sleeps.push(ms); nowMs += ms; } });
  await bucket.acquire();
  await bucket.acquire();
  await bucket.acquire();
  assert.ok(sleeps.length === 1 && sleeps[0] >= 490 && sleeps[0] <= 510);
  bucket.onThrottle();
  assert.equal(bucket.rate, 1);
  assert.equal(parseRetryAfterMs('3'), 3000);
  assert.equal(computeBackoffMs(2, { baseMs: 1000, maxMs: 30_000, randomFn: () => 0 }), 4000);

  const steps = [];
  const liveMock = new JuejinTransport({ dryRun: false, sleepFn: async () => {} });
  const pubRes = await liveMock.createOrPublish({
    title: 't', content: 'c', categoryId: '1', tagIds: ['101'], mode: 'publish', confirmPublish: true,
    writer: {
      upsertDraft: async () => { steps.push('upsertDraft'); return { draftId: 'd-42' }; },
      publishDraft: async ({ draftId }) => { steps.push(`publishDraft:${draftId}`); return { articleId: 'a-42' }; },
    },
  });
  assert.deepEqual(steps, ['upsertDraft', 'publishDraft:d-42']);
  assert.equal(pubRes.articleId, 'a-42');
});

test('juejin 迁移：ImageX Mock 三段上传与 CRC32/MD5', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-img-'));
  const rawBytes = Buffer.from('fake-image');
  await fs.writeFile(path.join(tmpDir, 'demo.png'), rawBytes);
  assert.equal(computeCrc32Hex(rawBytes).length, 8);
  assert.ok(computeMd5Base64(rawBytes).length > 10);
  const sim = await uploadLocalImages([{ raw: '![d](./demo.png)', alt: 'd', src: './demo.png', line: 1, isLocal: true }], { baseDir: tmpDir, dryRun: true });
  assert.equal(sim.allSucceeded, true);
  assert.ok(replaceImagePaths('![d](./demo.png)', sim.urlMap).includes('https://p3-juejin.byteimg.com/'));
  await fs.rm(tmpDir, { recursive: true, force: true });
});

test('juejin 迁移：auth 脱敏、0600 权限、Exit Code 2 熔断与 MCP 契约', async () => {
  assert.ok(redactSecrets('Cookie: sessionid=secret123').includes('[REDACTED]'));
  await assert.rejects(
    () => probeSession({ cookie: 'sessionid=bad' }, { probeUrl: 'https://api.juejin.cn/user_api/v1/user/get', fetchImpl: async () => ({ status: 401, ok: false, json: async () => ({}) }), timeoutMs: 200 }),
    (err) => err.exitCode === EXIT_CODES.AUTH_FAILED
  );
  if (process.platform !== 'win32') {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-auth-'));
    const f = path.join(tmpDir, 'default.json');
    await fs.writeFile(f, '{"cookie":"x"}', { mode: 0o644 });
    await assert.rejects(() => checkCredentialFilePermissions(f), (err) => err.exitCode === EXIT_CODES.AUTH_FAILED);
    await fs.chmod(f, 0o600);
    assert.equal((await checkCredentialFilePermissions(f)).ok, true);
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
  const mcp = createJuejinMcpHandler();
  const listResp = await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(listResp.result.tools.length, 5);
  const blocked = await mcp({
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'juejin_publish_article', arguments: { markdownPath: './packages/juejin/examples/sample-article.md', mode: 'publish', dryRun: false, confirmPublish: false } },
  });
  assert.equal(blocked.result.isError, true);
});
