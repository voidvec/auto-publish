import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AuthError, EXIT_CODES, PLATFORM_LOCK_STATUS, SQLITE_STATES, SqliteStore } from '@auto-publish/publisher-core';
import {
  WechatDraftAdapter,
  detectBaoyuWechatSkillDir,
  parseWechatMediaId,
} from '../packages/wechat-adapter/src/index.mjs';
import { PublishService } from '../packages/studio/src/publish-service.mjs';

async function safeRm(dir) {
  try {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 30 });
  } catch {
    // ignore transient Windows SQLite WAL handle delay
  }
}

async function makeMockSkillDir(baseDir) {
  const skillDir = path.join(baseDir, 'baoyu-post-to-wechat');
  const scriptsDir = path.join(skillDir, 'scripts');
  await fs.mkdir(scriptsDir, { recursive: true });
  await fs.writeFile(path.join(scriptsDir, 'wechat-api.ts'), '// mock', 'utf8');
  await fs.writeFile(path.join(scriptsDir, 'wechat-article.ts'), '// mock', 'utf8');
  return skillDir;
}

test('WeChat Adapter-1: parseWechatMediaId 解析 JSON 与文本格式 + 技能目录自动检测', async () => {
  assert.equal(parseWechatMediaId('{"media_id":"wx_media_1234567890"}'), 'wx_media_1234567890');
  assert.equal(parseWechatMediaId('✓ Draft saved to WeChat Official Account\nmedia_id: AbC_987654321'), 'AbC_987654321');
  assert.equal(parseWechatMediaId('no id here'), null);

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wechat-skill-detect-'));
  try {
    const skillDir = await makeMockSkillDir(dir);
    const detected = detectBaoyuWechatSkillDir(skillDir);
    assert.equal(detected.found, true);
    assert.ok(detected.apiScript.endsWith('wechat-api.ts'));
    assert.ok(detected.articleScript.endsWith('wechat-article.ts'));
  } finally {
    await safeRm(dir);
  }
});

test('WeChat Adapter-2: api / remote-api / browser 三模式实盘参数拼装与错误分类（40164 / 40001 / timeout）', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wechat-adapter-live-'));
  try {
    const skillDir = await makeMockSkillDir(dir);
    const mdPath = path.join(dir, 'post.md');
    await fs.writeFile(mdPath, '# Hello WeChat\n\nBody content.\n', 'utf8');

    const captured = [];
    const adapter = new WechatDraftAdapter({ skillDir, method: 'remote-api', theme: 'grace', color: 'blue' });
    const res = await adapter.pushDraft({
      dryRun: false,
      markdownPath: mdPath,
      title: 'Drogon 协程实战',
      summary: '一文讲透现代 C++20 异步框架。',
      execImpl: async (cmd, args) => {
        captured.push({ cmd, args });
        return { stdout: '✓ Draft saved\nmedia_id: wx_draft_media_001\n', stderr: '' };
      },
    });
    assert.equal(res.ok, true);
    assert.equal(res.simulated, false);
    assert.equal(res.draftId, 'wx_draft_media_001');
    assert.ok(captured[0].args.includes('--theme'));
    assert.ok(captured[0].args.includes('grace'));
    assert.ok(captured[0].args.includes('--remote'));

    // 40164 IP allowlist error
    await assert.rejects(
      () =>
        adapter.pushDraft({
          dryRun: false,
          markdownPath: mdPath,
          execImpl: async () => {
            throw new Error('errcode 40164: invalid ip 1.2.3.4 not in whitelist');
          },
        }),
      (err) => err.exitCode === EXIT_CODES.POLICY_BLOCKED && err.issues?.some((i) => i.code === 'WECHAT_IP_NOT_ALLOWLISTED')
    );

    // 40001 invalid credential -> AuthError (Exit Code 2)
    await assert.rejects(
      () =>
        adapter.pushDraft({
          dryRun: false,
          markdownPath: mdPath,
          execImpl: async () => {
            throw new Error('errcode 40001: invalid appsecret');
          },
        }),
      (err) => err instanceof AuthError && err.code === 'WECHAT_AUTH_FAILED'
    );

    // Timeout -> ReconcileRequiredError (Exit Code 5)
    await assert.rejects(
      () =>
        adapter.pushDraft({
          dryRun: false,
          markdownPath: mdPath,
          execImpl: async () => {
            const e = new Error('Command timed out');
            e.killed = true;
            throw e;
          },
        }),
      (err) => err.exitCode === EXIT_CODES.RECONCILE_REQUIRED && err.code === 'WECHAT_TIMEOUT_RECONCILE'
    );
  } finally {
    await safeRm(dir);
  }
});

test('WeChat Adapter-3: Studio 端到端预检（拦截 SVG 图）、实盘推草稿箱落库 media_id 与 40001 自动锁平台', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wechat-studio-e2e-'));
  const articlesDir = path.join(dir, 'articles');
  await fs.mkdir(articlesDir, { recursive: true });
  const skillDir = await makeMockSkillDir(dir);

  const svgMd = path.join(articlesDir, 'svg-wechat.md');
  await fs.writeFile(svgMd, '# SVG Test\n\n![bad](./diagram.svg)\n', 'utf8');

  const coverPath = path.join(articlesDir, 'cover.png');
  await fs.writeFile(
    coverPath,
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52])
  );
  const okMd = path.join(articlesDir, 'drogon-wechat.md');
  const rawMd = `---\ntitle: 现代 C++20 Drogon 公众号实战\ndescription: 零拷贝高并发实践\ncover: ./cover.png\n---\n\n正文内容。\n`;
  await fs.writeFile(okMd, rawMd, 'utf8');

  const sourcesPath = path.join(dir, 'sources.json');
  await fs.writeFile(
    sourcesPath,
    JSON.stringify({ sources: [{ id: 'local', name: '测试', root: articlesDir }] }, null, 2),
    'utf8'
  );

  let mode = 'ok';
  const store = new SqliteStore(path.join(dir, 'studio.sqlite'));
  const service = new PublishService({
    store,
    sourcesConfigPath: sourcesPath,
    policiesDir: path.resolve(process.cwd(), 'policies'),
    wechatExecImpl: async () => {
      if (mode === 'auth_fail') {
        throw new Error('errcode 40001 invalid credential');
      }
      return { stdout: '{"media_id":"wx_studio_draft_999"}', stderr: '' };
    },
  });

  try {
    await service.updateSettings({
      defaults: { wechat: { skillDir, method: 'api', theme: 'default' } },
    });

    // 1. SVG image blocked in preflight
    const badPv = await service.previewDraft({ sourceKey: 'local:svg-wechat.md', platforms: ['wechat'] });
    assert.equal(badPv.platforms.wechat.ok, false);
    assert.ok(badPv.platforms.wechat.errors.some((e) => e.code === 'WECHAT_SVG_UNSUPPORTED'));

    // 2. Valid article pushes live draft and records media_id in SQLite
    const pv = await service.previewDraft({ sourceKey: 'local:drogon-wechat.md', platforms: ['wechat'] });
    assert.equal(pv.platforms.wechat.ok, true);

    const batch = await service.startPushBatch({
      sourceKey: 'local:drogon-wechat.md',
      platforms: ['wechat'],
      previewHashes: pv.previewHashes,
      dryRun: false,
    });
    await batch.waitForCompletion();

    const status = service.getBatchStatus(batch.batchId);
    assert.equal(status.jobs[0].stage, 'DONE');
    const rec = store.getRecord('wechat', 'local:drogon-wechat.md');
    assert.equal(rec.state, SQLITE_STATES.DRAFT);
    assert.equal(rec.draft_id, 'wx_studio_draft_999');
    assert.equal(await fs.readFile(okMd, 'utf8'), rawMd);

    // 3. Auth failure locks wechat platform automatically
    mode = 'auth_fail';
    const batch2 = await service.startPushBatch({
      sourceKey: 'local:drogon-wechat.md',
      platforms: ['wechat'],
      previewHashes: pv.previewHashes,
      dryRun: false,
      force: true,
    });
    await batch2.waitForCompletion();
    assert.equal(store.getPlatformLock('wechat').status, PLATFORM_LOCK_STATUS.LOCKED);
  } finally {
    service.close();
    await safeRm(dir);
  }
});
