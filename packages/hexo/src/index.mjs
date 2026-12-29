import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import {
  EXIT_CODES,
  PolicyBlockedError,
  PublishCoreError,
  downgradeForemEmbedsForHexo,
  sha256,
} from '@auto-publish/publisher-core';

const HTTPS = ['ht', 'tps:'].join('');

export const WINDOWS_RESERVED_SLUGS = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ABBRLINK_RE = /^[0-9a-f]{8}$/i;

// IEEE 802.3 CRC32 table (matches hexo-abbrlink crc32 hex)
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeCrc32Hex(input) {
  const buf = Buffer.from(String(input || ''), 'utf8');
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}

export function validateHexoSlug(rawSlug) {
  const slug = String(rawSlug || '').trim().toLowerCase();
  if (!slug) {
    throw new PolicyBlockedError('Hexo 导出需要合法的英文 slug（如 drogon-coro-guide）', [
      { level: 'ERROR', code: 'HEXO_SLUG_MISSING', field: 'slug', message: '缺少 slug' },
    ]);
  }
  if (slug.length > 128) {
    throw new PolicyBlockedError(`Hexo slug 超过 128 字符上限（当前 ${slug.length}）`, [
      { level: 'ERROR', code: 'HEXO_SLUG_TOO_LONG', field: 'slug', message: 'slug 过长，易触发 Windows MAX_PATH 限制' },
    ]);
  }
  if (!SLUG_RE.test(slug)) {
    throw new PolicyBlockedError(`Hexo slug 格式非法：${slug}（仅允许小写字母、数字和连字符）`, [
      { level: 'ERROR', code: 'HEXO_SLUG_INVALID', field: 'slug', message: `非法 slug: ${slug}` },
    ]);
  }
  if (WINDOWS_RESERVED_SLUGS.has(slug)) {
    throw new PolicyBlockedError(`Hexo slug 命中 Windows 保留设备名（${slug}），已拒绝写入`, [
      { level: 'ERROR', code: 'HEXO_SLUG_RESERVED', field: 'slug', message: `禁止使用 Windows 保留名: ${slug}` },
    ]);
  }
  return slug;
}

export function suggestSlugFromArticle(title, fileName = '') {
  const candidate = String(fileName || title || '')
    .replace(/\.md$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  if (candidate && SLUG_RE.test(candidate) && !WINDOWS_RESERVED_SLUGS.has(candidate)) {
    return candidate;
  }
  return `post-${computeCrc32Hex(`${title}|${fileName}`)}`;
}

function normalizeComparablePath(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isSameOrInside(childPath, parentPath) {
  const c = normalizeComparablePath(childPath);
  const p = normalizeComparablePath(parentPath);
  if (c === p) return true;
  const pWithSep = p.endsWith(path.sep) ? p : `${p}${path.sep}`;
  return c.startsWith(pWithSep);
}

/**
 * Red-team hardened Hexo repository directory validator:
 * - Blocks UNC / network share / device paths BEFORE any stat/realpath call (prevents NTLM leak).
 * - Checks bidirectional overlap against every configured article source root (case-insensitive on win32).
 */
export function assertSafeHexoRepoDir(hexoRepoDir, sourceRoots = []) {
  const raw = String(hexoRepoDir || '').trim();
  if (!raw) {
    throw new PolicyBlockedError('尚未配置 Hexo 仓库目录（hexoRepoDir），请在 Studio 设置中配置', [
      { level: 'ERROR', code: 'HEXO_REPO_UNCONFIGURED', field: 'hexoRepoDir', message: '未配置 hexoRepoDir' },
    ]);
  }
  if (raw.startsWith('\\\\') || raw.startsWith('//')) {
    throw new PolicyBlockedError('安全拦截：Hexo 仓库目录禁止使用 UNC 网络共享路径或设备路径', [
      { level: 'ERROR', code: 'HEXO_REPO_UNC_BLOCKED', field: 'hexoRepoDir', message: '禁止 UNC 路径' },
    ]);
  }
  if (process.platform === 'win32') {
    const parsed = path.win32.parse(raw);
    if (!/^[A-Za-z]:\\$/.test(parsed.root) || raw.slice(2).includes(':')) {
      throw new PolicyBlockedError(`安全拦截：Hexo 仓库目录必须是本地盘符绝对路径（收到：${raw}）`, [
        { level: 'ERROR', code: 'HEXO_REPO_INVALID_ROOT', field: 'hexoRepoDir', message: '仅允许本地盘符绝对路径' },
      ]);
    }
  }
  if (!existsSync(raw)) {
    throw new PublishCoreError(`Hexo 仓库目录不存在：${raw}`, {
      code: 'HEXO_REPO_NOT_FOUND',
      exitCode: EXIT_CODES.ERROR,
    });
  }
  const realRepo = realpathSync.native(raw);
  for (const srcRoot of sourceRoots || []) {
    if (!srcRoot || !existsSync(srcRoot)) continue;
    const realSrc = realpathSync.native(srcRoot);
    if (isSameOrInside(realRepo, realSrc) || isSameOrInside(realSrc, realRepo)) {
      throw new PolicyBlockedError(
        `安全拦截：Hexo 仓库目录（${realRepo}）与稿件源目录（${realSrc}）存在重叠，拒绝导出以防止循环扫描或覆盖原稿`,
        [{ level: 'ERROR', code: 'HEXO_REPO_OVERLAPS_SOURCE', field: 'hexoRepoDir', message: 'Hexo 目录与稿件源目录重叠' }]
      );
    }
  }
  return realRepo;
}

/**
 * Read-only loader for blog-source governance files (source/_data/tags.yml, categories.yml, source/CNAME).
 * Never mutates any _data/*.yml file.
 */
export async function loadHexoBlogGovernance(realRepoDir) {
  const result = {
    tagsWhitelist: null,
    categoriesTree: null,
    cnameHost: '',
  };

  const cnamePath = path.join(realRepoDir, 'source', 'CNAME');
  try {
    const cnameRaw = await fs.readFile(cnamePath, 'utf8');
    result.cnameHost = cnameRaw.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
  } catch {
    // optional
  }

  const tagsPath = path.join(realRepoDir, 'source', '_data', 'tags.yml');
  try {
    const tagsRaw = await fs.readFile(tagsPath, 'utf8');
    const tags = new Set();
    for (const line of tagsRaw.split(/\r?\n/)) {
      const m = line.match(/^\s*-\s+(.+?)\s*$/);
      if (m) {
        const val = m[1].replace(/^["']|["']$/g, '').trim();
        if (val) tags.add(val.toLowerCase());
      }
    }
    if (tags.size > 0) result.tagsWhitelist = tags;
  } catch {
    // optional
  }

  const catsPath = path.join(realRepoDir, 'source', '_data', 'categories.yml');
  try {
    const catsRaw = await fs.readFile(catsPath, 'utf8');
    const tree = new Map();
    let currentName = '';
    for (const line of catsRaw.split(/\r?\n/)) {
      const nameMatch = line.match(/^\s*-\s*name:\s*(.+?)\s*$/);
      if (nameMatch) {
        currentName = nameMatch[1].replace(/^["']|["']$/g, '').trim();
        if (currentName) tree.set(currentName, []);
        continue;
      }
      const subsMatch = line.match(/^\s*subs:\s*\[([^\]]*)\]\s*$/);
      if (subsMatch && currentName) {
        const subs = subsMatch[1]
          .split(',')
          .map((s) => s.replace(/^["'\s]+|["'\s]+$/g, ''))
          .filter(Boolean);
        tree.set(currentName, subs);
      }
    }
    if (tree.size > 0) result.categoriesTree = tree;
  } catch {
    // optional
  }

  return result;
}

async function walkMarkdownFiles(dirPath, out = []) {
  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    const full = path.join(dirPath, ent.name);
    if (ent.isDirectory()) {
      await walkMarkdownFiles(full, out);
    } else if (ent.isFile() && ent.name.toLowerCase().endsWith('.md')) {
      out.push(full);
    }
  }
  return out;
}

function extractFrontmatterAbbrlink(mdRaw) {
  const fmMatch = String(mdRaw || '').match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fmMatch) return '';
  const m = fmMatch[1].match(/^\s*abbrlink\s*:\s*["']?([0-9a-fA-F]{4,16})["']?\s*$/m);
  return m ? m[1].toLowerCase() : '';
}

export async function scanExistingHexoPosts(realRepoDir) {
  const draftsDir = path.join(realRepoDir, 'source', '_drafts');
  const postsDir = path.join(realRepoDir, 'source', '_posts');
  const [draftFiles, postFiles] = await Promise.all([
    walkMarkdownFiles(draftsDir, []),
    walkMarkdownFiles(postsDir, []),
  ]);

  const draftSlugs = new Map();
  const postSlugs = new Map();
  const abbrlinks = new Map();

  const inspectList = async (files, slugMap, kind) => {
    for (const f of files) {
      const base = path.basename(f, path.extname(f)).toLowerCase();
      slugMap.set(base, f);
      try {
        const head = (await fs.readFile(f, 'utf8')).slice(0, 2048);
        const abbr = extractFrontmatterAbbrlink(head);
        if (abbr) abbrlinks.set(abbr, { path: f, kind });
      } catch {
        // ignore unreadable
      }
    }
  };

  await Promise.all([
    inspectList(draftFiles, draftSlugs, 'draft'),
    inspectList(postFiles, postSlugs, 'post'),
  ]);
  return { draftSlugs, postSlugs, abbrlinks };
}

function sanitizeYamlSingleLine(val) {
  return String(val || '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/\r?\n+/g, ' ')
    .trim();
}

function yamlQuote(val) {
  return JSON.stringify(sanitizeYamlSingleLine(val));
}

export function serializeHexoFrontmatter(fields) {
  const lines = ['---'];
  lines.push(`title: ${yamlQuote(fields.title)}`);
  lines.push(`date: ${sanitizeYamlSingleLine(fields.date)}`);
  if (fields.updated) {
    lines.push(`updated: ${sanitizeYamlSingleLine(fields.updated)}`);
  }
  if (Array.isArray(fields.categories) && fields.categories.length > 0) {
    lines.push('categories:');
    for (const c of fields.categories) {
      lines.push(`  - ${yamlQuote(c)}`);
    }
  }
  if (Array.isArray(fields.tags) && fields.tags.length > 0) {
    lines.push('tags:');
    for (const t of fields.tags) {
      lines.push(`  - ${yamlQuote(t)}`);
    }
  }
  if (fields.description) {
    lines.push(`description: ${yamlQuote(fields.description)}`);
  }
  if (fields.abbrlink) {
    // Always double-quoted to prevent YAML scientific-notation float Infinity bug (e.g. 52e71847)
    lines.push(`abbrlink: ${yamlQuote(fields.abbrlink)}`);
  }
  lines.push(`disableNunjucks: ${fields.disableNunjucks === false ? 'false' : 'true'}`);
  lines.push('---');
  return lines.join('\n');
}

function formatHexoDate(dateObj = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${dateObj.getFullYear()}-${pad(dateObj.getMonth() + 1)}-${pad(dateObj.getDate())} ${pad(dateObj.getHours())}:${pad(dateObj.getMinutes())}:${pad(dateObj.getSeconds())}`;
}

export function deriveHexoCanonicalUrl({
  blogCanonicalBaseUrl = `${HTTPS}//blog.c0ding.cc`,
  permalinkPattern = 'posts/:abbrlink/',
  abbrlink = '',
  slug = '',
  dateStr = '',
}) {
  const base = String(blogCanonicalBaseUrl || '').trim().replace(/\/+$/, '');
  if (!base) return '';
  let rel = String(permalinkPattern || 'posts/:abbrlink/').trim().replace(/^\/+/, '');
  if (rel.includes(':abbrlink')) {
    if (!abbrlink) return '';
    rel = rel.replace(/:abbrlink/g, abbrlink);
  }
  const dMatch = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  const year = dMatch ? dMatch[1] : String(new Date().getFullYear());
  const month = dMatch ? dMatch[2] : '01';
  const day = dMatch ? dMatch[3] : '01';
  rel = rel
    .replace(/:year/g, year)
    .replace(/:month/g, month)
    .replace(/:day/g, day)
    .replace(/:title/g, slug);
  return `${base}/${rel}`;
}

export async function exportHexoDraft(options = {}) {
  const {
    hexoRepoDir,
    sourceRoots = [],
    blogCanonicalBaseUrl = `${HTTPS}//blog.c0ding.cc`,
    permalinkPattern = 'posts/:abbrlink/',
    title,
    body,
    categories = [],
    tags = [],
    description = '',
    slug: rawSlug,
    abbrlink: rawAbbrlink = '',
    disableNunjucks = true,
    existingRecord = null,
    force = false,
    dryRun = false,
    images = [],
  } = options;

  const realRepoDir = assertSafeHexoRepoDir(hexoRepoDir, sourceRoots);
  const slug = validateHexoSlug(rawSlug);
  const warnings = [];

  const [governance, existing] = await Promise.all([
    loadHexoBlogGovernance(realRepoDir),
    scanExistingHexoPosts(realRepoDir),
  ]);

  // CNAME vs blogCanonicalBaseUrl consistency check
  if (governance.cnameHost && blogCanonicalBaseUrl) {
    try {
      const cfgHost = new URL(blogCanonicalBaseUrl).hostname.toLowerCase();
      if (cfgHost !== governance.cnameHost.toLowerCase()) {
        warnings.push({
          level: 'WARN',
          code: 'HEXO_CNAME_MISMATCH',
          field: 'blogCanonicalBaseUrl',
          message: `设置的域名（${cfgHost}）与仓库 source/CNAME（${governance.cnameHost}）不一致，建议统一使用 ${HTTPS}//${governance.cnameHost}`,
        });
      }
    } catch {
      // ignore invalid URL here
    }
  }

  // Governance check against source/_data/tags.yml & categories.yml (read-only)
  if (governance.tagsWhitelist && tags.length > 0) {
    const unknownTags = tags.filter((t) => !governance.tagsWhitelist.has(String(t).trim().toLowerCase()));
    if (unknownTags.length > 0) {
      warnings.push({
        level: 'WARN',
        code: 'HEXO_TAG_NOT_IN_WHITELIST',
        field: 'tags',
        message: `以下标签不在 blog-source/source/_data/tags.yml 白名单内：${unknownTags.join('、')}（迁入 _posts 前需先登记或替换，否则 tools/meta-check.py 会拦截）`,
      });
    }
  }
  if (governance.categoriesTree && categories.length > 0) {
    const l1 = categories[0];
    if (!governance.categoriesTree.has(l1)) {
      warnings.push({
        level: 'WARN',
        code: 'HEXO_CATEGORY_NOT_IN_TREE',
        field: 'categories',
        message: `一级分类「${l1}」不在 source/_data/categories.yml 分类树中（迁入 _posts 前请核对分类名）`,
      });
    } else {
      const subs = governance.categoriesTree.get(l1) || [];
      if (subs.length > 0 && (!categories[1] || !subs.includes(categories[1]))) {
        warnings.push({
          level: 'WARN',
          code: 'HEXO_SUBCATEGORY_MISMATCH',
          field: 'categories',
          message: `一级分类「${l1}」要求合法二级分类（可选：${subs.join(' / ')}）`,
        });
      }
    }
  }

  // Local image warning when post_asset_folder is false
  const localImgs = (images || []).filter((img) => img?.isLocal);
  if (localImgs.length > 0) {
    warnings.push({
      level: 'WARN',
      code: 'HEXO_LOCAL_IMAGES_DETECTED',
      field: 'images',
      message: `检测到 ${localImgs.length} 张本地相对路径图片（如 ${localImgs[0].src}）；blog-source 未开启 post_asset_folder，建议将图片放入 source/images/${slug}/ 并改用 /images/${slug}/... 引用`,
    });
  }

  // Collision check against _posts/** (refuse duplicating an already-published post into _drafts/)
  const existingPostBySlug = existing.postSlugs.get(slug);
  if (existingPostBySlug) {
    throw new PolicyBlockedError(
      `source/_posts 中已存在同名文章（${path.relative(realRepoDir, existingPostBySlug)}），拒绝在 _drafts/ 重复创建草稿`,
      [{ level: 'ERROR', code: 'HEXO_ALREADY_IN_POSTS', field: 'slug', message: '目标 slug 已存在于 _posts/' }]
    );
  }

  const dateStr = formatHexoDate(new Date());
  let abbrlink = String(rawAbbrlink || existingRecord?.draft_id || '').trim().toLowerCase();
  if (abbrlink && !ABBRLINK_RE.test(abbrlink)) {
    abbrlink = '';
  }
  if (!abbrlink) {
    let seed = `${title}|${slug}`;
    let candidate = computeCrc32Hex(seed);
    let attempts = 0;
    while (existing.abbrlinks.has(candidate) && attempts < 16) {
      attempts += 1;
      candidate = computeCrc32Hex(`${seed}#${attempts}`);
    }
    abbrlink = candidate;
  } else {
    const abbrHit = existing.abbrlinks.get(abbrlink);
    if (abbrHit && abbrHit.kind === 'post') {
      throw new PolicyBlockedError(
        `abbrlink "${abbrlink}" 已被已发布文章占用（${path.relative(realRepoDir, abbrHit.path)}），拒绝重复导出`,
        [{ level: 'ERROR', code: 'HEXO_ABBRLINK_CONFLICT', field: 'abbrlink', message: 'abbrlink 冲突' }]
      );
    }
  }

  const embedRes = downgradeForemEmbedsForHexo(body, { disableNunjucks });
  warnings.push(...embedRes.warnings);

  const frontmatter = serializeHexoFrontmatter({
    title,
    date: dateStr,
    updated: dateStr,
    categories,
    tags,
    description,
    abbrlink,
    disableNunjucks,
  });
  const finalContent = `${frontmatter}\n\n${embedRes.body.trimStart()}\n`;
  const writtenSha256 = sha256(finalContent);

  const canonicalUrl = deriveHexoCanonicalUrl({
    blogCanonicalBaseUrl,
    permalinkPattern,
    abbrlink,
    slug,
    dateStr,
  });

  const draftsDir = path.join(realRepoDir, 'source', '_drafts');
  const targetPath = path.join(draftsDir, `${slug}.md`);
  const relPath = path.relative(realRepoDir, targetPath).split(path.sep).join('/');
  const promoteDir = categories.length >= 2
    ? `source/_posts/${categories[0]}/${categories[1]}/${slug}.md`
    : categories.length === 1
      ? `source/_posts/${categories[0]}/${slug}.md`
      : `source/_posts/${slug}.md`;

  if (!dryRun) {
    await fs.mkdir(draftsDir, { recursive: true });
    const realDraftsDir = realpathSync.native(draftsDir);
    if (!isSameOrInside(realDraftsDir, realRepoDir)) {
      throw new PolicyBlockedError('安全拦截：source/_drafts 指向了 Hexo 仓库之外的符号链接/联接点', [
        { level: 'ERROR', code: 'HEXO_SYMLINK_ESCAPE', field: 'hexoRepoDir', message: '检测到目录符号链接逃逸' },
      ]);
    }
    const safeTarget = path.join(realDraftsDir, `${slug}.md`);
    if (path.basename(safeTarget) !== `${slug}.md` || path.dirname(safeTarget) !== realDraftsDir) {
      throw new PolicyBlockedError('安全拦截：目标草稿路径越界', [
        { level: 'ERROR', code: 'HEXO_PATH_ESCAPE', field: 'slug', message: '目标路径越界' },
      ]);
    }

    const existsInDrafts = existsSync(safeTarget);
    if (!existsInDrafts) {
      // Atomic create with 'wx' (fails if file raced into existence)
      await fs.writeFile(safeTarget, finalContent, { encoding: 'utf8', flag: 'wx' });
    } else {
      // Only allow updating an existing draft if SQLite tracks this source_key on Hexo
      if (!existingRecord && !force) {
        throw new PolicyBlockedError(
          `source/_drafts/${slug}.md 已存在且非本次任务创建，已拒绝覆盖（请更换 slug 或勾选强制覆盖）`,
          [{ level: 'ERROR', code: 'HEXO_DRAFT_EXISTS', field: 'slug', message: '草稿文件已存在' }]
        );
      }
      const st = await fs.lstat(safeTarget);
      if (st.isSymbolicLink() || !st.isFile() || st.nlink > 1) {
        throw new PolicyBlockedError('安全拦截：目标草稿为符号链接、硬链接或非普通文件，拒绝覆盖', [
          { level: 'ERROR', code: 'HEXO_SYMLINK_ESCAPE', field: 'slug', message: '拒绝覆盖链接文件' },
        ]);
      }
      const onDiskHash = sha256(await fs.readFile(safeTarget, 'utf8'));
      const lastHash = existingRecord?.content_hash || '';
      if ((!lastHash || onDiskHash !== lastHash) && !force) {
        throw new PolicyBlockedError(
          `检测到 source/_drafts/${slug}.md 在磁盘上被人工修改过或缺少历史校验指纹，拒绝静默覆盖（如需覆盖请显式确认）`,
          [{ level: 'ERROR', code: 'HEXO_DRAFT_MODIFIED_ON_DISK', field: 'slug', message: '草稿已被人工修改或缺少校验指纹' }]
        );
      }
      // Atomic temp file ('wx') + rename (breaks hardlinks and avoids partial writes)
      const tmpPath = path.join(realDraftsDir, `.${slug}.${crypto.randomBytes(6).toString('hex')}.tmp`);
      await fs.writeFile(tmpPath, finalContent, { encoding: 'utf8', flag: 'wx' });
      try {
        await fs.rename(tmpPath, safeTarget);
      } catch (renameErr) {
        await fs.unlink(tmpPath).catch(() => {});
        throw renameErr;
      }
    }
  }

  return {
    ok: true,
    dryRun,
    slug,
    abbrlink,
    targetPath,
    relPath,
    canonicalUrl,
    writtenSha256,
    previewCommand: 'npx hexo server --draft',
    promoteHint: `正式发布时请将草稿移动至 ${promoteDir} 并运行 python tools/meta-check.py && npx hexo generate`,
    warnings,
  };
}
