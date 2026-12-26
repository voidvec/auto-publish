import { splitMarkdownSegments } from './content.mjs';

const ALLOWED_FOREM_TAGS = new Set([
  'raw',
  'endraw',
  'embed',
  'liquid',
  'details',
  'enddetails',
  'cta',
  'youtube',
  'github',
  'gist',
  'codepen',
  'twitter',
  'link',
  'stackblitz',
  'codesandbox',
  'glitch',
  'vimeo',
  'soundcloud',
  'spotify',
  'asciinema',
  'katex',
  'endkatex',
]);

/**
 * Convert 4-space indented code blocks (outside existing fenced code blocks and list continuations)
 * into fenced ``` code blocks so Forem's Liquid parser auto-protects `{{ ... }}` inside them.
 */
export function convertIndentedCodeToFenced(markdown) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let prevNonBlankWasList = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (inFence) {
      out.push(line);
      if (fenceMatch && fenceMatch[1][0] === fenceChar && fenceMatch[1].length >= fenceLen && fenceMatch[2].trim() === '') {
        inFence = false;
      }
      continue;
    }
    if (fenceMatch) {
      inFence = true;
      fenceChar = fenceMatch[1][0];
      fenceLen = fenceMatch[1].length;
      prevNonBlankWasList = false;
      out.push(line);
      continue;
    }

    const isBlank = line.trim() === '';
    const isPrevBlank = i === 0 || lines[i - 1].trim() === '';
    const isIndentedCode = /^(?: {4}|\t)/.test(line) && !isBlank;

    if (isIndentedCode && isPrevBlank && !prevNonBlankWasList) {
      const block = [];
      let j = i;
      while (j < lines.length) {
        if (/^(?: {4}|\t)/.test(lines[j])) {
          block.push(lines[j].replace(/^(?: {4}|\t)/, ''));
          j++;
        } else if (lines[j].trim() === '' && j + 1 < lines.length && /^(?: {4}|\t)/.test(lines[j + 1])) {
          block.push('');
          j++;
        } else {
          break;
        }
      }
      out.push('```');
      out.push(...block);
      out.push('```');
      i = j - 1;
      prevNonBlankWasList = false;
      continue;
    }

    if (!isBlank) {
      prevNonBlankWasList = /^\s*(?:[-*+]|\d+\.)\s+/.test(line);
    }
    out.push(line);
  }

  return out.join('\n');
}

function isAllowedForemTag(tagExpr) {
  const m = String(tagExpr || '').match(/^\{%-?\s*([a-zA-Z0-9_]+)/);
  if (!m) return false;
  return ALLOWED_FOREM_TAGS.has(m[1].toLowerCase());
}

/**
 * Protect plain prose segments against Forem Liquid template collisions (`{{`, `}}`, non-whitelisted `{% ... %}`).
 * - Strictly preserves fenced code blocks, inline backtick code, and existing `{% raw %}...{% endraw %}` blocks (idempotent).
 * - Converts 4-space indented code blocks to fenced code blocks first.
 */
export function protectDevtoLiquidProse(markdown) {
  const normalized = convertIndentedCodeToFenced(markdown);
  const warnings = [];
  let wrappedCount = 0;

  // Step 1: Split out existing {% raw %}...{% endraw %} blocks verbatim for idempotency
  const rawSplitRe = /(\{%-?\s*raw\s*-?%\}[\s\S]*?\{%-?\s*endraw\s*-?%\})/gi;
  const parts = normalized.split(rawSplitRe);

  const processedParts = parts.map((part, idx) => {
    // Odd indices are existing {% raw %}...{% endraw %} blocks -> keep verbatim
    if (idx % 2 === 1) return part;

    // Step 2: Process line-by-line preserving fenced code blocks and inline code
    const segments = splitMarkdownSegments(part);
    const byLine = new Map();
    const fenceBlocks = [];

    // Reconstruct exact structure while only transforming `prose` segments
    const lines = part.split('\n');
    const lineProseTransform = (lineText) => {
      let cursor = 0;
      let res = '';
      const inlineRe = /(`+)([^`]*?)\1/g;
      let m;
      const transformProse = (prose) => {
        // Match either {% ... %} tags or {{ / }} braces
        return prose.replace(/(\{%[\s\S]*?%\}|\{\{|\}\})/g, (token) => {
          if (token.startsWith('{%') && isAllowedForemTag(token)) {
            return token;
          }
          wrappedCount += 1;
          return `{% raw %}${token}{% endraw %}`;
        });
      };

      while ((m = inlineRe.exec(lineText)) !== null) {
        if (m.index > cursor) {
          res += transformProse(lineText.slice(cursor, m.index));
        }
        res += m[0]; // inline code untouched!
        cursor = m.index + m[0].length;
      }
      if (cursor < lineText.length) {
        res += transformProse(lineText.slice(cursor));
      }
      return res;
    };

    // Walk lines with fence tracking so fenced blocks remain 100% untouched
    let inFence = false;
    let fenceChar = '';
    let fenceLen = 0;
    const outLines = [];
    for (const line of lines) {
      const fm = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
      if (inFence) {
        outLines.push(line);
        if (fm && fm[1][0] === fenceChar && fm[1].length >= fenceLen && fm[2].trim() === '') {
          inFence = false;
        }
        continue;
      }
      if (fm) {
        inFence = true;
        fenceChar = fm[1][0];
        fenceLen = fm[1].length;
        outLines.push(line);
        continue;
      }
      outLines.push(lineProseTransform(line));
    }

    // Keep reference to segments unused check clean
    void segments;
    void byLine;
    void fenceBlocks;
    return outLines.join('\n');
  });

  if (wrappedCount > 0) {
    warnings.push({
      level: 'WARN',
      code: 'TEMPLATE_BRACES_WRAPPED',
      field: 'body',
      message: `检测到正文中含 ${wrappedCount} 处裸 Liquid 花括号/非白名单标签，已在 Dev.to 编译产物中自动用 {% raw %} 隔离（未修改原稿）`,
    });
  }

  return {
    body: processedParts.join(''),
    wrappedCount,
    warnings,
  };
}
