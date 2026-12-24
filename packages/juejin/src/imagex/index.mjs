import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  computeImageFingerprint,
  atomicWriteJson,
  expandHome,
  readJsonIfExists,
  TransportError,
} from '@auto-publish/publisher-core';

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeCrc32Hex(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}

export function computeMd5Base64(buf) {
  return crypto.createHash('md5').update(buf).digest('base64');
}

export class ImageUploadCache {
  constructor(cachePath = '~/.juejin-publish/image-cache.json') {
    this.cachePath = expandHome(cachePath);
    this.data = { schema_version: 1, items: {} };
    this.loaded = false;
  }
  async load() {
    const existing = await readJsonIfExists(this.cachePath);
    if (existing && typeof existing === 'object' && existing.items) this.data = existing;
    this.loaded = true;
    return this.data;
  }
  async get(hash) {
    if (!this.loaded) await this.load();
    return this.data.items[hash] || null;
  }
  async set(hash, entry) {
    if (!this.loaded) await this.load();
    this.data.items[hash] = { ...entry, cached_at: new Date().toISOString() };
    await atomicWriteJson(this.cachePath, this.data);
  }
}

export class MockImageXAdapter {
  async applyImageUpload({ fileName, size }) {
    return {
      sessionKey: `mock-session-${fileName}`,
      uploadUrl: `https://mock.imagex.local/upload/${encodeURIComponent(fileName)}`,
      storeUri: `tos-cn-i-mock/${fileName}`,
      size,
    };
  }
  async uploadImage({ buffer, uploadInfo }) {
    return {
      ok: true,
      storeUri: uploadInfo.storeUri,
      headers: {
        'Content-CRC32': computeCrc32Hex(buffer),
        'Content-MD5': computeMd5Base64(buffer),
      },
    };
  }
  async commitImageUpload({ sessionKey, storeUri }) {
    return {
      committed: true,
      sessionKey,
      url: `https://p3-juejin.byteimg.com/${storeUri}~tplv-k3u1fbpfcp-jj-mark.image`,
    };
  }
}

export async function uploadLocalImages(images, options) {
  const uniqueSrcs = Array.from(new Set(images.filter((img) => img.isLocal).map((img) => img.src)));
  if (uniqueSrcs.length === 0) return { urlMap: {}, results: [], allSucceeded: true };
  const dryRun = options.dryRun !== false;
  const adapter = options.adapter || (dryRun ? new MockImageXAdapter() : null);
  const cache = options.cache || new ImageUploadCache();
  const concurrency = Math.max(1, Math.min(3, options.concurrency ?? 2));
  if (!adapter) throw new TransportError('未配置 ImageX 实盘上传适配器');

  const urlMap = {};
  const results = [];
  let cursor = 0;

  await Promise.all(
    Array.from({ length: Math.min(concurrency, uniqueSrcs.length) }, async () => {
      while (cursor < uniqueSrcs.length) {
        if (options.signal?.aborted) throw new TransportError('图片上传已中止');
        const src = uniqueSrcs[cursor++];
        const absPath = path.resolve(options.baseDir, src);
        let buffer;
        try {
          buffer = await fs.readFile(absPath);
        } catch {
          results.push({ src, status: 'failed', error: `无法读取本地图片：${absPath}` });
          continue;
        }
        const hash = computeImageFingerprint(buffer);
        const cached = dryRun ? null : await cache.get(hash);
        if (cached?.url) {
          urlMap[src] = cached.url;
          results.push({ src, status: 'cache_hit', url: cached.url, hash });
          continue;
        }
        try {
          const fileName = `${hash.slice(0, 12)}-${path.basename(absPath)}`;
          const uploadInfo = await adapter.applyImageUpload({ fileName, size: buffer.length, hash });
          const uploaded = await adapter.uploadImage({ buffer, uploadInfo, fileName });
          if (!uploaded?.ok) throw new Error('Stage 2 UploadImage 未确认成功');
          const committed = await adapter.commitImageUpload({ sessionKey: uploadInfo.sessionKey, storeUri: uploadInfo.storeUri });
          if (!committed?.committed || !committed.url) throw new Error('Stage 3 CommitImageUpload 未返回最终 URL');
          urlMap[src] = committed.url;
          if (!dryRun) await cache.set(hash, { url: committed.url, storeUri: uploadInfo.storeUri });
          results.push({ src, status: dryRun ? 'simulated' : 'uploaded', url: committed.url, hash });
        } catch (err) {
          results.push({ src, status: 'failed', hash, error: err?.message || String(err) });
        }
      }
    })
  );

  return { urlMap, results, allSucceeded: results.every((r) => r.status !== 'failed') };
}

export function replaceImagePaths(body, urlMap) {
  let out = body;
  for (const [localSrc, remoteUrl] of Object.entries(urlMap)) {
    const escaped = localSrc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(!\\[[^\\]]*\\]\\()${escaped}((?:\\s+"[^"]*")?\\))`, 'g');
    out = out.replace(regex, `$1${remoteUrl}$2`);
  }
  return out;
}
