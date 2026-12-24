import path from 'node:path';
import { EXIT_CODES, PublishCoreError } from '@auto-publish/publisher-core';

export const WECHAT_ADAPTER_CONTRACT = Object.freeze({
  platform: 'wechat',
  upstreamTool: 'baoyu-post-to-wechat',
  integrationMode: 'external-command-wrapper',
  bundlesUpstreamSource: false,
  supportsRemoteDraft: true,
  defaultDryRun: true,
});

/**
 * Build command descriptor for invoking an externally installed baoyu-post-to-wechat skill/CLI.
 * Does NOT bundle or copy any upstream source code.
 */
export function buildExternalWechatCommand(options = {}) {
  if (!options.markdownPath) {
    throw new PublishCoreError('wechat-adapter 需要提供 markdownPath', {
      code: 'MISSING_MARKDOWN',
      exitCode: EXIT_CODES.POLICY_BLOCKED,
    });
  }
  const args = ['--markdown', path.resolve(options.markdownPath)];
  if (options.account) args.push('--account', String(options.account));
  if (options.mode === 'publish') args.push('--submit');
  if (options.dryRun !== false) args.push('--dry-run');

  return {
    command: options.externalBin || 'baoyu-post-to-wechat',
    args,
    dryRun: options.dryRun !== false,
    note: '仅生成外部命令调用描述符；实际执行需由宿主环境已安装的 baoyu-post-to-wechat 提供。',
  };
}

export async function runWechatAdapter(options = {}) {
  const cmd = buildExternalWechatCommand(options);
  return {
    ok: true,
    platform: 'wechat',
    simulated: true,
    contract: WECHAT_ADAPTER_CONTRACT,
    invocation: cmd,
  };
}
