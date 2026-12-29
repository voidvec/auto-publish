import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  EXIT_CODES,
  SqliteStore,
  SQLITE_STATES,
  PLATFORM_LOCK_STATUS,
  normalizeSourceKey,
  diagnosePublishError,
  assertPathWithinRoots,
  assertSafeImageFile,
  runWechatsyncDraft,
  buildPlatformDraftUrl,
  AuthError,
  ReconcileRequiredError,
  PolicyBlockedError,
} from '@auto-publish/publisher-core';
import { JuejinDraftWriter } from '../packages/juejin/src/adapter/juejin-draft-writer.mjs';

test('SqliteStore (WAL)：实体主键 (platform, source_key) 改字不丢 draft_id 且不绕过 PENDING_RECONCILE', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'auto-publish-sqlite-'));
  const dbPath = path.join(tmpDir, 'auto-publish.db');
  const storeA = new SqliteStore(dbPath);
  const storeB = new SqliteStore(dbPath);

  const key = normalizeSourceKey('drogon-week1', path.join(tmpDir, '01-article.md'), tmpDir);
  assert.ok(key.startsWith('drogon-week1:'));

  // 1. First push creates draft
  assert.equal(storeA.evaluateRecord('juejin', key, 'hash-v1').action, 'create_draft');
  storeA.upsertRecord({
    platform: 'juejin',
    source_key: key,
    source_path: path.join(tmpDir, '01-article.md'),
    title: '初稿标题',
    raw_hash: 'raw-v1',
    content_hash: 'hash-v1',
    state: SQLITE_STATES.DRAFT,
    draft_id: '7722793738465394698',
    draft_url: buildPlatformDraftUrl('juejin', '7722793738465394698'),
  });

  // 2. Concurrent second handle sees same record; unchanged content skips
  const skipEval = storeB.evaluateRecord('juejin', key, 'hash-v1');
  assert.equal(skipEval.action, 'skip_unchanged_draft');
  assert.equal(skipEval.record.draft_id, '7722793738465394698');

  // 3. Edit 1 char (hash-v2) -> MUST update existing draft_id, NOT create duplicate
  const updateEval = storeB.evaluateRecord('juejin', key, 'hash-v2');
  assert.equal(updateEval.action, 'update_draft');
  assert.equal(updateEval.record.draft_id, '7722793738465394698');

  // 4. Overrides bound to source_key survive source edits
  storeA.saveOverrides('juejin', key, { category: '后端', tags: ['C++', '人工智能', '后端'] });
  assert.deepEqual(storeB.getOverrides('juejin', key).tags, ['C++', '人工智能', '后端']);

  // 5. PENDING_RECONCILE cannot be bypassed by editing content
  storeA.upsertRecord({ platform: 'juejin', source_key: key, state: SQLITE_STATES.PENDING_RECONCILE });
  assert.equal(storeB.evaluateRecord('juejin', key, 'hash-v3').action, 'blocked_reconcile');

  storeB.reconcileRecord('juejin', key, { resolution: 'draft', remoteId: '7722793738465394698' });
  assert.equal(storeA.getRecord('juejin', key).state, SQLITE_STATES.DRAFT);

  // 6. Platform locks & redacted audit logs
  storeA.lockPlatform('zhihu', {
    reasonCode: 'AUTH_OR_CAPTCHA_REQUIRED',
    reasonMessage: 'cookie=secret1234567890 triggered captcha',
  });
  const lock = storeB.getPlatformLock('zhihu');
  assert.equal(lock.status, PLATFORM_LOCK_STATUS.LOCKED);
  assert.equal(lock.reason_message.includes('secret1234567890'), false);

  storeA.unlockPlatform('zhihu');
  assert.equal(storeB.getPlatformLock('zhihu').status, PLATFORM_LOCK_STATUS.ACTIVE);

  storeA.appendAuditLog({
    jobId: 'job-1',
    platform: 'juejin',
    stage: 'PUSHING',
    exitCode: 0,
    message: 'token=my_super_secret_token_999 pushed ok',
  });
  const logs = storeB.listAuditLogs({ jobId: 'job-1' });
  assert.equal(logs.length, 1);
  assert.equal(logs[0].message.includes('my_super_secret_token_999'), false);

  storeA.close();
  storeB.close();
  await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
});

test('wechatsync-bridge：不传 -t 命令行参数、标题写入编译稿且支持桥接失联诊断码', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'auto-publish-bridge-'));
  const dangerousTitle = 'C++20 & Drogon | std::vector<int> > 0';
  let capturedArgs = [];
  let compiledContent = '';

  const res = await runWechatsyncDraft({
    platform: 'zhihu',
    markdownPath: path.join(tmpDir, 'post.md'),
    compiledDir: tmpDir,
    title: dangerousTitle,
    content: '正文内容',
    token: 'valid-token',
    dryRun: false,
    execImpl: async (_cmd, args) => {
      capturedArgs = args;
      const file = args[args.indexOf('sync') + 1];
      compiledContent = await fs.readFile(file, 'utf8');
      return { exitCode: 0, stdout: 'Synced ok', stderr: '' };
    },
  });

  assert.equal(res.ok, true);
  assert.equal(capturedArgs.includes('-t'), false, '严禁通过 -t 命令行参数拼接不可信标题');
  assert.ok(compiledContent.startsWith(`# ${dangerousTitle}\n\n正文内容`));

  await assert.rejects(
    () =>
      runWechatsyncDraft({
        platform: 'csdn',
        markdownPath: path.join(tmpDir, 'post.md'),
        compiledDir: tmpDir,
        title: 'CSDN 测试',
        content: '正文',
        token: 'valid-token',
        dryRun: false,
        execImpl: async () => ({
          exitCode: 1,
          stdout: '',
          stderr: 'Error: ECONNREFUSED 127.0.0.1:9527 bridge not connected',
        }),
      }),
    (err) => err.code === 'WECHATSYNC_BRIDGE_UNREACHABLE' && err.exitCode === EXIT_CODES.RECONCILE_REQUIRED
  );

  await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
});

test('JuejinDraftWriter：创建草稿遇 HTTP 502 直接转 PENDING_RECONCILE 且禁止重试', async () => {
  let calls = 0;
  const writer = new JuejinDraftWriter({
    creds: { cookie: 'sessionid=fake_cookie_value_123456', alias: 'default' },
    fetchImpl: async () => {
      calls += 1;
      return { status: 502, text: async () => 'Bad Gateway' };
    },
  });

  await assert.rejects(
    () =>
      writer.upsertDraft({
        title: '测试标题',
        content: '测试正文',
        categoryId: '6809637769959178254',
        tagIds: ['6809640447497994253'],
      }),
    (err) => err instanceof ReconcileRequiredError && err.code === 'JUEJIN_5XX_RECONCILE' && err.exitCode === EXIT_CODES.RECONCILE_REQUIRED
  );
  assert.equal(calls, 1);
});

test('sandbox：目录越权拦截与图片魔数校验', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'auto-publish-sandbox-'));
  const allowedDir = path.join(tmpDir, 'allowed');
  const secretDir = path.join(tmpDir, 'secret');
  await fs.mkdir(allowedDir, { recursive: true });
  await fs.mkdir(secretDir, { recursive: true });

  const okMd = path.join(allowedDir, 'doc.md');
  const outsideMd = path.join(secretDir, 'env.txt');
  await fs.writeFile(okMd, '# ok', 'utf8');
  await fs.writeFile(outsideMd, 'SECRET=1', 'utf8');

  const passed = await assertPathWithinRoots(okMd, [allowedDir]);
  assert.ok(passed.realTarget.endsWith('doc.md'));

  await assert.rejects(
    () => assertPathWithinRoots(path.join(allowedDir, '..', 'secret', 'env.txt'), [allowedDir]),
    (err) => err instanceof PolicyBlockedError && err.exitCode === EXIT_CODES.POLICY_BLOCKED
  );

  // Valid PNG header passes
  const validPng = path.join(allowedDir, 'ok.png');
  await fs.writeFile(validPng, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]));
  const imgCheck = await assertSafeImageFile(validPng, [allowedDir]);
  assert.equal(imgCheck.format, 'png');

  // Fake .png containing text is blocked
  const fakePng = path.join(allowedDir, 'fake.png');
  await fs.writeFile(fakePng, 'NOT_A_REAL_PNG_FILE_CONTENT', 'utf8');
  await assert.rejects(
    () => assertSafeImageFile(fakePng, [allowedDir]),
    (err) => err instanceof PolicyBlockedError && err.exitCode === EXIT_CODES.POLICY_BLOCKED
  );

  await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
});

test('ActionableDiagnosis：高频故障全部输出友好中文步骤与快捷动作', () => {
  const bridgeDiag = diagnosePublishError(
    new ReconcileRequiredError('bridge down', { code: 'WECHATSYNC_BRIDGE_UNREACHABLE' }),
    { platform: 'zhihu' }
  );
  assert.equal(bridgeDiag.quickAction.type, 'probe_and_retry');
  assert.ok(bridgeDiag.copyCommand.includes('publish-pilot'));
  assert.ok(bridgeDiag.steps.length >= 2);

  const authDiag = diagnosePublishError(new AuthError('401'), { platform: 'juejin' });
  assert.equal(authDiag.errorCode, 'JUEJIN_AUTH_FAILED');
  assert.equal(authDiag.quickAction.type, 'probe_and_retry');

  const captchaDiag = diagnosePublishError(
    new ReconcileRequiredError('captcha 30003', { code: 'AUTH_OR_CAPTCHA_REQUIRED' }),
    { platform: 'csdn' }
  );
  assert.ok(captchaDiag.title.includes('风控'));
  assert.equal(captchaDiag.quickAction.label, '已过验证，重测并继续');

  const policyDiag = diagnosePublishError(
    new PolicyBlockedError('blocked', [
      { level: 'ERROR', code: 'TAG_NOT_WHITELISTED', message: '标签 "Drogon" 不在白名单内', candidates: ['C++', '后端'] },
    ]),
    { platform: 'juejin' }
  );
  assert.ok(policyDiag.steps[0].includes('C++ / 后端'));
});
