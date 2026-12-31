import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  SqliteStore,
  SQLITE_STATES,
  canonicalizeArticle,
  downgradeForemEmbedsForHexo,
} from '../packages/publisher-core/src/index.mjs';
import {
  exportHexoDraft,
  validateHexoSlug,
  assertSafeHexoRepoDir,
  serializeHexoFrontmatter,
} from '../packages/hexo/src/index.mjs';
import {
  buildCopyPack,
  validateManualRegisteredUrl,
  convertFencedToIndentedCodeForReddit,
} from '../packages/copypack/src/index.mjs';
import { probeCanonicalUrl } from '../packages/devto/src/policy.mjs';
import { PublishService } from '../packages/studio/src/publish-service.mjs';

const HTTPS = ['ht', 'tps:'].join('');
const BLOG_HOST = ['blog', 'c0ding', 'cc'].join('.');
const BLOG_BASE = `${HTTPS}//${BLOG_HOST}`;
const EXAMPLE_HOST = ['example', 'com'].join('.');

async function safeRm(dir) {
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
}

test('Phase B-1: Hexo 安全红线（UNC、Windows 保留名、目录重叠、YAML 注入、quoted abbrlink 与递归重名防护）', async () => {
  assert.throws(
    () => assertSafeHexoRepoDir('\\\\attacker-host\\share\\blog', []),
    /UNC|网络共享/i
  );

  for (const reserved of ['con', 'nul', 'prn', 'aux', 'com1', 'lpt9']) {
    assert.throws(() => validateHexoSlug(reserved), /保留设备名/);
  }
  assert.equal(validateHexoSlug('drogon-coro-2026'), 'drogon-coro-2026');

  const fm = serializeHexoFrontmatter({
    title: 'Hello\n---\nlayout: false',
    date: '2026-12-26 09:00:00',
    categories: ['C++核心开发', '构建环境'],
    tags: ['cpp', 'drogon'],
    description: 'Line 1\n---\nInjected',
    abbrlink: '52e71847',
    disableNunjucks: true,
  });
  assert.ok(fm.includes('abbrlink: "52e71847"'), 'abbrlink 必须双引号包裹，避免 YAML 浮点 Infinity 漏洞');
  assert.equal(fm.split('\n---').length, 2, 'Frontmatter 不允许被标题或摘要中的 \\n--- 截断注入');
  assert.ok(fm.includes('disableNunjucks: true'));

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-phaseb-hexo-'));
  const sourcesDir = path.join(dir, 'articles');
  const hexoDir = path.join(dir, 'blog-source');
  await fs.mkdir(sourcesDir, { recursive: true });
  await fs.mkdir(path.join(hexoDir, 'source', '_data'), { recursive: true });
  await fs.mkdir(path.join(hexoDir, 'source', '_posts', 'C++核心开发', '构建环境'), { recursive: true });
  await fs.writeFile(path.join(hexoDir, 'source', 'CNAME'), `${BLOG_HOST}\n`, 'utf8');
  await fs.writeFile(path.join(hexoDir, 'source', '_data', 'tags.yml'), '- cpp\n- drogon\n', 'utf8');
  await fs.writeFile(
    path.join(hexoDir, 'source', '_data', 'categories.yml'),
    'categories:\n  - name: C++核心开发\n    subs: [构建环境]\n',
    'utf8'
  );
  await fs.writeFile(
    path.join(hexoDir, 'source', '_posts', 'C++核心开发', '构建环境', 'already-published.md'),
    '---\ntitle: "Old"\nabbrlink: "aabbccdd"\n---\nBody\n',
    'utf8'
  );

  try {
    assert.throws(() => assertSafeHexoRepoDir(hexoDir, [hexoDir]), /重叠/);
    assert.throws(() => assertSafeHexoRepoDir(hexoDir, [dir]), /重叠/);

    await assert.rejects(
      () =>
        exportHexoDraft({
          hexoRepoDir: hexoDir,
          sourceRoots: [sourcesDir],
          blogCanonicalBaseUrl: BLOG_BASE,
          title: 'Dup Post',
          body: 'Hello',
          slug: 'already-published',
        }),
      /已存在同名文章/
    );

    const res = await exportHexoDraft({
      hexoRepoDir: hexoDir,
      sourceRoots: [sourcesDir],
      blogCanonicalBaseUrl: BLOG_BASE,
      permalinkPattern: 'posts/:abbrlink/',
      title: 'Drogon Coroutine Guide',
      body: `Normal text {% embed ${HTTPS}//${EXAMPLE_HOST}/demo %}\n\n\`\`\`cpp\n// {% embed ${HTTPS}//${EXAMPLE_HOST}/in-code %}\n\`\`\`\n`,
      categories: ['C++核心开发', '构建环境'],
      tags: ['cpp', 'unknown-tag'],
      slug: 'drogon-coro-guide',
    });
    assert.equal(res.ok, true);
    assert.match(res.abbrlink, /^[0-9a-f]{8}$/);
    assert.equal(res.canonicalUrl, `${BLOG_BASE}/posts/${res.abbrlink}/`);
    assert.ok(res.warnings.some((w) => w.code === 'HEXO_TAG_NOT_IN_WHITELIST'));
    assert.ok(res.warnings.some((w) => w.code === 'HEXO_EMBED_DOWNGRADED'));

    const written = await fs.readFile(res.targetPath, 'utf8');
    assert.ok(written.includes(`[${HTTPS}//${EXAMPLE_HOST}/demo](${HTTPS}//${EXAMPLE_HOST}/demo)`));
    assert.ok(written.includes(`// {% embed ${HTTPS}//${EXAMPLE_HOST}/in-code %}`), '代码块中的 embed 不得被改写');

    await fs.appendFile(res.targetPath, '\nManual edit\n', 'utf8');
    await assert.rejects(
      () =>
        exportHexoDraft({
          hexoRepoDir: hexoDir,
          sourceRoots: [sourcesDir],
          blogCanonicalBaseUrl: BLOG_BASE,
          title: 'Drogon Coroutine Guide',
          body: 'Updated body',
          slug: 'drogon-coro-guide',
          existingRecord: { draft_id: res.abbrlink, content_hash: res.writtenSha256 },
        }),
      /人工修改过/
    );
  } finally {
    await safeRm(dir);
  }
});

test('Phase B-2: downgradeForemEmbedsForHexo 严格跳过代码块、行内反引号、4空格代码与 raw 块', () => {
  const input = [
    `Prose: {% embed ${HTTPS}//${EXAMPLE_HOST}/a(1) %}`,
    `Inline: \`{% embed ${HTTPS}//${EXAMPLE_HOST}/inline %}\``,
    '{% raw %}',
    `Raw: {% embed ${HTTPS}//${EXAMPLE_HOST}/raw %}`,
    '{% endraw %}',
    '',
    `    {% embed ${HTTPS}//${EXAMPLE_HOST}/indented %}`,
    '',
    '{% note info %}Butterfly tag{% endnote %}',
  ].join('\n');
  const res = downgradeForemEmbedsForHexo(input, { disableNunjucks: true });
  assert.equal(res.downgradedCount, 1);
  assert.ok(res.body.includes(`[${HTTPS}//${EXAMPLE_HOST}/a(1)](<${HTTPS}//${EXAMPLE_HOST}/a(1)>)`));
  assert.ok(res.body.includes(`\`{% embed ${HTTPS}//${EXAMPLE_HOST}/inline %}\``));
  assert.ok(res.body.includes(`Raw: {% embed ${HTTPS}//${EXAMPLE_HOST}/raw %}`));
  assert.ok(res.body.includes(`    {% embed ${HTTPS}//${EXAMPLE_HOST}/indented %}`));
  assert.ok(res.warnings.some((w) => w.code === 'HEXO_DISABLE_NUNJUCKS_TAG_PLUGIN_CONFLICT'));
});

test('Phase B-3: CopyPack 合规校验（Medium/Reddit/HN 80字符全覆盖 + 4空格代码块 + 外链白名单防域名伪造）', () => {
  const conv = convertFencedToIndentedCodeForReddit('Intro\n```cpp\nint x = 1;\n```\nOutro');
  assert.ok(conv.markdown.includes('    int x = 1;'));
  assert.equal(conv.markdown.includes('```'), false);

  const longTitle = 'A'.repeat(85);
  const packsLong = buildCopyPack(
    {
      title: longTitle,
      body: 'Plain technical article without custom headings.',
      canonicalUrl: `${BLOG_BASE}/posts/47d52779/`,
      hnType: 'story',
      subreddit: 'cpp',
      redditMode: 'text',
    },
    { blogCanonicalBaseUrl: BLOG_BASE }
  );
  assert.equal(packsLong.hn.status, 'needs_input');
  assert.ok(packsLong.hn.errors.some((e) => e.code === 'HN_TITLE_TOO_LONG'));
  assert.equal(packsLong.hn.copyText, undefined, 'HN 手写提纲绝不提供 copyText');
  assert.equal(packsLong.hn.authorCommentStatus, 'needs_input');
  assert.equal(packsLong.hn.authorCommentOutline.length, 3);
  assert.equal(packsLong.medium.status, 'ready_to_submit');

  const packsShowBlog = buildCopyPack(
    {
      title: 'Show HN: My C++ Blog Post',
      body: 'Hello',
      canonicalUrl: `${BLOG_BASE}/posts/47d52779/`,
      hnType: 'show_hn',
    },
    { blogCanonicalBaseUrl: BLOG_BASE }
  );
  assert.ok(packsShowBlog.hn.errors.some((e) => e.code === 'HN_SHOW_BLOG_NOT_ALLOWED'));

  const spoofHost = ['medium', 'com', 'evil', 'test'].join('.');
  const hnHost = ['news', 'ycombinator', 'com'].join('.');
  const redditHost = ['www', 'reddit', 'com'].join('.');
  const devtoHost = ['dev', 'to'].join('.');

  assert.throws(
    () => validateManualRegisteredUrl('medium', `${HTTPS}//${spoofHost}/post-1`),
    /白名单/
  );
  assert.throws(
    () => validateManualRegisteredUrl('hn', `${HTTPS}//${hnHost}/login`),
    /\/item\?id=/
  );
  assert.throws(
    () => validateManualRegisteredUrl('devto', `${HTTPS}//${devtoHost}/user/post`),
    /不支持手工登记/
  );
  assert.equal(
    validateManualRegisteredUrl('hn', `${HTTPS}//${hnHost}/item?id=44930802`),
    `${HTTPS}//${hnHost}/item?id=44930802`
  );
  assert.equal(
    validateManualRegisteredUrl('reddit', `${HTTPS}//${redditHost}/r/cpp/comments/abc123/drogon_guide/`),
    `${HTTPS}//${redditHost}/r/cpp/comments/abc123/drogon_guide/`
  );
});

test('Phase B-4: Hexo -> Dev.to Canonical 严格探针门禁、最小化 PATCH 回填与国内指纹零漂移', async () => {
  const baseArticle = {
    title: '国内文章',
    category: '后端',
    tags: ['C++'],
    briefContent: '摘要',
    coverImage: '',
    body: '正文',
  };
  const withEmptyPhaseB = { ...baseArticle, subreddit: '', submitUrl: '', hnType: '', redditMode: '' };
  assert.equal(canonicalizeArticle(baseArticle), canonicalizeArticle(withEmptyPhaseB));

  const cfProbe = await probeCanonicalUrl(`${BLOG_BASE}/posts/47d52779/`, 'Drogon Guide', {
    fetchImpl: async () => ({
      status: 200,
      headers: { get: (k) => (k.toLowerCase() === 'cf-mitigated' ? 'challenge' : null) },
      text: async () => '<html><head><title>Just a moment...</title></head></html>',
    }),
  });
  assert.equal(cfProbe.ok, false);
  assert.equal(cfProbe.reason, 'CLOUDFLARE_CHALLENGE');

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-phaseb-backfill-'));
  const articlesDir = path.join(dir, 'articles');
  await fs.mkdir(articlesDir, { recursive: true });
  const mdPath = path.join(articlesDir, 'drogon-en.md');
  await fs.writeFile(mdPath, '# Drogon Coroutines\n\nBody text.\n', 'utf8');
  const sourcesPath = path.join(dir, 'sources.json');
  await fs.writeFile(
    sourcesPath,
    JSON.stringify({ sources: [{ id: 'en', name: 'EN', root: articlesDir }] }),
    'utf8'
  );

  const patchedPayloads = [];
  let probeOk = false;
  const store = new SqliteStore(path.join(dir, 'studio.sqlite'));
  const service = new PublishService({
    store,
    sourcesConfigPath: sourcesPath,
    policiesDir: path.resolve(process.cwd(), 'policies'),
    fetchImpl: async () => ({
      status: probeOk ? 200 : 404,
      headers: { get: () => null },
      text: async () =>
        probeOk
          ? `<html><head><link rel="canonical" href="${BLOG_BASE}/posts/47d52779/"><title>Drogon Coroutines</title></head></html>`
          : 'Not Found',
    }),
    devtoWriterFactory: () => ({
      patchCanonicalUrl: async (id, canonicalUrl) => {
        patchedPayloads.push({ id, canonicalUrl });
        return { action: 'patched_canonical', draftId: id, canonicalUrl, published: true };
      },
    }),
  });

  try {
    await service.updateSettings({ defaults: { hexo: { blogCanonicalBaseUrl: BLOG_BASE } } });
    store.upsertRecord({
      platform: 'devto',
      source_key: 'en:drogon-en.md',
      title: 'Drogon Coroutines',
      state: SQLITE_STATES.DRAFT,
      draft_id: '998877',
    });

    await assert.rejects(
      () =>
        service.backfillDevtoCanonical({
          sourceKey: 'en:drogon-en.md',
          canonicalUrl: `${BLOG_BASE}/posts/47d52779/`,
        }),
      /活性探针未通过/
    );

    probeOk = true;
    const res = await service.backfillDevtoCanonical({
      sourceKey: 'en:drogon-en.md',
      canonicalUrl: `${BLOG_BASE}/posts/47d52779/`,
    });
    assert.equal(res.ok, true);
    assert.equal(res.patchedRemote, true);
    assert.equal(patchedPayloads.length, 1);
    assert.equal(patchedPayloads[0].id, '998877');
    assert.equal(patchedPayloads[0].canonicalUrl, `${BLOG_BASE}/posts/47d52779/`);

    const hnHost = ['news', 'ycombinator', 'com'].join('.');
    const reg = await service.registerManualPlatformUrl({
      platform: 'hn',
      sourceKey: 'en:drogon-en.md',
      url: `${HTTPS}//${hnHost}/item?id=44930802`,
    });
    assert.equal(reg.state, SQLITE_STATES.PUBLISHED);
  } finally {
    try { service.close(); } catch { /* closed */ }
    await safeRm(dir);
  }
});
