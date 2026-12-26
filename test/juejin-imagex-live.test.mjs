import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AuthError, EXIT_CODES, SqliteStore } from '@auto-publish/publisher-core';
import {
  ImageUploadCache,
  LiveJuejinImageXAdapter,
  computeCrc32Hex,
  signAwsV4,
  uploadLocalImages,
} from '../packages/juejin/src/imagex/index.mjs';
import { PublishService } from '../packages/studio/src/publish-service.mjs';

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
    // ignore transient Windows SQLite WAL handle delay
  }
}

function mockResp(status, data) {
  return {
    status,
    headers: { get: () => null },
    async text() {
      return typeof data === 'string' ? data : JSON.stringify(data);
    },
    async json() {
      return data;
    },
  };
}

test('Juejin ImageX-1: AWS SigV4 签名格式与确定性验证', () => {
  const headers = signAwsV4({
    method: 'GET',
    url: mkUrl('/?Action=ApplyImageUpload&Version=2018-08-01&ServiceId=73owjymdk6'),
    accessKeyId: 'AK_TEST_123',
    secretAccessKey: 'SK_TEST_456',
    sessionToken: 'ST_TEST_789',
    now: new Date('2026-12-26T10:00:00.000Z'),
  });
  assert.equal(headers['x-amz-date'], '20261226T100000Z');
  assert.equal(headers['x-amz-security-token'], 'ST_TEST_789');
  assert.match(
    headers.Authorization,
    /^AWS4-HMAC-SHA256 Credential=AK_TEST_123\/20261226\/cn-north-1\/imagex\/aws4_request, SignedHeaders=host;x-amz-date;x-amz-security-token, Signature=[0-9a-f]{64}$/
  );
});

test('Juejin ImageX-2: 五步实盘链路（STS 缓存、CRC32 直传、201007 自动重试一次、get_img_url）', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'juejin-imagex-'));
  const img1 = path.join(dir, 'a.png');
  const img2 = path.join(dir, 'b.png');
  await fs.writeFile(img1, VALID_PNG);
  await fs.writeFile(img2, Buffer.concat([VALID_PNG, Buffer.from([1, 2, 3, 4])]));

  const calls = [];
  let commitAttempts = 0;
  let receivedCrc = '';

  const mockFetch = async (url, init) => {
    calls.push(`${init.method} ${url}`);
    if (url.includes('/imagex/v2/gen_token')) {
      return mockResp(200, {
        err_no: 0,
        data: {
          token: {
            AccessKeyID: 'AK1',
            SecretAccessKey: 'SK1',
            SessionToken: 'ST1',
            ExpiredTime: new Date(Date.now() + 600_000).toISOString(),
          },
        },
      });
    }
    if (url.includes('Action=ApplyImageUpload')) {
      assert.ok(init.headers.Authorization.startsWith('AWS4-HMAC-SHA256'));
      return mockResp(200, {
        Result: {
          UploadAddress: {
            SessionKey: 'sess-123',
            UploadHosts: [TEST_HOST],
            StoreInfos: [{ StoreUri: 'tos-cn-i-73owjymdk6/test-img', Auth: 'store-auth-xyz' }],
          },
        },
      });
    }
    if (url.includes('/tos-cn-i-73owjymdk6/test-img')) {
      receivedCrc = init.headers['Content-CRC32'];
      assert.equal(init.headers.Authorization, 'store-auth-xyz');
      return mockResp(200, { code: 2000, message: 'ok' });
    }
    if (url.includes('Action=CommitImageUpload')) {
      commitAttempts += 1;
      if (commitAttempts === 1) {
        return mockResp(502, { ResponseMetadata: { Error: { Code: '201007', Message: 'bad gateway' } } });
      }
      return mockResp(200, { Result: { Results: [{ Uri: 'tos-cn-i-73owjymdk6/test-img' }] } });
    }
    if (url.includes('/imagex/v2/get_img_url')) {
      assert.ok(url.includes('img_type=private'));
      return mockResp(200, {
        err_no: 0,
        data: { main_url: mkUrl('/signed-test.png') },
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  try {
    const adapter = new LiveJuejinImageXAdapter({
      creds: { cookie: 'sessionid=abc; __tea_cookie_tokens_2608=7123456789012345678' },
      fetchImpl: mockFetch,
    });
    const cache = new ImageUploadCache(path.join(dir, 'img-cache.json'));
    const res = await uploadLocalImages(
      [
        { src: './a.png', isLocal: true },
        { src: './b.png', isLocal: true },
      ],
      {
        baseDir: dir,
        allowedRoots: [dir],
        dryRun: false,
        adapter,
        cache,
        concurrency: 1,
      }
    );

    assert.equal(res.allSucceeded, true);
    assert.equal(res.urlMap['./a.png'], mkUrl('/signed-test.png'));
    assert.equal(receivedCrc, computeCrc32Hex(Buffer.concat([VALID_PNG, Buffer.from([1, 2, 3, 4])])));
    assert.equal(calls.filter((c) => c.includes('/gen_token')).length, 1);
    assert.equal(calls.filter((c) => c.includes('CommitImageUpload')).length, 3);

    const callsBefore = calls.length;
    const cachedRes = await uploadLocalImages([{ src: './a.png', isLocal: true }], {
      baseDir: dir,
      allowedRoots: [dir],
      dryRun: false,
      adapter,
      cache,
    });
    assert.equal(cachedRes.results[0].status, 'cache_hit');
    assert.equal(calls.length, callsBefore);
  } finally {
    await safeRm(dir);
  }
});

test('Juejin ImageX-3: 伪造魔数图片与越权路径被 Fail-closed 阻断 + gen_token 401 抛 AuthError', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'juejin-imagex-sec-'));
  const fakePng = path.join(dir, 'fake.png');
  await fs.writeFile(fakePng, Buffer.from('not a real png file at all'), 'utf8');

  try {
    const adapter = new LiveJuejinImageXAdapter({
      creds: { cookie: 'sessionid=expired' },
      fetchImpl: async () => mockResp(401, { err_no: 403, err_msg: '未登录' }),
    });

    const badMagic = await uploadLocalImages([{ src: './fake.png', isLocal: true }], {
      baseDir: dir,
      allowedRoots: [dir],
      dryRun: false,
      adapter,
      cache: new ImageUploadCache(path.join(dir, 'c.json')),
    });
    assert.equal(badMagic.allSucceeded, false);
    assert.ok(badMagic.results[0].error.includes('魔数校验失败'));

    const realPng = path.join(dir, 'real.png');
    await fs.writeFile(realPng, VALID_PNG);
    await assert.rejects(
      () =>
        uploadLocalImages([{ src: './real.png', isLocal: true }], {
          baseDir: dir,
          allowedRoots: [dir],
          dryRun: false,
          adapter,
          cache: new ImageUploadCache(path.join(dir, 'c2.json')),
        }),
      (err) => err instanceof AuthError && err.exitCode === EXIT_CODES.AUTH_FAILED
    );
  } finally {
    await safeRm(dir);
  }
});

test('Juejin ImageX-4: Studio 端到端带本地图文章预检通过、实盘自动传图改写正文且不修改原稿', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'juejin-imagex-studio-'));
  const articlesDir = path.join(dir, 'articles');
  await fs.mkdir(articlesDir, { recursive: true });
  const imgPath = path.join(articlesDir, 'arch.png');
  await fs.writeFile(imgPath, VALID_PNG);

  const mdPath = path.join(articlesDir, 'drogon-img.md');
  const rawMd = `---\ntitle: Drogon 架构图实战\ncategory: 后端\ntags: [C++, 架构]\nbrief: 本文演示带本地架构图的掘金自动传图草稿发布流程，确保原稿零修改且正文自动替换为 ImageX 链接。\n---\n\n架构如下：\n\n![架构图](./arch.png)\n`;
  await fs.writeFile(mdPath, rawMd, 'utf8');

  const sourcesPath = path.join(dir, 'sources.json');
  await fs.writeFile(
    sourcesPath,
    JSON.stringify({ sources: [{ id: 'local', name: '测试', root: articlesDir }] }, null, 2),
    'utf8'
  );

  const taxPath = path.resolve(process.cwd(), 'packages', 'juejin', 'examples', 'juejin-taxonomy.sample.json');

  let capturedDraftContent = '';
  const fakeWriter = {
    async upsertDraft(payload) {
      capturedDraftContent = payload.content;
      return { draftId: '7777777777777777771', action: 'created' };
    },
  };
  const fakeImageAdapter = {
    async applyImageUpload({ fileName, size }) {
      return { sessionKey: 'sk', storeUri: `uri/${fileName}`, auth: 'a', uploadUrl: mkUrl('/x'), size };
    },
    async uploadImage() {
      return { ok: true };
    },
    async commitImageUpload() {
      return { committed: true, url: mkUrl('/uploaded-arch.png') };
    },
  };

  const prevCookie = process.env.JUEJIN_COOKIE;
  process.env.JUEJIN_COOKIE = 'sessionid=test_cookie_for_imagex';
  const store = new SqliteStore(path.join(dir, 'studio.sqlite'));
  const service = new PublishService({
    store,
    sourcesConfigPath: sourcesPath,
    taxonomyPath: taxPath,
    policiesDir: path.resolve(process.cwd(), 'policies'),
    imageCachePath: path.join(dir, 'image-cache.json'),
    juejinWriterFactory: () => fakeWriter,
    juejinImageAdapterFactory: () => fakeImageAdapter,
  });

  try {
    const pv = await service.previewDraft({ sourceKey: 'local:drogon-img.md', platforms: ['juejin'] });
    assert.equal(pv.platforms.juejin.ok, true);
    assert.ok(pv.platforms.juejin.warnings.some((w) => w.code === 'JUEJIN_LOCAL_IMAGES_WILL_UPLOAD'));

    const batch = await service.startPushBatch({
      sourceKey: 'local:drogon-img.md',
      platforms: ['juejin'],
      previewHashes: pv.previewHashes,
      dryRun: false,
    });
    await batch.waitForCompletion();

    const status = service.getBatchStatus(batch.batchId);
    assert.equal(status.jobs[0].stage, 'DONE');
    assert.ok(capturedDraftContent.includes(`![架构图](${mkUrl('/uploaded-arch.png')})`));
    assert.equal(await fs.readFile(mdPath, 'utf8'), rawMd);
  } finally {
    if (prevCookie === undefined) delete process.env.JUEJIN_COOKIE;
    else process.env.JUEJIN_COOKIE = prevCookie;
    service.close();
    await safeRm(dir);
  }
});
