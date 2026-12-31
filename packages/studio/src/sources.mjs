import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import {
  expandHome,
  readJsonIfExists,
  normalizeSourceKey,
  assertPathWithinRoots,
  loadMarkdownArticle,
} from '@auto-publish/publisher-core';

const IGNORED_DIRS = new Set(['node_modules', '.git', '.cache', 'dist']);

export function resolveSourcesConfigPath(explicitPath = null) {
  if (explicitPath) return expandHome(explicitPath);
  if (process.env.AUTO_PUBLISH_SOURCES) return expandHome(process.env.AUTO_PUBLISH_SOURCES);
  const homePath = expandHome('~/.auto-publish/sources.json');
  if (existsSync(homePath)) return homePath;
  const repoLocal = path.resolve(process.cwd(), 'config', 'sources.json');
  if (existsSync(repoLocal)) return repoLocal;
  return homePath;
}

export async function loadSourcesConfig(explicitPath = null) {
  const configPath = resolveSourcesConfigPath(explicitPath);
  const raw = await readJsonIfExists(configPath);
  const sources = Array.isArray(raw?.sources) ? raw.sources : [];
  return {
    configPath,
    sources: sources.map((s) => ({
      id: String(s.id || 'default'),
      name: String(s.name || s.id || '默认目录'),
      root: expandHome(String(s.root || '')),
    })),
  };
}

export function inferRecommendedPlatforms(fileName, commentPlatform = '') {
  const lower = `${fileName} ${commentPlatform}`.toLowerCase();
  const baseName = String(fileName || '').toLowerCase().replace(/\.md$/i, '');
  const picks = [];
  if (lower.includes('掘金') || lower.includes('juejin')) picks.push('juejin');
  if (lower.includes('知乎') || lower.includes('zhihu')) picks.push('zhihu');
  if (lower.includes('csdn')) picks.push('csdn');
  if (lower.includes('公众号') || lower.includes('微信') || lower.includes('wechat')) picks.push('wechat');
  if (lower.includes('hexo') || /(?:^|[_.\-\s])blog$/i.test(baseName) || /(?:^|[_.\-\s])blog(?:[_.\-\s]|$)/i.test(lower)) {
    picks.push('hexo');
  }
  if (lower.includes('devto') || lower.includes('dev.to') || /_en\.md$/i.test(fileName)) picks.push('devto');
  if (lower.includes('medium')) picks.push('medium');
  if (lower.includes('reddit')) picks.push('reddit');
  if (/(?:^|[_.\-\s])(hn|show[_-]?hn|hacker[_-]?news)(?:[_.\-\s]|$)/i.test(lower)) picks.push('hn');
  return picks.length > 0 ? picks : ['juejin'];
}

async function walkMarkdownFiles(dirPath, maxDepth = 5, depth = 0) {
  if (depth > maxDepth) return [];
  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.') && entry.isDirectory()) continue;
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkMarkdownFiles(full, maxDepth, depth + 1)));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
      files.push(full);
    }
  }
  return files;
}

export async function scanSourceArticles(sources, { sourceId = null, query = '' } = {}) {
  const q = String(query || '').trim().toLowerCase();
  const targetSources = sourceId ? sources.filter((s) => s.id === sourceId) : sources;
  const items = [];

  for (const src of targetSources) {
    if (!src.root || !existsSync(src.root)) continue;
    const files = await walkMarkdownFiles(src.root);
    for (const filePath of files) {
      try {
        const stat = await fs.stat(filePath);
        const article = await loadMarkdownArticle(filePath, { stripLeadingComments: true });
        const fileName = path.basename(filePath);
        const sourceKey = normalizeSourceKey(src.id, filePath, src.root);
        const recommendedPlatforms = inferRecommendedPlatforms(
          fileName,
          article.commentMeta?.platform || ''
        );
        if (
          q &&
          !fileName.toLowerCase().includes(q) &&
          !String(article.title || '').toLowerCase().includes(q)
        ) {
          continue;
        }
        items.push({
          sourceId: src.id,
          sourceName: src.name,
          sourceKey,
          sourcePath: path.resolve(filePath),
          fileName,
          title: article.title || fileName.replace(/\.md$/i, ''),
          category: article.category || '',
          tags: article.tags || [],
          metadataSource: article.metadataSource,
          rawFingerprint: article.rawFingerprint,
          recommendedPlatforms,
          mtimeMs: stat.mtimeMs,
          updatedAt: stat.mtime.toISOString(),
        });
      } catch {
        // Skip unreadable files without crashing scan
      }
    }
  }

  items.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return items;
}

export async function resolveArticleBySourceKey(sources, sourceKey) {
  const idx = String(sourceKey || '').indexOf(':');
  if (idx <= 0) return null;
  const sourceId = sourceKey.slice(0, idx);
  const relPosix = sourceKey.slice(idx + 1);
  const matchedSources = sources.filter((s) => s.id === sourceId && s.root);
  if (matchedSources.length === 0) return null;

  const allowedRoots = sources.map((s) => s.root).filter(Boolean);
  let chosenSrc = matchedSources[0];
  let chosenPath = path.resolve(chosenSrc.root, ...relPosix.split('/'));
  if (matchedSources.length > 1) {
    for (const s of matchedSources) {
      const p = path.resolve(s.root, ...relPosix.split('/'));
      if (existsSync(p)) {
        chosenSrc = s;
        chosenPath = p;
        break;
      }
    }
  }
  const { realTarget } = await assertPathWithinRoots(chosenPath, allowedRoots);
  return { source: chosenSrc, sourceKey, sourcePath: realTarget };
}
