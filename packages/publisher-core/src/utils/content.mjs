import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export function sha256(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function parseScalar(raw) {
  const val = raw.trim();
  if (val === 'true') return true;
  if (val === 'false') return false;
  if (val === 'null' || val === '~') return null;
  if (/^-?\d+(\.\d+)?$/.test(val)) return Number(val);
  if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
    return val.slice(1, -1);
  }
  if (val.startsWith('[') && val.endsWith(']')) {
    const inner = val.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(',').map((item) => parseScalar(item));
  }
  return val;
}

export function parseFrontmatter(rawMarkdown) {
  const normalized = String(rawMarkdown || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { frontmatter: {}, body: normalized, hasFrontmatter: false };
  }
  const endIdx = normalized.indexOf('\n---', 4);
  if (endIdx === -1) {
    return { frontmatter: {}, body: normalized, hasFrontmatter: false };
  }
  const afterClose = normalized.slice(endIdx + 4);
  const body = afterClose.startsWith('\n') ? afterClose.slice(1) : afterClose;
  const fmBlock = normalized.slice(4, endIdx);
  /** @type {Record<string, any>} */
  const frontmatter = {};
  let currentListKey = null;

  for (const line of fmBlock.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (trimmed.startsWith('- ') && currentListKey) {
      if (!Array.isArray(frontmatter[currentListKey])) frontmatter[currentListKey] = [];
      frontmatter[currentListKey].push(parseScalar(trimmed.slice(2)));
      continue;
    }
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const key = line.slice(0, colonIdx).trim();
    const rest = line.slice(colonIdx + 1).trim();
    if (!rest) {
      frontmatter[key] = [];
      currentListKey = key;
    } else {
      frontmatter[key] = parseScalar(rest);
      currentListKey = null;
    }
  }
  return { frontmatter, body, hasFrontmatter: true };
}

const COMMENT_META_KEY_MAP = Object.freeze({
  '标题': 'title',
  '推荐标题': 'title',
  'title': 'title',
  '投稿分类': 'category',
  '分类': 'category',
  'category': 'category',
  '推荐标签': 'tags',
  '标签': 'tags',
  'tags': 'tags',
  'tag': 'tags',
  '摘要': 'briefContent',
  '简介': 'briefContent',
  'summary': 'briefContent',
  'description': 'briefContent',
  'brief_content': 'briefContent',
  '封面': 'coverImage',
  'cover': 'coverImage',
  'cover_image': 'coverImage',
  '平台': 'platform',
  'platform': 'platform',
  'ai声明': 'aiDisclosure',
  'ai_disclosure': 'aiDisclosure',
  'ai_disclosure_level': 'aiDisclosureLevel',
  'canonical_url': 'canonicalUrl',
  'canonical': 'canonicalUrl',
  '原文链接': 'canonicalUrl',
  'series': 'series',
  '系列': 'series',
  'slug': 'slug',
  'url_slug': 'slug',
});

export function splitTagsString(raw) {
  if (Array.isArray(raw)) {
    return raw.map((t) => String(t).trim()).filter(Boolean);
  }
  const text = String(raw || '').trim();
  if (!text) return [];
  return text
    .split(/[、,，;；]+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

/**
 * Non-invasively parse leading HTML review comment blocks (<!-- ... -->)
 * commonly used in standalone platform drafts without mutating source files.
 */
export function parseLeadingCommentMeta(rawMarkdown) {
  let out = String(rawMarkdown || '').replace(/\r\n/g, '\n');
  /** @type {Record<string, any>} */
  const commentMeta = {};
  const strippedCommentBlocks = [];

  while (/^\s*<!--([\s\S]*?)-->\s*/.test(out)) {
    const m = out.match(/^\s*<!--([\s\S]*?)-->\s*/);
    const blockInner = m[1];
    strippedCommentBlocks.push(m[0]);
    out = out.slice(m[0].length);

    for (const rawLine of blockInner.split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      const sepMatch = line.match(/^([^:：]+)\s*[:：]\s*(.+)$/);
      if (!sepMatch) continue;
      const rawKey = sepMatch[1].trim().toLowerCase();
      const mapped = COMMENT_META_KEY_MAP[rawKey];
      if (!mapped) continue;
      const value = sepMatch[2].trim();
      if (mapped === 'tags') {
        commentMeta.tags = splitTagsString(value);
      } else {
        commentMeta[mapped] = value;
      }
    }
  }

  return {
    commentMeta,
    body: out,
    hasCommentMeta: Object.keys(commentMeta).length > 0,
    strippedCommentBlocks,
  };
}

/**
 * Extract a leading `# H1` heading if present at the top of the Markdown body.
 */
export function extractLeadingH1(body) {
  const normalized = String(body || '').replace(/\r\n/g, '\n');
  const m = normalized.match(/^\s*#\s+([^\n]+)\n?/);
  if (!m) {
    return { h1Title: '', bodyWithoutH1: normalized };
  }
  const h1Title = m[1].trim();
  const bodyWithoutH1 = normalized.slice(m[0].length).replace(/^\n+/, '');
  return { h1Title, bodyWithoutH1 };
}

/**
 * Non-invasive 3-tier MetadataResolver (read-only on original source Markdown):
 *   1. Explicit runtime overrides (CLI / WebUI / Agent)
 *   2. YAML Frontmatter
 *   3. Leading <!-- ... --> review comment header + leading # H1 title
 */
export function resolveArticleMetadata(rawMarkdown, options = {}) {
  const normalizedRaw = String(rawMarkdown || '').replace(/\r\n/g, '\n');
  const { frontmatter, body: afterFm, hasFrontmatter } = parseFrontmatter(normalizedRaw);
  const {
    commentMeta,
    body: afterComments,
    hasCommentMeta,
    strippedCommentBlocks,
  } = parseLeadingCommentMeta(afterFm);

  const shouldStripComments =
    options.stripLeadingComments === true || (!hasFrontmatter && strippedCommentBlocks.length > 0);
  let compiledBody = shouldStripComments ? afterComments : afterFm;

  const { h1Title, bodyWithoutH1 } = extractLeadingH1(compiledBody);
  const overrides = options.overrides || {};

  const fmTitle = String(frontmatter.title || '').trim();
  const cmTitle = String(commentMeta.title || '').trim();
  const ovTitle = String(overrides.title || '').trim();
  const titleFromH1 = !ovTitle && !fmTitle && !cmTitle && Boolean(h1Title);
  const title = ovTitle || fmTitle || cmTitle || h1Title;

  if (titleFromH1 && options.stripLeadingH1WhenUnstructured) {
    compiledBody = bodyWithoutH1;
  }

  const fmCategories = Array.isArray(frontmatter.categories)
    ? frontmatter.categories.flat(Infinity).map((c) => String(c || '').trim()).filter(Boolean)
    : typeof frontmatter.categories === 'string' && frontmatter.categories.trim()
      ? splitTagsString(frontmatter.categories)
      : [];
  const ovCategories = Array.isArray(overrides.categories)
    ? overrides.categories.flat(Infinity).map((c) => String(c || '').trim()).filter(Boolean)
    : typeof overrides.categories === 'string' && overrides.categories.trim()
      ? splitTagsString(overrides.categories)
      : [];
  const fmCategory = String(frontmatter.category || fmCategories[0] || '').trim();
  const cmCategory = String(commentMeta.category || '').trim();
  const ovCategory = String(overrides.category || ovCategories[0] || '').trim();
  const category = ovCategory || fmCategory || cmCategory;
  const categories = ovCategories.length > 0 ? ovCategories : fmCategories.length > 0 ? fmCategories : category ? [category] : [];

  const fmTags = splitTagsString(frontmatter.tags ?? frontmatter.tag ?? []);
  const cmTags = Array.isArray(commentMeta.tags) ? commentMeta.tags : [];
  const ovTags = splitTagsString(overrides.tags ?? []);
  let tags = ovTags.length > 0 ? ovTags : fmTags.length > 0 ? fmTags : cmTags;

  const fmBrief = String(
    frontmatter.brief_content || frontmatter.summary || frontmatter.description || ''
  ).trim();
  const cmBrief = String(commentMeta.briefContent || '').trim();
  const ovBrief = String(overrides.briefContent || overrides.brief || '').trim();
  let briefContent = ovBrief || fmBrief || cmBrief;

  const fmCover = String(frontmatter.cover_image || frontmatter.cover || '').trim();
  const cmCover = String(commentMeta.coverImage || '').trim();
  const ovCover = String(overrides.coverImage || overrides.cover || '').trim();
  const coverImage = ovCover || fmCover || cmCover;

  const canonicalUrl = String(
    overrides.canonicalUrl || overrides.canonical_url || frontmatter.canonical_url || frontmatter.canonical || commentMeta.canonicalUrl || ''
  ).trim();
  const series = String(overrides.series || frontmatter.series || commentMeta.series || '').trim();
  const slug = String(overrides.slug || frontmatter.slug || commentMeta.slug || '').trim();
  const aiDisclosureLevel = String(
    overrides.aiDisclosureLevel || overrides.ai_disclosure_level || frontmatter.ai_disclosure_level || commentMeta.aiDisclosureLevel || ''
  ).trim();
  const abbrlink = String(overrides.abbrlink || frontmatter.abbrlink || commentMeta.abbrlink || '').trim();
  const subreddit = String(overrides.subreddit || frontmatter.subreddit || commentMeta.subreddit || '').trim();
  const submitUrl = String(
    overrides.submitUrl || overrides.submit_url || frontmatter.submit_url || frontmatter.submitUrl || commentMeta.submitUrl || ''
  ).trim();
  const hnType = String(overrides.hnType || overrides.hn_type || frontmatter.hn_type || frontmatter.hnType || commentMeta.hnType || '').trim();
  const redditMode = String(
    overrides.redditMode || overrides.reddit_mode || frontmatter.reddit_mode || frontmatter.redditMode || ''
  ).trim();

  const metadataWarnings = [];
  const clampLimits = !hasFrontmatter ? options.clampNonFrontmatterLimits || null : null;
  if (clampLimits) {
    if (
      typeof clampLimits.maxTagsCount === 'number' &&
      clampLimits.maxTagsCount > 0 &&
      tags.length > clampLimits.maxTagsCount
    ) {
      const dropped = tags.slice(clampLimits.maxTagsCount);
      tags = tags.slice(0, clampLimits.maxTagsCount);
      metadataWarnings.push({
        level: 'WARN',
        code: 'AUTO_CLAMPED_TAGS',
        field: 'tags',
        message: `从注释头提取的标签超出上限 ${clampLimits.maxTagsCount}，已临时截取前 ${clampLimits.maxTagsCount} 个（忽略：${dropped.join('、')}，未修改原稿）`,
      });
    }
    if (
      typeof clampLimits.maxBriefLength === 'number' &&
      clampLimits.maxBriefLength > 1 &&
      briefContent.length > clampLimits.maxBriefLength
    ) {
      briefContent = `${briefContent.slice(0, clampLimits.maxBriefLength - 1)}…`;
      metadataWarnings.push({
        level: 'WARN',
        code: 'AUTO_CLAMPED_BRIEF',
        field: 'brief_content',
        message: `从注释头提取的摘要超过 ${clampLimits.maxBriefLength} 字，已临时截断至 ${clampLimits.maxBriefLength} 字（未修改原稿）`,
      });
    }
  }

  let metadataSource = 'body_fallback';
  if (Object.keys(overrides).some((k) => Boolean(overrides[k]))) {
    metadataSource = hasFrontmatter ? 'frontmatter+override' : 'override';
  } else if (hasFrontmatter) {
    metadataSource = 'frontmatter';
  } else if (hasCommentMeta) {
    metadataSource = titleFromH1 ? 'comment_header+h1' : 'comment_header';
  }

  return {
    hasFrontmatter,
    hasCommentMeta,
    metadataSource,
    frontmatter,
    commentMeta,
    title,
    category,
    categories,
    tags,
    briefContent,
    coverImage,
    canonicalUrl,
    series,
    slug,
    aiDisclosureLevel,
    abbrlink,
    subreddit,
    submitUrl,
    hnType,
    redditMode,
    body: compiledBody,
    metadataWarnings,
    rawFingerprint: sha256(normalizedRaw),
  };
}

export function splitMarkdownSegments(markdown) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  /** @type {Array<{ type: 'prose' | 'code_block' | 'inline_code', content: string, line: number }>} */
  const segments = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let fenceStartLine = 1;
  let fenceBuffer = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (inFence) {
      fenceBuffer.push(line);
      if (fenceMatch && fenceMatch[1][0] === fenceChar && fenceMatch[1].length >= fenceLen && fenceMatch[2].trim() === '') {
        segments.push({ type: 'code_block', content: fenceBuffer.join('\n'), line: fenceStartLine });
        inFence = false;
        fenceBuffer = [];
      }
      continue;
    }
    if (fenceMatch) {
      inFence = true;
      fenceChar = fenceMatch[1][0];
      fenceLen = fenceMatch[1].length;
      fenceStartLine = lineNo;
      fenceBuffer = [line];
      continue;
    }
    let cursor = 0;
    const inlineRegex = /(`+)([^`]*?)\1/g;
    let m;
    while ((m = inlineRegex.exec(line)) !== null) {
      if (m.index > cursor) {
        segments.push({ type: 'prose', content: line.slice(cursor, m.index), line: lineNo });
      }
      segments.push({ type: 'inline_code', content: m[0], line: lineNo });
      cursor = m.index + m[0].length;
    }
    if (cursor < line.length) {
      segments.push({ type: 'prose', content: line.slice(cursor), line: lineNo });
    }
  }
  if (inFence && fenceBuffer.length > 0) {
    segments.push({ type: 'code_block', content: fenceBuffer.join('\n'), line: fenceStartLine });
  }
  return segments;
}

export function isLocalImagePath(target) {
  const value = String(target || '').trim();
  if (!value) return false;
  if (/^(https?:)?\/\//i.test(value)) return false;
  if (/^data:image\//i.test(value)) return false;
  return true;
}

export function extractImageReferences(body) {
  const segments = splitMarkdownSegments(body);
  const images = [];
  const imgRegex = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  for (const seg of segments) {
    if (seg.type !== 'prose') continue;
    let m;
    while ((m = imgRegex.exec(seg.content)) !== null) {
      const src = m[2].trim();
      images.push({ raw: m[0], alt: m[1], src, line: seg.line, isLocal: isLocalImagePath(src) });
    }
  }
  return images;
}

export function canonicalizeArticle(article) {
  const normalizedTags = Array.isArray(article.tags)
    ? [...article.tags].map((t) => String(t).trim()).filter(Boolean).sort()
    : [];
  const normalizedBody = String(article.body || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .trim();

  const payload = {
    title: String(article.title || '').trim(),
    category: String(article.category || '').trim(),
    tags: normalizedTags,
    briefContent: String(article.briefContent || '').trim(),
    coverImage: String(article.coverImage || '').trim(),
    body: normalizedBody,
  };
  // Backward-compatible: only include optional overseas fields when non-empty so domestic fingerprints never drift
  const canonicalUrl = String(article.canonicalUrl || '').trim();
  const series = String(article.series || '').trim();
  const slug = String(article.slug || '').trim();
  if (canonicalUrl) payload.canonicalUrl = canonicalUrl;
  if (series) payload.series = series;
  if (slug) payload.slug = slug;
  return JSON.stringify(payload);
}

export function computeArticleFingerprint(article) {
  return sha256(canonicalizeArticle(article));
}

export function computeImageFingerprint(buffer) {
  return sha256(buffer);
}

export async function loadMarkdownArticle(markdownPath, options = {}) {
  const absPath = path.resolve(markdownPath);
  const raw = await fs.readFile(absPath, 'utf8');
  const resolved = resolveArticleMetadata(raw, options);
  const images = extractImageReferences(resolved.body);

  const article = {
    sourcePath: absPath,
    baseDir: path.dirname(absPath),
    hasFrontmatter: resolved.hasFrontmatter,
    hasCommentMeta: resolved.hasCommentMeta,
    metadataSource: resolved.metadataSource,
    frontmatter: resolved.frontmatter,
    commentMeta: resolved.commentMeta,
    metadataWarnings: resolved.metadataWarnings,
    rawFingerprint: resolved.rawFingerprint,
    title: resolved.title,
    category: resolved.category,
    categories: resolved.categories,
    tags: resolved.tags,
    briefContent: resolved.briefContent,
    coverImage: resolved.coverImage,
    canonicalUrl: resolved.canonicalUrl,
    series: resolved.series,
    slug: resolved.slug,
    aiDisclosureLevel: resolved.aiDisclosureLevel,
    abbrlink: resolved.abbrlink,
    subreddit: resolved.subreddit,
    submitUrl: resolved.submitUrl,
    hnType: resolved.hnType,
    redditMode: resolved.redditMode,
    body: resolved.body,
    images,
  };
  return { ...article, fingerprint: computeArticleFingerprint(article) };
}
