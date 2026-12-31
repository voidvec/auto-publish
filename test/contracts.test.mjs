import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  EXIT_CODES,
  loadPolicyConfig,
  assertLoopbackCdpEndpoint,
  buildIsolatedChromeArgs,
  BrowserSecurityError,
} from '@auto-publish/publisher-core';
import { WECHAT_ADAPTER_CONTRACT, buildExternalWechatCommand } from '@auto-publish/wechat-adapter';
import { ZHIHU_CONTRACT, isZhihuLinkAllowed, ZhihuDraftAdapter } from '@auto-publish/zhihu';
import { CSDN_CONTRACT, stripLeadingHtmlComments, prepareCsdnMarkdown, CsdnDraftAdapter } from '@auto-publish/csdn';
import { runPubCli } from '../packages/cli/src/index.mjs';

const POLICIES_DIR = path.resolve(process.cwd(), 'policies');

test('Exit Code 0~5 统一常量契约', () => {
  assert.equal(EXIT_CODES.OK, 0);
  assert.equal(EXIT_CODES.ERROR, 1);
  assert.equal(EXIT_CODES.AUTH_FAILED, 2);
  assert.equal(EXIT_CODES.POLICY_BLOCKED, 3);
  assert.equal(EXIT_CODES.RATE_LIMITED, 4);
  assert.equal(EXIT_CODES.RECONCILE_REQUIRED, 5);
});

test('policies/ 策略文件加载与合并契约（common/juejin/zhihu/csdn）', async () => {
  const juejinPolicy = await loadPolicyConfig(POLICIES_DIR, 'juejin');
  assert.equal(juejinPolicy.require_taxonomy_whitelist, true);
  assert.ok(juejinPolicy.blocked_shortlink_domains.includes('t.cn'));
  assert.ok(juejinPolicy.tech_wx_allowlist.includes('wxwidgets'));

  const zhihuPolicy = await loadPolicyConfig(POLICIES_DIR, 'zhihu');
  assert.equal(zhihuPolicy.require_ai_disclosure_ledger, true);
  assert.ok(Array.isArray(zhihuPolicy.two_hop_link_allowlist));
  assert.equal(zhihuPolicy.two_hop_link_allowlist.length, 0);

  const csdnPolicy = await loadPolicyConfig(POLICIES_DIR, 'csdn');
  assert.equal(csdnPolicy.strip_leading_html_comments, true);
  assert.equal(csdnPolicy.column_allowlist_mode, 'parameterized');
});

test('publisher-core Chrome 136+ 隔离 Profile 与 127.0.0.1 CDP 安全红线', () => {
  const ok = assertLoopbackCdpEndpoint('http://127.0.0.1:9222');
  assert.equal(ok.host, '127.0.0.1');
  assert.equal(ok.port, 9222);

  assert.throws(
    () => assertLoopbackCdpEndpoint('http://0.0.0.0:9222'),
    (err) => err instanceof BrowserSecurityError && err.exitCode === EXIT_CODES.POLICY_BLOCKED
  );
  assert.throws(
    () => assertLoopbackCdpEndpoint('ws://192.168.1.10:9222'),
    (err) => err instanceof BrowserSecurityError && err.exitCode === EXIT_CODES.POLICY_BLOCKED
  );

  const launch = buildIsolatedChromeArgs({ platform: 'juejin', port: 9333 });
  assert.ok(launch.args.some((a) => a.startsWith('--user-data-dir=')));
  assert.ok(launch.args.includes('--remote-debugging-address=127.0.0.1'));
  assert.ok(launch.args.includes('--remote-debugging-port=9333'));
});

test('wechat-adapter 薄壳契约（无上游源码）', () => {
  assert.equal(WECHAT_ADAPTER_CONTRACT.bundlesUpstreamSource, false);
  const cmd = buildExternalWechatCommand({ markdownPath: './examples/demo.md', dryRun: true });
  assert.equal(cmd.command, 'baoyu-post-to-wechat');
  assert.ok(cmd.args.includes('--dry-run'));
});

test('zhihu 空壳契约、两跳外链白名单与非 dry-run RECONCILE_REQUIRED', async () => {
  assert.equal(ZHIHU_CONTRACT.bundlesUpstreamGplSource, false);
  assert.equal(typeof ZHIHU_CONTRACT.supportsRemoteDraft, 'boolean');
  assert.equal(isZhihuLinkAllowed('https://github.com/example/demo', ['github.com/example/*', 'blog.example.com', 'example.github.io']), true);
  assert.equal(isZhihuLinkAllowed('https://blog.example.com/post/1', ['github.com/example/*', 'blog.example.com', 'example.github.io']), true);
  assert.equal(isZhihuLinkAllowed('https://example.github.io/docs', ['github.com/example/*', 'blog.example.com', 'example.github.io']), true);
  assert.equal(isZhihuLinkAllowed('https://example.com/spam'), false);

  const adapter = new ZhihuDraftAdapter();
  const sim = await adapter.pushDraft({ dryRun: true });
  assert.equal(sim.simulated, true);

  await assert.rejects(
    () => adapter.pushDraft({ dryRun: false }),
    (err) => err.exitCode === EXIT_CODES.RECONCILE_REQUIRED
  );
});

test('csdn 空壳契约、顶部 <!-- --> 注释剥离与 --enable-toc', async () => {
  assert.equal(CSDN_CONTRACT.bundlesUpstreamGplSource, false);
  const raw = '<!-- reviewer: internal -->\n<!-- draft note -->\n# 标题\n正文 <!-- keep -->';
  const stripped = stripLeadingHtmlComments(raw);
  assert.equal(stripped.startsWith('# 标题'), true);
  assert.ok(stripped.includes('<!-- keep -->'));

  const withToc = prepareCsdnMarkdown(raw, { enableToc: true });
  assert.equal(withToc.startsWith('@[toc]\n\n# 标题'), true);

  const adapter = new CsdnDraftAdapter();
  await assert.rejects(
    () => adapter.pushDraft({ dryRun: false, content: raw }),
    (err) => err.exitCode === EXIT_CODES.RECONCILE_REQUIRED
  );
});

test('统一 CLI pub <platform> 路由契约', async () => {
  assert.equal(await runPubCli(['list']), EXIT_CODES.OK);
  assert.equal(await runPubCli(['zhihu', '--dry-run']), EXIT_CODES.OK);
  assert.equal(await runPubCli(['csdn', '--dry-run', '--enable-toc']), EXIT_CODES.OK);
  assert.equal(await runPubCli(['wechat', '--markdown', './packages/juejin/examples/sample-article.md', '--dry-run']), EXIT_CODES.OK);
  assert.equal(await runPubCli(['unknown-platform']), EXIT_CODES.ERROR);
});
