import os from 'node:os';
import path from 'node:path';
import { PolicyBlockedError } from '@auto-publish/publisher-core';

export const SUPPORTED_PLATFORMS = ['juejin', 'zhihu', 'csdn', 'wechat', 'devto'];
export const JUEJIN_PROBE_URL = 'https://api.juejin.cn/user_api/v1/user/get';
export const ALLOWED_BROWSER_HOSTS = [
  'juejin.cn',
  'zhihu.com',
  'csdn.net',
  'mp.weixin.qq.com',
  'dev.to',
];

export function validateAllowedBrowserUrl(rawUrl) {
  if (!rawUrl || !String(rawUrl).trim()) return null;
  let parsed;
  try {
    parsed = new URL(String(rawUrl).trim());
  } catch {
    throw new PolicyBlockedError(`非法目标链接：${rawUrl}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new PolicyBlockedError(`仅允许打开 https 平台链接，拒绝协议：${parsed.protocol}`);
  }
  const host = parsed.hostname.toLowerCase();
  const allowed = ALLOWED_BROWSER_HOSTS.some((d) => host === d || host.endsWith(`.${d}`));
  if (!allowed) {
    throw new PolicyBlockedError(`仅允许在独立浏览器中打开受信任创作平台域名，拒绝：${host}`);
  }
  return parsed.toString();
}

export const DEFAULT_TIMEOUTS = Object.freeze({
  probeMs: 5_000,
  juejinWriteMs: 15_000,
  wechatsyncMs: 45_000,
  batchDeadlineMs: 180_000,
});

export const DEFAULT_PLATFORM_DEFAULTS = Object.freeze({
  juejin: { defaultCategory: '后端', defaultTags: [] },
  zhihu: {
    twoHopAllowlist: ['github.com/voidvec/*', 'blog.c0ding.cc', 'voidvec.github.io'],
    defaultAiDisclosure: 'none',
  },
  csdn: {
    stripLeadingComments: true,
    enableTocDefault: false,
    defaultColumn: '',
  },
  wechat: {
    command: 'baoyu-post-to-wechat',
    method: 'api',
    theme: 'default',
    color: '',
    skillDir: '',
    author: '',
  },
  devto: {
    defaultSeries: '',
    defaultTags: [],
    defaultAiDisclosure: '',
  },
  hexo: {
    hexoRepoDir: '',
    blogCanonicalBaseUrl: 'https://blog.c0ding.cc',
    permalinkPattern: 'posts/:abbrlink/',
    disableNunjucksDefault: true,
  },
});

export function defaultChromeProfileDir() {
  if (process.platform === 'win32') {
    return 'D:\\work\\chrome-profiles\\publish-pilot';
  }
  return path.join(os.homedir(), '.auto-publish', 'chrome-profiles', 'publish-pilot');
}

export function maskPreview(val) {
  const s = String(val || '').trim();
  if (!s) return null;
  if (s.length <= 6) return '***';
  return `${s.slice(0, 2)}***${s.slice(-2)}`;
}
