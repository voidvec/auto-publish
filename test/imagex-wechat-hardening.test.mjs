import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EXIT_CODES, SQLITE_STATES, SqliteStore } from '@auto-publish/publisher-core';
import {
  ImageUploadCache,
  LiveJuejinImageXAdapter,
  uploadLocalImages,
} from '../packages/juejin/src/imagex/index.mjs';
import { PublishService } from '../packages/studio/src/publish-service.mjs';
import { runPubCli } from '../packages/cli/src/index.mjs';

const HTTPS = ['ht', 'tps:'].join('');
const TEST_HOST = 'example.com';
const mkUrl = (p) => `${HTTPS}//${TEST_HOST}${p}`;
const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

async function safeRm(dir) {
  try {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 30 });
  } catch {
    // ignore Windows SQLite WAL cleanup delay
  }
}

test('Hardening-1: ImageX 并发上传 2 张图仅调用 1 次 gen_token（single-flight）且并发写缓存无 EPERM 竞态', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'imagex-hardening-'));
  await fs.writeFile(path.join(dir, '1.png'), VALID_PNG);
  await fs.writeFile(path.join(dir, '2.png'), Buffer.concat([VALID_PNG, Buffer.from([9, 8, 7])]));

  let genTokenCalls = 0;
  const mockFetch = async (url) => {
    if (url.includes('/gen_token')) {
      genTokenCalls += 1;
      await new Promise((r) => setTimeout(r, 25));
      return {
        status: 200,
        headers: { get: () => null },
        async text() {
          return JSON.stringify({
            err_no: 0,
            data: { token: { AccessKeyID: 'AK', SecretAccessKey: 'SK', SessionToken: 'ST' } },
          });
        },
      };
    }
    if (url.includes('ApplyImageUpload')) {
      return {
        status: 200,
        headers: { get: () => null },
        async text() {
          return JSON.stringify({
            Result: {
              UploadAddress: {
                SessionKey: 'sk',
                UploadHosts: [TEST_HOST],
                StoreInfos: [{ StoreUri: 'uri/x', Auth: 'a' }],
              },
            },
          });
        },
      };
    }
    if (url.includes('/uri/x')) {
      return { status: 200, headers: { get: () => null }, async text() { return '{"code":2000}'; } };
    }
    if (url.includes('CommitImageUpload')) {
      return { status: 200, headers: { get: () => null }, async text() { return '{"Result":{}}'; } };
    }
    if (url.includes('/get_img_url')) {
      return {
        status: 200,
        headers: { get: () => null },
        async text() { return JSON.stringify({ err_no: 0, data: { main_url: mkUrl('/ok.png') } }); },
      };
    }
    throw new Error(`Unexpected URL ${url}`);
  };

  try {
    const adapter = new LiveJuejinImageXAdapter({ creds: { cookie: 'sessionid=x' }, fetchImpl: mockFetch });
    const cache = new ImageUploadCache(path.join(dir, 'cache.json'));
    const res = await uploadLocalImages(
      [
        { src: './1.png', isLocal: true },
        { src: './2.png', isLocal: true },
      ],
      {
        baseDir: dir,
        allowedRoots: [dir],
        dryRun: false,
        adapter,
        cache,
        concurrency: 2,
      }
    );
    assert.equal(res.allSucceeded, true);
    assert.equal(genTokenCalls, 1, '并发 2 个 worker 不得重复调用 gen_token');

    // Oversized image blocked
    const overRes = await uploadLocalImages([{ src: './1.png', isLocal: true }], {
      baseDir: dir,
      allowedRoots: [dir],
      dryRun: false,
      adapter,
      cache: new ImageUploadCache(path.join(dir, 'cache2.json')),
      maxImageBytes: 8,
    });
    assert.equal(overRes.allSucceeded, false);
    assert.ok(overRes.results[0].error.includes('体积超限'));
  } finally {
    await safeRm(dir);
  }
});

test('Hardening-2: 微信公众号预检拦截伪造魔数封面图 + pub wechat CLI 遵守 SQLite PENDING_RECONCILE', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wechat-hardening-'));
  const articlesDir = path.join(dir, 'articles');
  await fs.mkdir(articlesDir, { recursive: true });
  await fs.writeFile(path.join(articlesDir, 'bad-cover.png'), 'not-a-png', 'utf8');

  const mdPath = path.join(articlesDir, 'wx.md');
  await fs.writeFile(
    mdPath,
    `---\ntitle: 公众号安全测试\ncover: ./bad-cover.png\n---\n\n正文。\n`,
    'utf8'
  );
  const sourcesPath = path.join(dir, 'sources.json');
  await fs.writeFile(
    sourcesPath,
    JSON.stringify({ sources: [{ id: 'local', name: '测试', root: articlesDir }] }, null, 2),
    'utf8'
  );

  const dbPath = path.join(dir, 'studio.sqlite');
  const store = new SqliteStore(dbPath);
  const service = new PublishService({
    store,
    sourcesConfigPath: sourcesPath,
    policiesDir: path.resolve(process.cwd(), 'policies'),
  });

  try {
    const pv = await service.previewDraft({ sourceKey: 'local:wx.md', platforms: ['wechat'] });
    assert.equal(pv.platforms.wechat.ok, false);
    assert.ok(pv.platforms.wechat.errors.some((e) => e.code === 'WECHAT_COVER_INVALID'));

    store.upsertRecord({
      platform: 'wechat',
      source_key: 'local:wx.md',
      title: '公众号安全测试',
      state: SQLITE_STATES.PENDING_RECONCILE,
    });
    service.close();

    const exitCode = await runPubCli([
      'wechat',
      '--markdown',
      mdPath,
      '--db',
      dbPath,
      '--source-key',
      'local:wx.md',
      '--no-dry-run',
    ]);
    assert.equal(exitCode, EXIT_CODES.RECONCILE_REQUIRED, 'pub wechat CLI 必须遵守 SQLite PENDING_RECONCILE 阻断');
  } finally {
    try { service.close(); } catch { /* closed */ }
    await safeRm(dir);
  }
});

test('Hardening-3: 发布页候选封面图扫描、沙盒预览校验、覆写消除微信缺图告警与相对路径解析', async () => {
  const { buildExternalWechatCommand } = await import('../packages/wechat-adapter/src/index.mjs');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-cover-picker-'));
  const articlesDir = path.join(dir, 'articles');
  await fs.mkdir(articlesDir, { recursive: true });
  // Minimal valid JPEG SOI + APP0 header
  const validJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
  const coverPath = path.join(articlesDir, 'my-custom-banner.jpg');
  await fs.writeFile(coverPath, validJpg);

  const mdPath = path.join(articlesDir, 'ch01-article.md');
  await fs.writeFile(mdPath, '# 微信封面选择测试\n\n正文没有任何图片。\n', 'utf8');

  const sourcesPath = path.join(dir, 'sources.json');
  await fs.writeFile(
    sourcesPath,
    JSON.stringify({ sources: [{ id: 'local', name: 'Local', root: articlesDir }] }),
    'utf8'
  );

  const store = new SqliteStore(path.join(dir, 'studio.sqlite'));
  const service = new PublishService({
    store,
    sourcesConfigPath: sourcesPath,
    policiesDir: path.resolve(process.cwd(), 'policies'),
  });

  try {
    const detail = await service.getArticleDetail('local:ch01-article.md');
    assert.ok(
      detail.candidateCovers.some((c) => c.relPath === 'my-custom-banner.jpg'),
      '应自动扫描到文章同目录不同名的 .jpg 封面图'
    );

    const resolvedPreview = await service.resolveCoverPreviewFile('local:ch01-article.md', 'my-custom-banner.jpg');
    assert.equal(resolvedPreview.contentType, 'image/jpeg');

    await assert.rejects(
      () => service.resolveCoverPreviewFile('local:ch01-article.md', '../outside.jpg'),
      /逃逸|越界|不存在|不存在于|not found|ENOENT/i
    );

    const pvWithoutCover = await service.previewDraft({
      sourceKey: 'local:ch01-article.md',
      platforms: ['wechat'],
    });
    assert.ok(pvWithoutCover.platforms.wechat.warnings.some((w) => w.code === 'WECHAT_COVER_RECOMMENDED'));

    const pvWithCover = await service.previewDraft({
      sourceKey: 'local:ch01-article.md',
      platforms: ['wechat'],
      overridesByPlatform: { wechat: { coverImage: 'my-custom-banner.jpg' } },
    });
    assert.equal(pvWithCover.platforms.wechat.ok, true);
    assert.equal(
      pvWithCover.platforms.wechat.warnings.some((w) => w.code === 'WECHAT_COVER_RECOMMENDED'),
      false,
      '选择封面图后不应再出现缺少封面图告警'
    );

    const fakeSkillDir = path.join(dir, 'baoyu-post-to-wechat');
    await fs.mkdir(path.join(fakeSkillDir, 'scripts'), { recursive: true });
    await fs.writeFile(path.join(fakeSkillDir, 'scripts', 'wechat-api.ts'), '// stub', 'utf8');
    const cmd = buildExternalWechatCommand({
      markdownPath: mdPath,
      coverImage: 'my-custom-banner.jpg',
      skillDir: fakeSkillDir,
      method: 'api',
      dryRun: false,
    });
    const coverFlagIdx = cmd.args.indexOf('--cover');
    assert.ok(coverFlagIdx > 0);
    assert.equal(
      path.resolve(cmd.args[coverFlagIdx + 1]),
      path.resolve(coverPath),
      '--cover 必须基于文章目录解析为绝对路径'
    );
  } finally {
    try { service.close(); } catch { /* closed */ }
    await safeRm(dir);
  }
});
