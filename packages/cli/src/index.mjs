import {
  EXIT_CODES,
  LEDGER_STATES,
  PublishLedger,
  loadMarkdownArticle,
  redactSecrets,
} from '@auto-publish/publisher-core';
import { runCli as runJuejinCli } from '@auto-publish/juejin';
import { ZHIHU_CONTRACT, ZhihuDraftAdapter } from '@auto-publish/zhihu';
import { CSDN_CONTRACT, CsdnDraftAdapter } from '@auto-publish/csdn';
import { WECHAT_ADAPTER_CONTRACT, runWechatAdapter } from '@auto-publish/wechat-adapter';
import { createStudioServer } from '../../studio/src/index.mjs';

const PLATFORMS = ['juejin', 'zhihu', 'csdn', 'wechat'];

const HELP = `pub - auto-publish 多平台统一发布总入口

用法:
  pub list
  pub studio [--port 4318] [--sources <path>] [--db <path>]
  pub juejin [juejin-publish 参数...]
  pub zhihu [--markdown <file.md>] [--dry-run|--no-dry-run] [--driver Wechatsync|CdpDraftEnhancer|ZhihuSync] [--ledger <path>]
  pub csdn [--markdown <file.md>] [--dry-run|--no-dry-run] [--enable-toc] [--ledger <path>]
  pub wechat --markdown <file.md> [--account <alias>] [--dry-run]

示例:
  node packages/cli/bin/pub.mjs juejin --markdown ./packages/juejin/examples/sample-article.md --taxonomy ./packages/juejin/examples/juejin-taxonomy.sample.json --dry-run
`;

function getFlagValue(args, flag) {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  const prefix = `${flag}=`;
  const hit = args.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : null;
}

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
    if (platform === 'studio') {
      const portRaw = getFlagValue(rest, '--port');
      const port = portRaw ? Number(portRaw) : 4318;
      const sourcesConfigPath = getFlagValue(rest, '--sources') || undefined;
      const dbPath = getFlagValue(rest, '--db') || undefined;
      const studio = createStudioServer({ port, sourcesConfigPath, dbPath });
      const info = await studio.listen();
      process.stdout.write(`\nauto-publish Studio 已启动（仅监听 127.0.0.1，只读原稿）\n`);
      process.stdout.write(`打开地址：${info.url}\n`);
      process.stdout.write(`按 Ctrl+C 停止服务。\n\n`);
      await new Promise((resolve) => {
        const shutdown = async () => {
          await studio.close();
          resolve();
        };
        process.once('SIGINT', shutdown);
        process.once('SIGTERM', shutdown);
      });
      return EXIT_CODES.OK;
    }
    if (platform === 'juejin') {
      return await runJuejinCli(rest);
    }
    if (platform === 'zhihu') {
      const driver = getFlagValue(rest, '--driver') || 'Wechatsync';
      const markdownPath = getFlagValue(rest, '--markdown');
      const ledgerPath = getFlagValue(rest, '--ledger');
      const dryRun = !rest.includes('--no-dry-run');
      const article = markdownPath
        ? await loadMarkdownArticle(markdownPath, { stripLeadingComments: true })
        : null;

      const adapter = new ZhihuDraftAdapter({ driver });
      const res = await adapter.pushDraft({
        dryRun,
        markdownPath,
        title: article?.title || '',
        content: article?.body || '',
      });
      if (!dryRun && article) {
        const ledger = new PublishLedger(ledgerPath || undefined);
        await ledger.upsert(`zhihu:${article.fingerprint}`, {
          platform: 'zhihu',
          title: article.title,
          sourcePath: article.sourcePath,
          state: LEDGER_STATES.DRAFT,
          draftId: res.draftId || null,
          draftUrl: res.draftUrl || null,
        });
      }
      process.stdout.write(
        `${JSON.stringify({ ...res, metadataSource: article?.metadataSource || null, contract: ZHIHU_CONTRACT }, null, 2)}\n`
      );
      return EXIT_CODES.OK;
    }
    if (platform === 'csdn') {
      const markdownPath = getFlagValue(rest, '--markdown');
      const ledgerPath = getFlagValue(rest, '--ledger');
      const dryRun = !rest.includes('--no-dry-run');
      const enableToc = rest.includes('--enable-toc');
      const article = markdownPath
        ? await loadMarkdownArticle(markdownPath, { stripLeadingComments: true })
        : null;

      const adapter = new CsdnDraftAdapter();
      const res = await adapter.pushDraft({
        dryRun,
        enableToc,
        markdownPath,
        title: article?.title || '',
        content: article?.body || '',
      });
      if (!dryRun && article) {
        const ledger = new PublishLedger(ledgerPath || undefined);
        await ledger.upsert(`csdn:${article.fingerprint}`, {
          platform: 'csdn',
          title: article.title,
          sourcePath: article.sourcePath,
          state: LEDGER_STATES.DRAFT,
          draftId: res.draftId || null,
          draftUrl: res.draftUrl || null,
        });
      }
      process.stdout.write(
        `${JSON.stringify({ ...res, metadataSource: article?.metadataSource || null, contract: CSDN_CONTRACT }, null, 2)}\n`
      );
      return EXIT_CODES.OK;
    }
    if (platform === 'wechat') {
      const markdownPath = getFlagValue(rest, '--markdown');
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
