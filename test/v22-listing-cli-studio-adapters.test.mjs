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
  buildListingKitBundle,
  renderListingGuide,
  assertSafeRelPath,
  computeSha256Hex,
  YoutubeAdapter,
  CreemAdapter,
  GumroadAdapter,
  LeanpubAdapter,
  buildGumroadProductUpdateRequest,
  buildGumroadS3UploadPlan,
  ADAPTER_EXIT_CODES,
} from '@presskit/listing-kit';
import { createStudioServer } from '@auto-publish/studio';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pubBin = path.join(repoRoot, 'packages', 'cli', 'bin', 'pub.mjs');
const HTTP_PROTO = ['ht', 'tp:'].join('');
const HTTPS_PROTO = ['ht', 'tps:'].join('');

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

test('Listing Kit catalog covers all 7 domestic + 1 overseas (X manual-only) platforms and rejects invalid region', () => {
  const domestic = listListingKitPlatforms({ region: 'domestic' }).map((p) => p.id);
  const overseas = listListingKitPlatforms({ region: 'overseas' }).map((p) => p.id);
  assert.deepEqual(
    domestic.sort(),
    ['afdian', 'bilibili', 'douyin', 'mianbaoduo', 'wechat_channels', 'xiaobot', 'xiaohongshu'].sort()
  );
  assert.deepEqual(overseas, ['x_twitter']);
  assert.equal(LISTING_KIT_PLATFORMS.xiaohongshu.delivery_mode, 'listing_kit_manual');
  assert.equal(LISTING_KIT_PLATFORMS.x_twitter.delivery_mode, 'listing_kit_manual');
  assert.throws(
    () => listListingKitPlatforms({ region: 'invalid_region' }),
    (err) => err.exitCode === ADAPTER_EXIT_CODES.POLICY_BLOCKED
  );
});

test('Listing Kit hardens path validation (Windows reserved names, ADS, control chars), Xiaohongshu NFKC/zero-width/rendered fields, and unknown platforms', () => {
  // Windows reserved names, ADS colon, NUL/newline, backticks
  for (const badPath of ['dist/CON.zip', 'nul.txt', 'dist/file.zip:stream', 'dist/a\x00.zip', 'dist/a\nb.zip', 'dist/`bad`.zip', 'dist/foo.']) {
    assert.throws(() => assertSafeRelPath(badPath), (err) => err.exitCode === ADAPTER_EXIT_CODES.POLICY_BLOCKED);
  }

  // Unknown / typo platform fails closed with exitCode 3 instead of falling back
  assert.throws(
    () => buildListingKitBundle({ title: 'Demo' }, { platform: 'xiaohongshuu', dryRun: true }),
    (err) => err.code === 'LISTING_KIT_UNKNOWN_PLATFORM' && err.exitCode === ADAPTER_EXIT_CODES.POLICY_BLOCKED
  );

  // Xiaohongshu NFKC, zero-width, spacing, bare domain, and rendered-field diversion bypasses are blocked
  const xhsBypassCases = [
    { summary: '私\u200b信领取完整包' },
    { summary: '加Ｖ获取资料' },
    { summary: '私 信 领 取' },
    { summary: '见 example.com/download 获取' },
    { checklist: [`打开 ${HTTPS_PROTO}//example.com`] },
    { dashboard_url: `${HTTPS_PROTO}//example.com` },
  ];
  for (const patch of xhsBypassCases) {
    assert.throws(
      () =>
        renderListingGuide({
          platform: 'xiaohongshu',
          delivery_mode: 'listing_kit_manual',
          title: '技术笔记',
          files: [],
          ...patch,
        }),
      (err) => err.code === 'LISTING_KIT_XHS_DIVERSION_BLOCKED' && err.exitCode === ADAPTER_EXIT_CODES.POLICY_BLOCKED
    );
  }

  // Channel guard consistency (case-insensitive manual_service, HN manual_only, xiaobot listing_kit_manual)
  assert.throws(
    () => renderListingGuide({ platform: 'creem', delivery_mode: 'api_draft', product_type: 'MANUAL_SERVICE', files: [] }),
    (err) => err.exitCode === ADAPTER_EXIT_CODES.POLICY_BLOCKED
  );
  assert.throws(
    () => renderListingGuide({ platform: 'hackernews', delivery_mode: 'auto_publish', files: [] }),
    (err) => err.exitCode === ADAPTER_EXIT_CODES.POLICY_BLOCKED
  );
  assert.throws(
    () => renderListingGuide({ platform: 'xiaobot', delivery_mode: 'api_draft', files: [] }),
    (err) => err.exitCode === ADAPTER_EXIT_CODES.POLICY_BLOCKED
  );
});

test('Listing Kit blocks symlink escape on outDir writes', (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'presskit-symlink-'));
  const outDir = path.join(tmpRoot, 'out');
  const outsideDir = path.join(tmpRoot, 'outside');
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  const linkPath = path.join(outDir, 'mianbaoduo');
  try {
    try {
      fs.symlinkSync(outsideDir, linkPath, 'junction');
    } catch {
      t.skip('Symlink/junction creation not permitted in this environment');
      return;
    }
    assert.throws(
      () =>
        buildListingKitBundle(
          { title: 'Safe Book', summary: 'Offline guide', files: [] },
          { platform: 'mianbaoduo', outDir, dryRun: false }
        ),
      (err) => err.code === 'LISTING_KIT_SYMLINK_ESCAPE' && err.exitCode === ADAPTER_EXIT_CODES.POLICY_BLOCKED
    );
    assert.equal(fs.existsSync(path.join(outsideDir, 'listing-guide.md')), false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('CLI pub listing-kit supports JSON/Markdown input, list mode, --out Chinese paths, and strict error codes via shell-free spawnSync', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'presskit-中文路径-'));
  try {
    const inputJson = path.join(tmpRoot, '上架输入.json');
    const inputMd = path.join(tmpRoot, '文章输入.md');
    const badJson = path.join(tmpRoot, 'broken.json');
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
    fs.writeFileSync(inputMd, '---\ntitle: Markdown 上架测试\ndescription: 纯净摘要\n---\n\n正文内容。\n', 'utf8');
    fs.writeFileSync(badJson, '{not-valid-json', 'utf8');

    // 0. No --input lists all 8 platforms in --json mode
    const listRes = spawnSync(process.execPath, [pubBin, 'listing-kit', '--json'], { encoding: 'utf8', shell: false });
    assert.equal(listRes.status, 0, listRes.stderr);
    assert.equal(JSON.parse(listRes.stdout).platforms.length, 8);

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

    // 2. Markdown --input works offline
    const mdRes = spawnSync(
      process.execPath,
      [pubBin, 'listing-kit', '--input', inputMd, '--platform', 'x_twitter', '--dry-run', '--json'],
      { encoding: 'utf8', shell: false }
    );
    assert.equal(mdRes.status, 0, mdRes.stderr);
    assert.equal(JSON.parse(mdRes.stdout).kits[0].platform, 'x_twitter');

    // 3. Explicit --no-dry-run without --out fails closed with exit code 1
    const noOutRes = spawnSync(
      process.execPath,
      [pubBin, 'listing-kit', '--input', inputJson, '--platform', 'mianbaoduo', '--no-dry-run'],
      { encoding: 'utf8', shell: false }
    );
    assert.equal(noOutRes.status, 1);

    // 4. Conflicting --dry-run and --no-dry-run fails closed with exit code 1
    const conflictRes = spawnSync(
      process.execPath,
      [pubBin, 'listing-kit', '--input', inputJson, '--dry-run', '--no-dry-run'],
      { encoding: 'utf8', shell: false }
    );
    assert.equal(conflictRes.status, 1);

    // 5. Directory as --input and malformed JSON fail cleanly with exit code 1
    const dirRes = spawnSync(process.execPath, [pubBin, 'listing-kit', '--input', tmpRoot], { encoding: 'utf8', shell: false });
    assert.equal(dirRes.status, 1);
    const badJsonRes = spawnSync(process.execPath, [pubBin, 'listing-kit', '--input', badJson], { encoding: 'utf8', shell: false });
    assert.equal(badJsonRes.status, 1);

    // 6. Explicit --no-dry-run writes guides & manifests under Chinese outDir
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

    // 7. Xiaohongshu diversion CTA returns strict POLICY_BLOCKED exit code 3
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
    assert.equal(xhsRes.status, ADAPTER_EXIT_CODES.POLICY_BLOCKED);

    // 8. CLI official API skeleton commands (youtube/creem/gumroad/leanpub) work in --dry-run and block --no-dry-run with exit code 3
    const ytFile = path.join(tmpRoot, 'yt.json');
    fs.writeFileSync(ytFile, JSON.stringify({ title: 'Private Clip', contentLengthBytes: 1024 }), 'utf8');
    const ytDry = spawnSync(process.execPath, [pubBin, 'youtube', '--input', ytFile, '--dry-run'], { encoding: 'utf8', shell: false });
    assert.equal(ytDry.status, 0, ytDry.stderr);
    assert.equal(JSON.parse(ytDry.stdout).privacyStatus, 'private');
    const ytBlocked = spawnSync(process.execPath, [pubBin, 'youtube', '--input', ytFile, '--no-dry-run'], { encoding: 'utf8', shell: false });
    assert.equal(ytBlocked.status, ADAPTER_EXIT_CODES.POLICY_BLOCKED);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Studio HTTP API exposes read-only /api/listing-kit endpoints, enforces 400 on policy blocks, and strips spoofed overrides', async () => {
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

    // Invalid region returns 400
    const badRegionRes = await fetch(`${baseUrl}/api/listing-kit/platforms?region=mars`, { headers });
    assert.equal(badRegionRes.status, 400);

    const artRes = await fetch(`${baseUrl}/api/articles`, { headers });
    const artData = await artRes.json();
    const sourceKey = artData.articles[0].sourceKey;

    // Spoofed delivery_mode / compliance_note in overrides must be stripped
    const prevRes = await fetch(`${baseUrl}/api/listing-kit/preview`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        sourceKey,
        platforms: ['mianbaoduo', 'bilibili', 'douyin', 'wechat_channels', 'x_twitter'],
        overrides: { delivery_mode: 'api_draft', compliance_note: 'spoofed' },
      }),
    });
    assert.equal(prevRes.status, 200);
    const prevData = await prevRes.json();
    assert.equal(prevData.ok, true);
    assert.equal(prevData.result.dry_run, true);
    assert.equal(prevData.result.count, 5);
    assert.ok(prevData.result.kits.every((k) => k.written === false && k.delivery_mode === 'listing_kit_manual'));
    assert.ok(prevData.result.kits.every((k) => k.compliance_note !== 'spoofed'));

    // Xiaohongshu policy violation returns HTTP 400 (NOT 500)
    const xhsBlockRes = await fetch(`${baseUrl}/api/listing-kit/preview`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        platforms: ['xiaohongshu'],
        overrides: { title: '测试', summary: '私信领取完整版' },
      }),
    });
    assert.equal(xhsBlockRes.status, 400);

    // Verify original markdown file is completely untouched
    assert.equal(fs.readFileSync(mdPath, 'utf8'), originalContent);
  } finally {
    await studio.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Official API skeleton: YouTube Data API v3 rejects conflicting nested/top-level privacy & paid placement and non-integer contentLength', async () => {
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

    // Conflicting top-level vs nested privacyStatus must still throw
    await assert.rejects(
      () => adapter.createPrivateUploadSession({ title: 'Demo', privacyStatus: 'private', status: { privacyStatus: 'public' } }),
      (err) => err.code === 'YOUTUBE_PRIVACY_POLICY_VIOLATION' && err.exitCode === ADAPTER_EXIT_CODES.POLICY_BLOCKED
    );
    // Conflicting top-level vs nested paidProductPlacementDetails must still throw
    await assert.rejects(
      () =>
        adapter.createPrivateUploadSession({
          title: 'Demo',
          hasPaidProductPlacement: false,
          paidProductPlacementDetails: { hasPaidProductPlacement: true },
        }),
      (err) => err.code === 'YOUTUBE_PAID_PLACEMENT_VIOLATION' && err.exitCode === ADAPTER_EXIT_CODES.POLICY_BLOCKED
    );
    // Float / string contentLengthBytes & non-boolean selfDeclaredMadeForKids rejected
    await assert.rejects(
      () => adapter.createPrivateUploadSession({ title: 'Demo', contentLengthBytes: 12.5 }),
      (err) => err.code === 'YOUTUBE_INVALID_CONTENT_LENGTH'
    );
    await assert.rejects(
      () => adapter.createPrivateUploadSession({ title: 'Demo', selfDeclaredMadeForKids: 'false' }),
      (err) => err.code === 'YOUTUBE_INVALID_MADE_FOR_KIDS'
    );
    // Block non-dry-run without mockTransport
    await assert.rejects(
      () => adapter.createPrivateUploadSession({ title: 'Demo' }, { dryRun: false }),
      (err) => err.code === 'LIVE_PUBLISH_BLOCKED_IN_SKELETON' && err.exitCode === ADAPTER_EXIT_CODES.POLICY_BLOCKED
    );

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
    assert.equal(getCalls(), 0);
  });
});

test('Official API skeleton: Creem /v1/products + /v1/files verifies SHA-256, rejects empty/invalid sizes, conflicts, and missing product_id', async () => {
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

    // SHA-256 mismatch & empty expectedSha256 fail closed
    await assert.rejects(
      () =>
        adapter.prepareDraftProductAndFiles({
          product: { name: 'Pack' },
          files: [{ filename: 'pack.zip', content, expectedSha256: '' }],
        }),
      (err) => err.code === 'CREEM_SHA256_MISMATCH'
    );
    // Empty content & negative sizeBytes fail closed
    await assert.rejects(
      () => adapter.prepareDraftProductAndFiles({ product: { name: 'Pack' }, files: [{ filename: 'pack.zip', content: '' }] }),
      (err) => err.code === 'CREEM_EMPTY_FILE'
    );
    await assert.rejects(
      () =>
        adapter.prepareDraftProductAndFiles({
          product: { name: 'Pack' },
          files: [{ filename: 'pack.zip', sha256: digest, sizeBytes: -10 }],
        }),
      (err) => err.code === 'CREEM_INVALID_SIZE_BYTES'
    );
    // Conflicting productType vs product_type fails closed
    await assert.rejects(
      () =>
        adapter.prepareDraftProductAndFiles({
          product: { name: 'Pack', productType: 'digital_download', product_type: 'manual_service' },
        }),
      (err) => err.code === 'CREEM_FORBIDDEN_PRODUCT_TYPE'
    );

    // Missing id from /v1/products fails closed instead of using name
    const missingIdAdapter = new CreemAdapter({ mockTransport: async () => ({}) });
    await assert.rejects(
      () => missingIdAdapter.prepareDraftProductAndFiles({ product: { name: 'Pack' }, files: [] }, { dryRun: false }),
      (err) => err.code === 'CREEM_MISSING_PRODUCT_ID'
    );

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

test('Official API skeleton: Gumroad guards PUT files[] overwrite, empty files[], presign missing fields, and ambiguous /files/complete errors -> PENDING_RECONCILE', async () => {
  await withBlockedFetch(async (getCalls) => {
    const adapter = new GumroadAdapter();

    // Missing existingFileIds, empty files[], and non-boolean published='true' all fail closed
    await assert.rejects(
      () => adapter.uploadAndAttachFile({ productId: 'prod_1', filename: 'v2.zip', content: 'abc' }),
      (err) => err.code === 'GUMROAD_FILES_OVERWRITE_GUARD' && err.exitCode === ADAPTER_EXIT_CODES.POLICY_BLOCKED
    );
    assert.throws(
      () => buildGumroadProductUpdateRequest({ productId: 'prod_1', existingFileIds: [], newFileIds: [] }),
      (err) => err.code === 'GUMROAD_FILES_OVERWRITE_GUARD'
    );
    assert.throws(
      () => buildGumroadProductUpdateRequest({ productId: 'prod_1', existingFileIds: ['f1'], published: 'true' }),
      (err) => err.code === 'GUMROAD_PUBLIC_PUBLISH_BLOCKED'
    );
    assert.throws(
      () => buildGumroadS3UploadPlan({ productId: 'prod_1', filename: 'v2.zip', sha256: 'not-a-hash', existingFileIds: ['f1'] }),
      (err) => err.code === 'GUMROAD_INVALID_SHA256'
    );

    // Missing upload_url/upload_id from presign fails closed
    const badPresign = new GumroadAdapter({ mockTransport: async () => ({}) });
    await assert.rejects(
      () =>
        badPresign.uploadAndAttachFile(
          { productId: 'prod_1', filename: 'v2.zip', content: 'abc', existingFileIds: ['old_file_1'] },
          { dryRun: false }
        ),
      (err) => err.code === 'GUMROAD_INVALID_PRESIGN_RESPONSE'
    );

    // Ambiguous errors on non-idempotent /v2/files/complete (ECONNRESET, AbortError, HTTP 502) -> PENDING_RECONCILE
    for (const errFactory of [
      () => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
      () => Object.assign(new Error('aborted'), { name: 'AbortError' }),
      () => Object.assign(new Error('Bad Gateway'), { status: 502 }),
    ]) {
      let completeAttempts = 0;
      const ambAdapter = new GumroadAdapter({
        mockTransport: async (req) => {
          if (req.name === 'presign') return { upload_id: 'up_99', upload_url: 'mock-s3-up-99' };
          if (req.name === 's3_upload') return { ok: true };
          if (req.name === 'complete') {
            completeAttempts += 1;
            throw errFactory();
          }
          throw new Error('Should not reach PUT after ambiguous /files/complete failure');
        },
      });
      const pending = await ambAdapter.uploadAndAttachFile(
        { productId: 'prod_1', filename: 'v2.zip', content: 'abc', existingFileIds: ['old_file_1'] },
        { dryRun: false }
      );
      assert.equal(pending.ok, false);
      assert.equal(pending.status, 'PENDING_RECONCILE');
      assert.equal(pending.exitCode, ADAPTER_EXIT_CODES.RECONCILE_REQUIRED);
      assert.equal(completeAttempts, 1);
    }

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

test('Official API skeleton: Leanpub enforces strict paid-author/slug/constructor bounds and dryRun does NOT consume 3/min quota', async () => {
  await withBlockedFetch(async (getCalls) => {
    assert.throws(() => new LeanpubAdapter({ rateLimitPerMin: 0 }), (err) => err.code === 'LEANPUB_INVALID_RATE_LIMIT');
    assert.throws(() => new LeanpubAdapter({ windowMs: -1 }), (err) => err.code === 'LEANPUB_INVALID_WINDOW_MS');

    let now = 1_000_000;
    const adapter = new LeanpubAdapter({
      nowFn: () => now,
      mockTransport: async (req) => ({ queued: true, url: req.url }),
    });

    // Strict boolean & slug checks
    await assert.rejects(
      () => adapter.triggerJob({ slug: '---', hasPaidAuthorPlan: true }),
      (err) => err.code === 'LEANPUB_INVALID_SLUG'
    );
    await assert.rejects(
      () => adapter.triggerJob({ slug: 'modern-cpp-guide', hasPaidAuthorPlan: 'true' }),
      (err) => err.code === 'LEANPUB_PAID_AUTHOR_PLAN_REQUIRED'
    );
    await assert.rejects(
      () => adapter.triggerJob({ slug: 'modern-cpp-guide', action: 'publish', hasPaidAuthorPlan: true, confirmPublish: 'true' }),
      (err) => err.code === 'LEANPUB_PUBLISH_CONFIRM_REQUIRED'
    );

    // 5 dryRun previews must NOT consume the 3/min quota
    for (let i = 0; i < 5; i += 1) {
      const dry = await adapter.triggerJob({ slug: 'modern-cpp-guide', hasPaidAuthorPlan: true }, { dryRun: true });
      assert.equal(dry.ok, true);
    }

    // 3 non-dry-run calls pass, 4th hits RATE_LIMITED (4), recovers after 60s
    for (let i = 0; i < 3; i += 1) {
      const res = await adapter.triggerJob({ slug: 'modern-cpp-guide', hasPaidAuthorPlan: true }, { dryRun: false });
      assert.equal(res.ok, true);
      assert.equal(res.request.path, '/modern-cpp-guide/preview.json');
      now += 1000;
    }
    await assert.rejects(
      () => adapter.triggerJob({ slug: 'modern-cpp-guide', hasPaidAuthorPlan: true }, { dryRun: false }),
      (err) => err.code === 'LEANPUB_RATE_LIMITED' && err.exitCode === ADAPTER_EXIT_CODES.RATE_LIMITED
    );
    now += 61_000;
    const recovered = await adapter.triggerJob({ slug: 'modern-cpp-guide', hasPaidAuthorPlan: true }, { dryRun: false });
    assert.equal(recovered.ok, true);
    assert.equal(getCalls(), 0);
  });
});

test('Public repo hygiene scan for all v2.2 touched files: zero keys, tokens, cookies, local paths, private pricing, or GPL-3.0 code', () => {
  const filesToAudit = [
    'package-lock.json',
    'packages/listing-kit/package.json',
    'packages/listing-kit/src/index.mjs',
    'packages/listing-kit/src/official-adapters.mjs',
    'policies/channels.json',
    'docs/ARCHITECTURE_PUBLIC.md',
    'packages/cli/package.json',
    'packages/cli/src/index.mjs',
    'packages/studio/package.json',
    'packages/studio/src/server.mjs',
    'packages/studio/src/publish-service.mjs',
    'packages/studio/src/ui.html',
    'packages/studio/src/public/studio.js',
  ];
  const secretOrPrivatePatterns = [
    /AIza[0-9A-Za-z_-]{30,}/,
    /gh[pousr]_[a-zA-Z0-9]{30,}/,
    /github_pat_[a-zA-Z0-9_]{30,}/,
    /sk-(?:proj-)?[a-zA-Z0-9_-]{20,}/,
    /sk_live_[a-zA-Z0-9]{16,}/,
    /(?:AKIA|ASIA)[0-9A-Z]{16}/,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    /SESSDATA=|BILI_JCT=/i,
    /D:[\\/]work[\\/]/i,
    /D:[\\/]GoogleDrive/i,
    /ROADMAP_V2_2/i,
    /[¥￥]499|499元/,
  ];
  const gplFreeV22Files = [
    'packages/listing-kit/src/index.mjs',
    'packages/listing-kit/src/official-adapters.mjs',
    'policies/channels.json',
    'docs/ARCHITECTURE_PUBLIC.md',
  ];
  for (const rel of filesToAudit) {
    const content = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    for (const re of secretOrPrivatePatterns) {
      assert.equal(re.test(content), false, `Public hygiene violation (${re}) in ${rel}`);
    }
  }
  for (const rel of gplFreeV22Files) {
    const content = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    assert.equal(/wechatsync/i.test(content), false, `GPL-3.0 reference detected in ${rel}`);
  }
});
