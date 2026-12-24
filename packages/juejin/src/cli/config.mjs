import path from 'node:path';
import { expandHome, readJsonIfExists } from '@auto-publish/publisher-core';

export const DEFAULT_CONFIG = Object.freeze({
  account: 'default',
  mode: 'draft',
  writer: 'mock',
  dryRun: true,
  taxonomyPath: '.cache/juejin-taxonomy.json',
  ledgerPath: '~/.juejin-publish/ledger.json',
  credentialsDir: '~/.juejin-publish/accounts',
  imageCachePath: '~/.juejin-publish/image-cache.json',
  rateLimit: {
    rate: 1.5,
    burst: 2,
  },
  policy: {
    maxTitleLength: 100,
    maxBriefLength: 100,
    maxBodyLength: 120_000,
    maxTagsCount: 3,
  },
});

export async function loadMergedConfig(cliArgs, options = {}) {
  const cwd = options.cwd || process.cwd();
  const userConfigPath = expandHome('~/.juejin-publish/config.json');
  const projectConfigCandidates = cliArgs.config
    ? [path.resolve(cwd, cliArgs.config)]
    : [
        path.resolve(cwd, '.juejin-publish.json'),
        path.resolve(cwd, 'juejin-publish.config.json'),
      ];

  const userConfig = (await readJsonIfExists(userConfigPath)) || {};
  let projectConfig = {};
  for (const candidate of projectConfigCandidates) {
    const loaded = await readJsonIfExists(candidate);
    if (loaded) {
      projectConfig = loaded;
      break;
    }
  }

  return {
    ...DEFAULT_CONFIG,
    ...userConfig,
    ...projectConfig,
    account: cliArgs.account ?? projectConfig.account ?? userConfig.account ?? DEFAULT_CONFIG.account,
    mode: cliArgs.mode ?? projectConfig.mode ?? userConfig.mode ?? DEFAULT_CONFIG.mode,
    writer: cliArgs.writer ?? projectConfig.writer ?? userConfig.writer ?? DEFAULT_CONFIG.writer,
    dryRun:
      cliArgs.dryRun !== null && cliArgs.dryRun !== undefined
        ? cliArgs.dryRun
        : (projectConfig.dryRun ?? userConfig.dryRun ?? DEFAULT_CONFIG.dryRun),
    taxonomyPath:
      cliArgs.taxonomy ?? projectConfig.taxonomyPath ?? userConfig.taxonomyPath ?? DEFAULT_CONFIG.taxonomyPath,
    ledgerPath:
      cliArgs.ledger ?? projectConfig.ledgerPath ?? userConfig.ledgerPath ?? DEFAULT_CONFIG.ledgerPath,
    credentialsDir:
      projectConfig.credentialsDir ?? userConfig.credentialsDir ?? DEFAULT_CONFIG.credentialsDir,
    imageCachePath:
      projectConfig.imageCachePath ?? userConfig.imageCachePath ?? DEFAULT_CONFIG.imageCachePath,
    rateLimit: {
      ...DEFAULT_CONFIG.rateLimit,
      ...(userConfig.rateLimit || {}),
      ...(projectConfig.rateLimit || {}),
    },
    policy: {
      ...DEFAULT_CONFIG.policy,
      ...(userConfig.policy || {}),
      ...(projectConfig.policy || {}),
    },
  };
}
