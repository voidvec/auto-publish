import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  EXIT_CODES,
  diagnosePublishError,
  pruneCompiledCache,
  runWechatsyncDraft,
} from '@auto-publish/publisher-core';
import { computeWeightedTitleLength, validateCsdnTitle } from '@auto-publish/csdn';
import { exportHexoDraft } from '../packages/hexo/src/index.mjs';
import { probeCanonicalUrl } from '../packages/devto/src/policy.mjs';

test('Wechatsync H1 override: replaces H1 safely with $, BOM, @[toc] indented H1, and preserves ## H2', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-ws-h1-'));
  try {
    // 1. Overridden title containing $& / $$ / $1 + UTF-8 BOM
    const specialTitle = 'Bash $$ 与正则 $& / $1 实战指南';
    const res1 = await runWechatsyncDraft({
      platform: 'csdn',
      markdownPath: path.join(tmpDir, 'a.md'),
      title: specialTitle,
      content: '\uFEFF# 旧标题\n\n正文内容\n\n## 二级标题\n',
      compiledDir: tmpDir,
      token: 'tok_test_123',
      dryRun: false,
      execImpl: async () => ({
        exitCode: 0,
        stdout: '同步成功 https://editor.csdn.net/md?articleId=987654321',
        stderr: '',
      }),
    });
    const compiled1 = await fs.readFile(res1.compiledPath, 'utf8');
    assert.ok(compiled1.startsWith(`# ${specialTitle}\n\n正文内容`), `Expected exact title without $ corruption, got:\n${compiled1}`);
    assert.ok(!compiled1.includes('\uFEFF'), 'BOM should be stripped');
    assert.equal(res1.draftId, '987654321');

    // 2. Leading @[toc] followed by indented H1
    const res2 = await runWechatsyncDraft({
      platform: 'csdn',
      markdownPath: path.join(tmpDir, 'b.md'),
      title: '精简新标题',
      content: '@[toc]\n\n  # 非常非常长的旧标题\n\n正文第二段',
      compiledDir: tmpDir,
      token: 'tok_test_123',
      dryRun: false,
      execImpl: async () => ({
        exitCode: 0,
        stdout: 'ok https://editor.csdn.net/md?articleId=112233',
        stderr: '',
      }),
    });
    const compiled2 = await fs.readFile(res2.compiledPath, 'utf8');
    assert.equal(compiled2, '# 精简新标题\n\n@[toc]\n\n正文第二段');

    // 3. Leading ## H2 must NOT be replaced
    const res3 = await runWechatsyncDraft({
      platform: 'zhihu',
      markdownPath: path.join(tmpDir, 'c.md'),
      title: '知乎标题',
      content: '## 背景介绍\n\n正文',
      compiledDir: tmpDir,
      token: 'tok_test_123',
      dryRun: false,
      execImpl: async () => ({
        exitCode: 0,
        stdout: 'synced https://zhuanlan.zhihu.com/p/55667788/edit',
        stderr: '',
      }),
    });
    const compiled3 = await fs.readFile(res3.compiledPath, 'utf8');
    assert.equal(compiled3, '# 知乎标题\n\n## 背景介绍\n\n正文');
    assert.equal(res3.draftId, '55667788');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('Wechatsync zero-exit policy rejection & sync failure produce dedicated ActionableDiagnosis cards end-to-end', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-ws-diag-'));
  try {
    // 1. Zero-exit content policy rejection -> PolicyBlockedError -> WECHATSYNC_CONTENT_REJECTED card
    let rejectedErr = null;
    try {
      await runWechatsyncDraft({
        platform: 'csdn',
        markdownPath: path.join(tmpDir, 'long.md'),
        title: '短标题',
        content: '正文',
        compiledDir: tmpDir,
        token: 'tok_test_123',
        dryRun: false,
        execImpl: async () => ({
          exitCode: 0,
          stdout: '✗ csdn: 标题过长，请 shorten the title 后重试',
          stderr: '',
        }),
      });
    } catch (err) {
      rejectedErr = err;
    }
    assert.ok(rejectedErr, 'Expected PolicyBlockedError');
    assert.equal(rejectedErr.exitCode, EXIT_CODES.POLICY_BLOCKED);
    const diagRejected = diagnosePublishError(rejectedErr, { platform: 'csdn' });
    assert.equal(diagRejected.errorCode, 'WECHATSYNC_CONTENT_REJECTED');
    assert.equal(diagRejected.severity, 'fix_metadata_or_content');
    assert.equal(diagRejected.quickAction.type, 'edit_overrides');

    // 2. Zero-exit sync failure -> ReconcileRequiredError -> WECHATSYNC_SYNC_FAILED card
    let syncErr = null;
    try {
      await runWechatsyncDraft({
        platform: 'zhihu',
        markdownPath: path.join(tmpDir, 'fail.md'),
        title: '知乎标题',
        content: '正文',
        compiledDir: tmpDir,
        token: 'tok_test_123',
        dryRun: false,
        execImpl: async () => ({
          exitCode: 0,
          stdout: '同步完成: 0 成功, 1 失败 (未找到知乎账号)',
          stderr: '',
        }),
      });
    } catch (err) {
      syncErr = err;
    }
    assert.ok(syncErr, 'Expected ReconcileRequiredError');
    assert.equal(syncErr.exitCode, EXIT_CODES.RECONCILE_REQUIRED);
    assert.equal(syncErr.code, 'WECHATSYNC_SYNC_FAILED');
    const diagSync = diagnosePublishError(syncErr, { platform: 'zhihu' });
    assert.equal(diagSync.errorCode, 'WECHATSYNC_SYNC_FAILED');
    assert.equal(diagSync.severity, 'reconcile_required');
    assert.ok(diagSync.title.includes('知乎'));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('CSDN computeWeightedTitleLength & validateCsdnTitle handle CJK, ASCII, full-width, emoji, and empty strings', () => {
  assert.equal(computeWeightedTitleLength('一'.repeat(50)), 100);
  assert.equal(validateCsdnTitle('一'.repeat(50)).ok, true);
  assert.equal(validateCsdnTitle('一'.repeat(51)).ok, false);
  assert.equal(validateCsdnTitle('一'.repeat(51)).issues[0].code, 'CSDN_TITLE_TOO_LONG');

  assert.equal(computeWeightedTitleLength('a'.repeat(100)), 100);
  assert.equal(validateCsdnTitle('a'.repeat(100)).ok, true);
  assert.equal(validateCsdnTitle('a'.repeat(101)).ok, false);

  // Full-width punctuation & surrogate pair emoji / CJK Ext-B
  assert.equal(computeWeightedTitleLength('《C++》'), 2 + 3 + 2);
  assert.equal(computeWeightedTitleLength('🚀𠮷'), 4);

  // Whitespace / empty / null
  assert.equal(validateCsdnTitle('   \n\t  ').ok, false);
  assert.equal(validateCsdnTitle('   \n\t  ').issues[0].code, 'CSDN_TITLE_MISSING');
  assert.equal(validateCsdnTitle(null).ok, false);
});

test('pruneCompiledCache evicts old/excess generated files while protecting active & unrelated files', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-prune-'));
  try {
    const now = Date.now();
    const oldMs = now - 10 * 24 * 60 * 60 * 1000; // 10 days ago
    const midMs = now - 2 * 60 * 60 * 1000; // 2 hours ago
    const freshMs = now - 60 * 1000; // 1 minute ago (< minKeepAgeMs)

    const fOld = path.join(tmpDir, 'csdn-0000000000000001.md');
    const fMid1 = path.join(tmpDir, 'zhihu-0000000000000002.md');
    const fMid2 = path.join(tmpDir, 'csdn-0000000000000003.md');
    const fFresh = path.join(tmpDir, 'csdn-0000000000000004.md');
    const fExcluded = path.join(tmpDir, 'zhihu-0000000000000005.md');
    const fUnrelated = path.join(tmpDir, 'notes.md');

    await Promise.all([
      fs.writeFile(fOld, 'old'),
      fs.writeFile(fMid1, 'mid1'),
      fs.writeFile(fMid2, 'mid2'),
      fs.writeFile(fFresh, 'fresh'),
      fs.writeFile(fExcluded, 'excluded'),
      fs.writeFile(fUnrelated, 'keep me'),
    ]);

    await fs.utimes(fOld, oldMs / 1000, oldMs / 1000);
    await fs.utimes(fMid1, midMs / 1000, midMs / 1000);
    await fs.utimes(fMid2, (midMs - 1000) / 1000, (midMs - 1000) / 1000);
    await fs.utimes(fFresh, freshMs / 1000, freshMs / 1000);
    await fs.utimes(fExcluded, oldMs / 1000, oldMs / 1000);

    const res = await pruneCompiledCache(tmpDir, {
      maxFiles: 2,
      maxAgeMs: 7 * 24 * 60 * 60 * 1000,
      minKeepAgeMs: 10 * 60 * 1000,
      excludeFileName: path.basename(fExcluded),
      nowMs: now,
    });

    assert.equal(res.deleted, 2); // fOld (age + rank) and fMid2 (rank >= 2)
    const remaining = new Set(await fs.readdir(tmpDir));
    assert.ok(remaining.has('notes.md'), 'unrelated file must never be deleted');
    assert.ok(remaining.has('csdn-0000000000000004.md'), 'fresh file within minKeepAgeMs must be kept');
    assert.ok(remaining.has('zhihu-0000000000000005.md'), 'excluded file must be kept');
    assert.ok(remaining.has('zhihu-0000000000000002.md'), 'rank 1 file within maxFiles must be kept');
    assert.ok(!remaining.has('csdn-0000000000000001.md'), 'old file should be deleted');
    assert.ok(!remaining.has('csdn-0000000000000003.md'), 'excess file should be deleted');

    // Non-existent dir never throws
    const missing = await pruneCompiledCache(path.join(tmpDir, 'does-not-exist'));
    assert.deepEqual(missing, { deleted: 0, kept: 0 });
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('Security regression: Hexo blocks overwrite when existingRecord lacks content_hash and probeCanonicalUrl blocks cross-origin redirects', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-sec-reg-'));
  try {
    const hexoRepo = path.join(tmpDir, 'hexo-blog');
    await fs.mkdir(path.join(hexoRepo, 'source', '_drafts'), { recursive: true });
    await fs.mkdir(path.join(hexoRepo, 'source', '_posts'), { recursive: true });
    await fs.writeFile(path.join(hexoRepo, 'source', '_drafts', 'existing-post.md'), '# 手写草稿内容\n', 'utf8');

    // existingRecord with empty content_hash (e.g., from registerManualPlatformUrl) MUST NOT allow silent overwrite
    await assert.rejects(
      () =>
        exportHexoDraft({
          hexoRepoDir: hexoRepo,
          sourceRoots: [path.join(tmpDir, 'articles')],
          blogCanonicalBaseUrl: 'https://blog.c0ding.cc',
          title: 'Test Post',
          body: 'Body content',
          slug: 'existing-post',
          existingRecord: { platform: 'hexo', source_key: 'default:a.md', content_hash: null },
          force: false,
          dryRun: false,
        }),
      (err) => err?.exitCode === EXIT_CODES.POLICY_BLOCKED && /拒绝静默覆盖/.test(err.message)
    );

    // probeCanonicalUrl rejects cross-origin / HTTP downgrade redirect
    const redirectProbe = await probeCanonicalUrl('https://blog.c0ding.cc/posts/abc/', 'Test Post', {
      fetchImpl: async () => ({
        status: 302,
        headers: new Headers({ location: 'http://127.0.0.1:4318/api/settings' }),
      }),
    });
    assert.equal(redirectProbe.ok, false);
    assert.equal(redirectProbe.reason, 'REDIRECT_CROSS_ORIGIN');

    // probeCanonicalUrl caps response reading without OOM
    const hugeBody = `<html><head><link rel="canonical" href="https://blog.c0ding.cc/posts/abc/"></head><body>${'x'.repeat(500_000)}</body></html>`;
    const cappedProbe = await probeCanonicalUrl('https://blog.c0ding.cc/posts/abc/', 'Test Post', {
      maxBodyBytes: 4096,
      fetchImpl: async () => new Response(hugeBody, { status: 200 }),
    });
    assert.equal(cappedProbe.ok, true);
    assert.equal(cappedProbe.matchedBy, 'rel_canonical');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('CLI parity: pub csdn --markdown blocks overlong weighted title with POLICY_BLOCKED (3)', async () => {
  const { runPubCli } = await import('../packages/cli/src/index.mjs');
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-cli-csdn-'));
  try {
    const mdPath = path.join(tmpDir, 'long-title.md');
    await fs.writeFile(mdPath, `# ${'测'.repeat(55)}\n\n正文内容\n`, 'utf8');
    const code = await runPubCli(['csdn', '--markdown', mdPath, '--dry-run']);
    assert.equal(code, EXIT_CODES.POLICY_BLOCKED);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
