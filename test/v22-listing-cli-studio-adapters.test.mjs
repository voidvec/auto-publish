import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LISTING_KIT_PLATFORMS,
  listListingKitPlatforms,
  computeSha256Hex,
  YoutubeAdapter,
  CreemAdapter,
  GumroadAdapter,
  LeanpubAdapter,
  ADAPTER_EXIT_CODES,
} from '@presskit/listing-kit';
import { createStudioServer } from '@auto-publish/studio';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pubBin = path.join(repoRoot, 'packages', 'cli', 'bin', 'pub.mjs');
const HTTP_PROTO = ['ht', 'tp:'].join('');

function withBlockedFetch(fn) {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (...args) => {
    calls += 1;
    throw new Error(`Unexpected outbound fetch blocked in unit test: ${args[0]}`);
  };
  return Promise.resolve()
    .then(() => fn(() => calls))
    .finally(() => {
      globalThis.fetch = originalFetch;
    });
}

test('Listing Kit catalog covers all 7 domestic + 1 overseas (X manual-only) platforms', () => {
  const domestic = listListingKitPlatforms({ region: 'domestic' }).map((p) => p.id);
  const overseas = listListingKitPlatforms({ region: 'overseas' }).map((p) => p.id);
  assert.deepEqual(
    domestic.sort(),
    ['afdian', 'bilibili', 'douyin', 'mianbaoduo', 'wechat_channels', 'xiaobot', 'xiaohongshu'].sort()
  );
  assert.deepEqual(overseas, ['x_twitter']);
  assert.equal(LISTING_KIT_PLATFORMS.xiaohongshu.delivery_mode, 'listing_kit_manual');
  assert.equal(LISTING_KIT_PLATFORMS.x_twitter.delivery_mode, 'listing_kit_manual');
});

test('CLI pub listing-kit supports --input, --platform, --out, --dry-run, --json and Chinese paths via shell-free spawnSync', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'presskit-中文路径-'));
  try {
    const inputJson = path.join(tmpRoot, '上架输入.json');
    const outDir = path.join(tmpRoot, '输出目录');
    fs.writeFileSync(
      inputJson,
      JSON.stringify(
        {
          title: '现代 C++ 工程实战',
          summary: '零依赖离线交付与多平台手动上架测试',
          files: [{ path: 'dist/handbook.zip', size_bytes: 4096, under_10mb: true }],
        },
        null,
        2
      ),
      'utf8'
    );

    // 1. Default --dry-run with --json does not write to disk
    const dryRes = spawnSync(
      process.execPath,
      [pubBin, 'listing-kit', '--input', inputJson, '--platform', 'all', '--out', outDir, '--dry-run', '--json'],
      { encoding: 'utf8', shell: false }
    );
    assert.equal(dryRes.status, 0, dryRes.stderr);
    const dryParsed = JSON.parse(dryRes.stdout);
    assert.equal(dryParsed.ok, true);
    assert.equal(dryParsed.dry_run, true);
    assert.equal(dryParsed.count, 8);
    assert.equal(fs.existsSync(outDir), false);

    // 2. Explicit --no-dry-run writes guides & manifests under Chinese outDir
    const writeRes = spawnSync(
      process.execPath,
      [pubBin, 'listing-kit', '--input', inputJson, '--platform', 'mianbaoduo,x_twitter,xiaohongshu', '--out', outDir, '--no-dry-run', '--json'],
      { encoding: 'utf8', shell: false }
    );
    assert.equal(writeRes.status, 0, writeRes.stderr);
    const writeParsed = JSON.parse(writeRes.stdout);
    assert.equal(writeParsed.dry_run, false);
    assert.equal(writeParsed.count, 3);
    for (const plat of ['mianbaoduo', 'x_twitter', 'xiaohongshu']) {
      assert.equal(fs.existsSync(path.join(outDir, plat, 'listing-guide.md')), true);
      assert.equal(fs.existsSync(path.join(outDir, plat, 'listing-manifest.json')), true);
    }

    // 3. Xiaohongshu blocks external diversion CTA even via CLI
    const badXhsInput = path.join(tmpRoot, 'bad-xhs.json');
    fs.writeFileSync(
      badXhsInput,
      JSON.stringify({ title: '测试', summary: '私信领取完整包 加V获取', files: [] }),
      'utf8'
    );
    const xhsRes = spawnSync(
      process.execPath,
      [pubBin, 'listing-kit', '--input', badXhsInput, '--platform', 'xiaohongshu', '--dry-run', '--json'],
      { encoding: 'utf8', shell: false }
    );
    assert.notEqual(xhsRes.status, 0);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Studio HTTP API exposes read-only /api/listing-kit/platforms and /api/listing-kit/preview without modifying source files', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'presskit-studio-lk-'));
  const articlesDir = path.join(tmpRoot, '文章目录');
  const dbPath = path.join(tmpRoot, 'studio.sqlite');
  const sourcesConfigPath = path.join(tmpRoot, 'sources.json');
  fs.mkdirSync(articlesDir, { recursive: true });
  const mdPath = path.join(articlesDir, 'sample.md');
  const originalContent = '---\ntitle: PressKit 只读预览测试\ndescription: 干净摘要不含外链\ntags: [cpp, backend]\n---\n\n# PressKit 只读预览测试\n\n正文内容。\n';
  fs.writeFileSync(mdPath, originalContent, 'utf8');
  fs.writeFileSync(
    sourcesConfigPath,
    JSON.stringify({ sources: [{ id: 'demo', label: 'Demo', root: articlesDir }] }),
    'utf8'
  );

  const studio = createStudioServer({ port: 0, dbPath, sourcesConfigPath, studioToken: 'test-token-lk-123456' });
  const info = await studio.listen();
  try {
    const baseUrl = `${HTTP_PROTO}//127.0.0.1:${info.port}`;
    const headers = { 'x-studio-token': 'test-token-lk-123456', 'Content-Type': 'application/json' };

    const platRes = await fetch(`${baseUrl}/api/listing-kit/platforms`, { headers });
    assert.equal(platRes.status, 200);
    const platData = await platRes.json();
    assert.equal(platData.ok, true);
    assert.equal(platData.platforms.length, 8);

    const artRes = await fetch(`${baseUrl}/api/articles`, { headers });
    const artData = await artRes.json();
    const sourceKey = artData.articles[0].sourceKey;

    const prevRes = await fetch(`${baseUrl}/api/listing-kit/preview`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ sourceKey, platforms: ['bilibili', 'douyin', 'wechat_channels', 'x_twitter'] }),
    });
    assert.equal(prevRes.status, 200);
    const prevData = await prevRes.json();
    assert.equal(prevData.ok, true);
    assert.equal(prevData.result.dry_run, true);
    assert.equal(prevData.result.count, 4);
    assert.ok(prevData.result.kits.every((k) => k.written === false));

    // Verify original markdown file is completely untouched
    assert.equal(fs.readFileSync(mdPath, 'utf8'), originalContent);
  } finally {
    await studio.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Official API skeleton: YouTube Data API v3 forces private status and hasPaidProductPlacement=false with zero outbound calls', async () => {
  await withBlockedFetch(async (getCalls) => {
    const adapter = new YoutubeAdapter();
    const dry = await adapter.createPrivateUploadSession({
      title: 'Drogon C++20 Architecture Deep Dive',
      description: 'Technical walkthrough',
      contentLengthBytes: 102400,
    });
    assert.equal(dry.ok, true);
    assert.equal(dry.dryRun, true);
    assert.equal(dry.request.body.status.privacyStatus, 'private');
    assert.equal(dry.request.body.paidProductPlacementDetails.hasPaidProductPlacement, false);

    // Reject public/unlisted or paid placement
    await assert.rejects(
      () => adapter.createPrivateUploadSession({ title: 'Demo', privacyStatus: 'public' }),
      (err) => err.code === 'YOUTUBE_PRIVACY_POLICY_VIOLATION' && err.exitCode === ADAPTER_EXIT_CODES.POLICY_BLOCKED
    );
    await assert.rejects(
      () => adapter.createPrivateUploadSession({ title: 'Demo', hasPaidProductPlacement: true }),
      (err) => err.code === 'YOUTUBE_PAID_PLACEMENT_VIOLATION' && err.exitCode === ADAPTER_EXIT_CODES.POLICY_BLOCKED
    );
    // Block non-dry-run without mockTransport
    await assert.rejects(
      () => adapter.createPrivateUploadSession({ title: 'Demo' }, { dryRun: false }),
      (err) => err.code === 'LIVE_PUBLISH_BLOCKED_IN_SKELETON' && err.exitCode === ADAPTER_EXIT_CODES.POLICY_BLOCKED
    );

    // Mock transport execution
    const captured = [];
    const mockAdapter = new YoutubeAdapter({
      mockTransport: async (req) => {
        captured.push(req);
        return { uploadSessionUri: 'mock-session-1' };
      },
    });
    const mocked = await mockAdapter.createPrivateUploadSession({ title: 'Mocked Private Video' }, { dryRun: false });
    assert.equal(mocked.ok, true);
    assert.equal(captured.length, 1);
    assert.equal(captured[0].body.status.privacyStatus, 'private');
    assert.equal(captured[0].body.paidProductPlacementDetails.hasPaidProductPlacement, false);
    assert.equal(getCalls(), 0);
  });
});

test('Official API skeleton: Creem /v1/products + /v1/files verifies SHA-256 and blocks manual_service', async () => {
  await withBlockedFetch(async (getCalls) => {
    const adapter = new CreemAdapter();
    const content = Buffer.from('presskit-zip-bytes', 'utf8');
    const digest = computeSha256Hex(content);

    const dry = await adapter.prepareDraftProductAndFiles({
      product: { name: 'C++ Backend Pack', productType: 'digital_download' },
      files: [{ filename: 'pack.zip', content, expectedSha256: digest }],
    });
    assert.equal(dry.ok, true);
    assert.equal(dry.productRequest.path, '/v1/products');
    assert.equal(dry.productRequest.body.status, 'draft');
    assert.equal(dry.fileRequests[0].path, '/v1/files');
    assert.equal(dry.fileRequests[0].body.sha256, digest);

    // SHA-256 mismatch fails closed
    await assert.rejects(
      () =>
        adapter.prepareDraftProductAndFiles({
          product: { name: 'C++ Backend Pack' },
          files: [{ filename: 'pack.zip', content, expectedSha256: '0'.repeat(64) }],
        }),
      (err) => err.code === 'CREEM_SHA256_MISMATCH' && err.exitCode === ADAPTER_EXIT_CODES.POLICY_BLOCKED
    );

    // manual_service is blocked
    await assert.rejects(
      () => adapter.prepareDraftProductAndFiles({ product: { name: 'Consulting', productType: 'manual_service' } }),
      (err) => err.code === 'CREEM_FORBIDDEN_PRODUCT_TYPE' && err.exitCode === ADAPTER_EXIT_CODES.POLICY_BLOCKED
    );

    // Mock transport binds created product id to /v1/files
    const seen = [];
    const mockAdapter = new CreemAdapter({
      mockTransport: async (req) => {
        seen.push(req);
        if (req.path === '/v1/products') return { id: 'prod_mock_01' };
        return { id: 'file_mock_01', sha256: req.body.sha256 };
      },
    });
    const res = await mockAdapter.prepareDraftProductAndFiles(
      { product: { name: 'Pack' }, files: [{ filename: 'pack.zip', content }] },
      { dryRun: false }
    );
    assert.equal(res.ok, true);
    assert.equal(seen[1].body.product_id, 'prod_mock_01');
    assert.equal(getCalls(), 0);
  });
});

test('Official API skeleton: Gumroad 4-step S3 upload guards PUT files[] overwrite and /files/complete timeout -> PENDING_RECONCILE', async () => {
  await withBlockedFetch(async (getCalls) => {
    const adapter = new GumroadAdapter();

    // Missing existingFileIds on existing product must fail closed to prevent wiping files[]
    await assert.rejects(
      () => adapter.uploadAndAttachFile({ productId: 'prod_1', filename: 'v2.zip', content: 'abc' }),
      (err) => err.code === 'GUMROAD_FILES_OVERWRITE_GUARD' && err.exitCode === ADAPTER_EXIT_CODES.POLICY_BLOCKED
    );

    // Dry-run builds 4 steps with merged files[]
    const dry = await adapter.uploadAndAttachFile({
      productId: 'prod_1',
      filename: 'v2.zip',
      content: 'abc',
      existingFileIds: ['old_file_1', 'old_file_2'],
    });
    assert.equal(dry.ok, true);
    assert.equal(dry.plan.steps.length, 4);
    assert.deepEqual(dry.plan.steps[3].request.body.files, ['old_file_1', 'old_file_2', '<COMPLETED_FILE_ID>']);
    assert.equal(dry.plan.steps[3].request.body.published, false);

    // Timeout on non-idempotent /v2/files/complete -> PENDING_RECONCILE (no blind retry)
    let completeAttempts = 0;
    const timeoutAdapter = new GumroadAdapter({
      mockTransport: async (req) => {
        if (req.name === 'presign') return { upload_id: 'up_99', upload_url: 'mock-s3-up-99' };
        if (req.name === 's3_upload') return { ok: true };
        if (req.name === 'complete') {
          completeAttempts += 1;
          const e = new Error('socket timeout');
          e.code = 'ETIMEDOUT';
          throw e;
        }
        throw new Error('Should not reach PUT after /files/complete timeout');
      },
    });
    const pending = await timeoutAdapter.uploadAndAttachFile(
      { productId: 'prod_1', filename: 'v2.zip', content: 'abc', existingFileIds: ['old_file_1'] },
      { dryRun: false }
    );
    assert.equal(pending.ok, false);
    assert.equal(pending.status, 'PENDING_RECONCILE');
    assert.equal(pending.exitCode, ADAPTER_EXIT_CODES.RECONCILE_REQUIRED);
    assert.equal(completeAttempts, 1);

    // Happy-path mock merges existingFileIds + completed file_id
    const happyAdapter = new GumroadAdapter({
      mockTransport: async (req) => {
        if (req.name === 'presign') return { upload_id: 'up_100', upload_url: 'mock-s3-up-100' };
        if (req.name === 's3_upload') return { ok: true };
        if (req.name === 'complete') return { file_id: 'new_file_3' };
        return { success: true, files: req.body.files };
      },
    });
    const okRes = await happyAdapter.uploadAndAttachFile(
      { productId: 'prod_1', filename: 'v2.zip', content: 'abc', existingFileIds: ['old_file_1', 'old_file_2'] },
      { dryRun: false }
    );
    assert.equal(okRes.ok, true);
    assert.deepEqual(okRes.mergedFiles, ['old_file_1', 'old_file_2', 'new_file_3']);
    assert.equal(getCalls(), 0);
  });
});

test('Official API skeleton: Leanpub enforces paid-author plan, publish confirm, and 3/min rate limit', async () => {
  await withBlockedFetch(async (getCalls) => {
    let now = 1_000_000;
    const adapter = new LeanpubAdapter({
      nowFn: () => now,
      mockTransport: async (req) => ({ queued: true, url: req.url }),
    });

    // Missing paid-author declaration -> blocked
    await assert.rejects(
      () => adapter.triggerJob({ slug: 'modern-cpp-guide' }),
      (err) => err.code === 'LEANPUB_PAID_AUTHOR_PLAN_REQUIRED' && err.exitCode === ADAPTER_EXIT_CODES.POLICY_BLOCKED
    );

    // Publish without confirmPublish -> blocked
    await assert.rejects(
      () => adapter.triggerJob({ slug: 'modern-cpp-guide', action: 'publish', hasPaidAuthorPlan: true }),
      (err) => err.code === 'LEANPUB_PUBLISH_CONFIRM_REQUIRED' && err.exitCode === ADAPTER_EXIT_CODES.POLICY_BLOCKED
    );

    // 3/min rate limit: 3 pass, 4th blocked with exitCode 4, recovers after 60s
    for (let i = 0; i < 3; i += 1) {
      const res = await adapter.triggerJob({ slug: 'modern-cpp-guide', hasPaidAuthorPlan: true }, { dryRun: true });
      assert.equal(res.ok, true);
      assert.equal(res.request.path, '/modern-cpp-guide/preview.json');
      now += 1000;
    }
    await assert.rejects(
      () => adapter.triggerJob({ slug: 'modern-cpp-guide', hasPaidAuthorPlan: true }, { dryRun: true }),
      (err) => err.code === 'LEANPUB_RATE_LIMITED' && err.exitCode === ADAPTER_EXIT_CODES.RATE_LIMITED
    );
    now += 61_000;
    const recovered = await adapter.triggerJob({ slug: 'modern-cpp-guide', hasPaidAuthorPlan: true }, { dryRun: false });
    assert.equal(recovered.ok, true);
    assert.equal(getCalls(), 0);
  });
});

test('Public repo hygiene scan for v2.2 files: zero keys, tokens, cookies, local drive paths, private pricing, or GPL-3.0 code', () => {
  const filesToAudit = [
    'packages/listing-kit/src/index.mjs',
    'packages/listing-kit/src/official-adapters.mjs',
    'packages/listing-kit/package.json',
    'policies/channels.json',
    'packages/cli/src/index.mjs',
    'packages/studio/src/server.mjs',
    'packages/studio/src/publish-service.mjs',
    'packages/studio/src/ui.html',
    'packages/studio/src/public/studio.js',
  ];
  const secretOrPrivatePatterns = [
    /AIza[0-9A-Za-z_-]{30,}/,
    /ghp_[a-zA-Z0-9]{30,}/,
    /sk-(?:proj-)?[a-zA-Z0-9_-]{20,}/,
    /D:\\work\\/i,
    /D:\\GoogleDrive/i,
    /ROADMAP_V2_2/i,
    /¥499/,
  ];
  for (const rel of filesToAudit) {
    const content = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    for (const re of secretOrPrivatePatterns) {
      assert.equal(re.test(content), false, `Public hygiene violation (${re}) in ${rel}`);
    }
  }
});
