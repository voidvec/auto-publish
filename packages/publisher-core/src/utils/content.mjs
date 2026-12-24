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
  const normalized = String(rawMarkdown || '').replace(/\r\n/g, '\n');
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

  return JSON.stringify({
    title: String(article.title || '').trim(),
    category: String(article.category || '').trim(),
    tags: normalizedTags,
    briefContent: String(article.briefContent || '').trim(),
    coverImage: String(article.coverImage || '').trim(),
    body: normalizedBody,
  });
}

export function computeArticleFingerprint(article) {
  return sha256(canonicalizeArticle(article));
}

export function computeImageFingerprint(buffer) {
  return sha256(buffer);
}

export async function loadMarkdownArticle(markdownPath) {
  const absPath = path.resolve(markdownPath);
  const raw = await fs.readFile(absPath, 'utf8');
  const { frontmatter, body, hasFrontmatter } = parseFrontmatter(raw);
  const tagsRaw = frontmatter.tags ?? frontmatter.tag ?? [];
  const tags = Array.isArray(tagsRaw)
    ? tagsRaw.map((t) => String(t).trim()).filter(Boolean)
    : typeof tagsRaw === 'string' && tagsRaw.trim()
      ? tagsRaw.split(',').map((t) => t.trim()).filter(Boolean)
      : [];
  const title = String(frontmatter.title || '').trim();
  const category = String(frontmatter.category || '').trim();
  const briefContent = String(frontmatter.brief_content || frontmatter.summary || frontmatter.description || '').trim();
  const coverImage = String(frontmatter.cover_image || frontmatter.cover || '').trim();
  const images = extractImageReferences(body);

  const article = {
    sourcePath: absPath,
    baseDir: path.dirname(absPath),
    hasFrontmatter,
    frontmatter,
    title,
    category,
    tags,
    briefContent,
    coverImage,
    body,
    images,
  };
  return { ...article, fingerprint: computeArticleFingerprint(article) };
}
