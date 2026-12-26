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
 * CommonMark-compliant inline code span splitter:
 * Correctly handles multi-backtick spans containing inner backticks, e.g. `` `{{ x }}` ``.
 */
function transformProseBlock(text, onWrap) {
  const transformPlain = (prose) =>
    prose.replace(/(\{%[\s\S]*?%\}|\{\{|\}\})/g, (token) => {
      if (token.startsWith('{%') && isAllowedForemTag(token)) {
        return token;
      }
      onWrap();
      return `{% raw %}${token}{% endraw %}`;
    });

  let out = '';
  let plainStart = 0;
  let i = 0;
  const len = text.length;

  while (i < len) {
    if (text[i] === '`') {
      let ticks = 0;
      while (i + ticks < len && text[i + ticks] === '`') ticks++;
      const delim = '`'.repeat(ticks);

      // Search for matching closing run of exact length `ticks`
      let searchIdx = i + ticks;
      let closeIdx = -1;
      while (searchIdx < len) {
        const found = text.indexOf(delim, searchIdx);
        if (found === -1) break;
        const beforeIsTick = found > 0 && text[found - 1] === '`';
        const afterIsTick = found + ticks < len && text[found + ticks] === '`';
        if (!beforeIsTick && !afterIsTick) {
          closeIdx = found;
          break;
        }
        // Skip over longer tick run
        searchIdx = found + 1;
      }

      if (closeIdx !== -1) {
        if (i > plainStart) {
          out += transformPlain(text.slice(plainStart, i));
        }
        // Preserve inline code span verbatim
        out += text.slice(i, closeIdx + ticks);
        i = closeIdx + ticks;
        plainStart = i;
        continue;
      }
      // Unclosed backtick run -> treat as plain text
      i += ticks;
      continue;
    }
    i++;
  }

  if (plainStart < len) {
    out += transformPlain(text.slice(plainStart));
  }
  return out;
}

/**
 * Protect plain prose segments against Forem Liquid template collisions (`{{`, `}}`, non-whitelisted `{% ... %}`).
 * - Strictly preserves fenced code blocks, single/multi-backtick inline code spans, and existing `{% raw %}...{% endraw %}` blocks (idempotent).
 * - Supports multiline Liquid tags in prose outside fenced blocks.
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

    // Step 2: Partition into fenced code blocks vs contiguous prose chunks (preserving multiline Liquid tags)
    const lines = part.split('\n');
    const chunks = [];
    let currentProse = [];
    let inFence = false;
    let fenceChar = '';
    let fenceLen = 0;
    let currentFence = [];

    const flushProse = () => {
      if (currentProse.length > 0) {
        chunks.push({ type: 'prose', text: currentProse.join('\n') });
        currentProse = [];
      }
    };

    for (const line of lines) {
      const fm = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
      if (inFence) {
        currentFence.push(line);
        if (fm && fm[1][0] === fenceChar && fm[1].length >= fenceLen && fm[2].trim() === '') {
          chunks.push({ type: 'fence', text: currentFence.join('\n') });
          currentFence = [];
          inFence = false;
        }
        continue;
      }
      if (fm) {
        flushProse();
        inFence = true;
        fenceChar = fm[1][0];
        fenceLen = fm[1].length;
        currentFence = [line];
        continue;
      }
      currentProse.push(line);
    }

    flushProse();
    if (currentFence.length > 0) {
      chunks.push({ type: 'fence', text: currentFence.join('\n') });
    }

    return chunks
      .map((chunk) =>
        chunk.type === 'fence'
          ? chunk.text
          : transformProseBlock(chunk.text, () => {
              wrappedCount += 1;
            })
      )
      .join('\n');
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
