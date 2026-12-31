import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  EXIT_CODES,
  resolveArticleMetadata,
  loadMarkdownArticle,
  buildPlatformDraftUrl,
} from '@auto-publish/publisher-core';
import { ZhihuDraftAdapter } from '@auto-publish/zhihu';
import { CsdnDraftAdapter } from '@auto-publish/csdn';

test('MetadataResolver：无 YAML Frontmatter 时从顶部注释头与 H1 无侵入解析（不改原稿）', async () => {
  const sample = `<!--
平台：稀土掘金（Juejin）
投稿分类：后端
推荐标签：C++、Drogon、人工智能、后端
摘要：这是一段超过一百字的超长摘要测试内容用于验证自动截断逻辑是否生效，它会在不修改任何原始文档的前提下把摘要控制在掘金平台允许的一百字符以内并给出温和告警提醒，同时完整保留原始文档的字节指纹不变以便后续精确审计与幂等核对。
-->

# 用 Claude Code 写 C++20 异步后端：4 个隐蔽坑

正文内容第一段。
`;

  const resolved = resolveArticleMetadata(sample, {
    stripLeadingComments: true,
    stripLeadingH1WhenUnstructured: true,
    clampNonFrontmatterLimits: { maxTagsCount: 3, maxBriefLength: 100 },
  });

  assert.equal(resolved.hasFrontmatter, false);
  assert.equal(resolved.hasCommentMeta, true);
  assert.equal(resolved.metadataSource, 'comment_header+h1');
  assert.equal(resolved.title, '用 Claude Code 写 C++20 异步后端：4 个隐蔽坑');
  assert.equal(resolved.category, '后端');
  assert.deepEqual(resolved.tags, ['C++', 'Drogon', '人工智能']);
  assert.ok(resolved.briefContent.length <= 100);
  assert.equal(resolved.body.startsWith('正文内容第一段。'), true);
  assert.equal(resolved.metadataWarnings.length, 2);
});

test('MetadataResolver：支持运行时覆盖且绝不修改原始 Markdown 文件', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'auto-publish-meta-'));
  const mdPath = path.join(tmpDir, 'raw.md');
  const rawContent = '<!--\n投稿分类：后端\n推荐标签：C++、Drogon\n-->\n\n# 原始标题\n\n正文内容。\n';
  await fs.writeFile(mdPath, rawContent, 'utf8');

  const article = await loadMarkdownArticle(mdPath, {
    overrides: { title: '覆盖后的临时标题', tags: 'C++,架构' },
    stripLeadingComments: true,
  });

  assert.equal(article.title, '覆盖后的临时标题');
  assert.equal(article.category, '后端');
  assert.deepEqual(article.tags, ['C++', '架构']);
  assert.equal(article.metadataSource, 'override');

  const afterDisk = await fs.readFile(mdPath, 'utf8');
  assert.equal(afterDisk, rawContent, '原始文档必须保持逐字节不变');
  await fs.rm(tmpDir, { recursive: true, force: true });
});

test('ZhihuDraftAdapter：两跳外链拦截、Wechatsync 实盘驱动与验证码熔断（Exit Code 5）', async () => {
  const adapter = new ZhihuDraftAdapter({ allowlist: ['github.com/example/*'] });

  await assert.rejects(
    () => adapter.pushDraft({ dryRun: true, content: '非法外链 https://spam.example.com/buy' }),
    (err) => err.exitCode === EXIT_CODES.POLICY_BLOCKED
  );

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'presskit-publish-zhihu-'));
  const okRes = await adapter.pushDraft({
    dryRun: false,
    markdownPath: path.join(tmpDir, 'zhihu.md'),
    compiledDir: tmpDir,
    title: '知乎测试标题',
    content: '合规链接 https://github.com/example/demo-skills',
    token: 'test-bridge-token',
    execImpl: async () => ({
      exitCode: 0,
      stdout: 'Draft synced: https://zhuanlan.zhihu.com/p/123456/edit',
      stderr: '',
    }),
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.simulated, false);
  assert.equal(okRes.draftUrl, 'https://zhuanlan.zhihu.com/p/123456/edit');

  await assert.rejects(
    () =>
      adapter.pushDraft({
        dryRun: false,
        markdownPath: path.join(tmpDir, 'zhihu.md'),
        compiledDir: tmpDir,
        title: '知乎测试标题',
        content: '合规正文',
        token: 'test-bridge-token',
        execImpl: async () => ({
          exitCode: 1,
          stdout: '',
          stderr: 'HTTP 403 captcha required (30003)',
        }),
      }),
    (err) => err.exitCode === EXIT_CODES.RECONCILE_REQUIRED
  );

  await fs.rm(tmpDir, { recursive: true, force: true });
});

test('CsdnDraftAdapter：缺少 Token 抛 Exit Code 2，实盘剥离顶部注释写入临时编译文件', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'auto-publish-csdn-'));
  const adapter = new CsdnDraftAdapter();

  await assert.rejects(
    () =>
      adapter.pushDraft({
        dryRun: false,
        markdownPath: path.join(tmpDir, 'csdn.md'),
        compiledDir: tmpDir,
        title: 'CSDN 测试',
        content: '<!-- 内部注释 -->\n正文内容',
        token: '',
        execImpl: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
      }),
    (err) => err.exitCode === EXIT_CODES.AUTH_FAILED
  );

  let compiledFileRead = '';
  const res = await adapter.pushDraft({
    dryRun: false,
    markdownPath: path.join(tmpDir, 'csdn.md'),
    compiledDir: tmpDir,
    title: 'CSDN 测试',
    content: '<!-- 内部注释 -->\n正文内容',
    token: 'test-token',
    execImpl: async (_cmd, args) => {
      const syncIdx = args.indexOf('sync');
      const targetFile = args[syncIdx + 1];
      compiledFileRead = await fs.readFile(targetFile, 'utf8');
      return { exitCode: 0, stdout: 'Synced to CSDN draft successfully', stderr: '' };
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.draftUrl, buildPlatformDraftUrl('csdn', null));
  assert.equal(compiledFileRead.includes('内部注释'), false);
  assert.ok(compiledFileRead.includes('正文内容'));
  await fs.rm(tmpDir, { recursive: true, force: true });
});
