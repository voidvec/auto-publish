import { EXIT_CODES, redactSecrets } from '@auto-publish/publisher-core';
import { runCli as runJuejinCli } from '@auto-publish/juejin';
import { ZHIHU_CONTRACT, ZhihuDraftAdapter } from '@auto-publish/zhihu';
import { CSDN_CONTRACT, CsdnDraftAdapter } from '@auto-publish/csdn';
import { WECHAT_ADAPTER_CONTRACT, runWechatAdapter } from '@auto-publish/wechat-adapter';

const PLATFORMS = ['juejin', 'zhihu', 'csdn', 'wechat'];

const HELP = `pub - auto-publish 多平台统一发布总入口

用法:
  pub list
  pub juejin [juejin-publish 参数...]
  pub zhihu [--dry-run] [--driver Wechatsync|CdpDraftEnhancer|ZhihuSync]
  pub csdn [--dry-run] [--enable-toc]
  pub wechat --markdown <file.md> [--account <alias>] [--dry-run]

示例:
  node packages/cli/bin/pub.mjs juejin --markdown ./packages/juejin/examples/sample-article.md --taxonomy ./packages/juejin/examples/juejin-taxonomy.sample.json --dry-run
`;

export async function runPubCli(argv = process.argv.slice(2)) {
  const [platform, ...rest] = argv;
  if (!platform || platform === '--help' || platform === '-h') {
    process.stdout.write(HELP);
    return EXIT_CODES.OK;
  }
  if (platform === 'list') {
    process.stdout.write(`${JSON.stringify({ ok: true, platforms: PLATFORMS }, null, 2)}\n`);
    return EXIT_CODES.OK;
  }

  try {
    if (platform === 'juejin') {
      return await runJuejinCli(rest);
    }
    if (platform === 'zhihu') {
      const adapter = new ZhihuDraftAdapter();
      const dryRun = !rest.includes('--no-dry-run');
      const res = await adapter.pushDraft({ dryRun });
      process.stdout.write(`${JSON.stringify({ ...res, contract: ZHIHU_CONTRACT }, null, 2)}\n`);
      return EXIT_CODES.OK;
    }
    if (platform === 'csdn') {
      const adapter = new CsdnDraftAdapter();
      const dryRun = !rest.includes('--no-dry-run');
      const enableToc = rest.includes('--enable-toc');
      const res = await adapter.pushDraft({ dryRun, enableToc, content: '' });
      process.stdout.write(`${JSON.stringify({ ...res, contract: CSDN_CONTRACT }, null, 2)}\n`);
      return EXIT_CODES.OK;
    }
    if (platform === 'wechat') {
      const mdIdx = rest.indexOf('--markdown');
      const markdownPath = mdIdx >= 0 ? rest[mdIdx + 1] : null;
      if (!markdownPath) {
        process.stdout.write(`${JSON.stringify({ ok: true, contract: WECHAT_ADAPTER_CONTRACT, note: '传入 --markdown <path> 可生成外部 baoyu-post-to-wechat 调用描述符。' }, null, 2)}\n`);
        return EXIT_CODES.OK;
      }
      const res = await runWechatAdapter({
        markdownPath,
        dryRun: !rest.includes('--no-dry-run'),
      });
      process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
      return EXIT_CODES.OK;
    }

    process.stderr.write(`${JSON.stringify({ ok: false, exitCode: EXIT_CODES.ERROR, message: `未知平台: ${platform}（支持: ${PLATFORMS.join(', ')}）` }, null, 2)}\n`);
    return EXIT_CODES.ERROR;
  } catch (err) {
    const exitCode = typeof err?.exitCode === 'number' ? err.exitCode : EXIT_CODES.ERROR;
    process.stderr.write(`${JSON.stringify({ ok: false, exitCode, code: err?.code || 'ERROR', message: redactSecrets(err?.message || String(err)) }, null, 2)}\n`);
    return exitCode;
  }
}
