import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  syncTaxonomy,
  loadTaxonomy,
  getLastGoodPath,
  TaxonomyError,
  DEFAULT_TAG_LIST_URL,
} from '../src/taxonomy/index.mjs';

function makeRawResponse(payload, status = 200) {
  const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return {
    status,
    text: async () => raw,
    json: async () => JSON.parse(raw),
  };
}

function makeMockFetch(categories, tagsByCat, recordedTagRequests = []) {
  return async (url, init = {}) => {
    const u = String(url);
    if (u.includes('query_category_briefs')) {
      return makeRawResponse({ err_no: 0, data: categories });
    }
    if (u.includes('query_tag_list')) {
      recordedTagRequests.push({ url: u, init });
      assert.equal(init.method, 'POST', 'query_tag_list 必须使用 POST');
      assert.equal(u, DEFAULT_TAG_LIST_URL, 'query_tag_list 不应拼接 category_id query string');
      const headers = init.headers || {};
      const contentType = headers['Content-Type'] || headers['content-type'] || '';
      assert.match(contentType, /application\/json/i);
      const body = JSON.parse(init.body || '{}');
      assert.equal(typeof body.category_id, 'string');
      assert.equal(typeof body.cursor, 'string');
      assert.equal(typeof body.limit, 'number');

      const allTags = tagsByCat[body.category_id] || [];
      const offset = Number(body.cursor) || 0;
      const page = allTags.slice(offset, offset + body.limit);
      const nextOffset = offset + page.length;
      return makeRawResponse({
        err_no: 0,
        data: page,
        cursor: String(nextOffset),
        has_more: nextOffset < allTags.length,
      });
    }
    return makeRawResponse({ err_no: 1 }, 404);
  };
}

test('juejin 迁移：taxonomy 缩水 >30% Fail-closed 阻断与 last-good 快照回滚', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-tax-'));
  const taxPath = path.join(tmpDir, 'juejin-taxonomy.json');
  const cats10 = Array.from({ length: 10 }, (_, i) => ({ category_id: `cat-${i}`, category_name: `分类${i}`, category_url: `c${i}` }));
  const tags10 = Object.fromEntries(cats10.map((c) => [c.category_id, [{ tag_id: `tag-${c.category_id}`, tag_name: `标签-${c.category_id}` }]]));

  const recorded = [];
  const res = await syncTaxonomy({ taxonomyPath: taxPath, fetchImpl: makeMockFetch(cats10, tags10, recorded), retryDelaysMs: [1, 1, 1] });
  assert.equal(res.categoriesCount, 10);
  assert.equal(recorded.length, 10);

  const cats6 = cats10.slice(0, 6);
  const tags6 = Object.fromEntries(cats6.map((c) => [c.category_id, tags10[c.category_id]]));
  await assert.rejects(
    () => syncTaxonomy({ taxonomyPath: taxPath, fetchImpl: makeMockFetch(cats6, tags6), retryDelaysMs: [1, 1, 1] }),
    (err) => err instanceof TaxonomyError && /缩水/.test(err.message)
  );

  await fs.writeFile(taxPath, '{bad-json', 'utf8');
  const rolledBack = await loadTaxonomy(taxPath);
  assert.equal(rolledBack.usedFallback, true);
  assert.equal(rolledBack.snapshot.categories.length, 10);
  await fs.access(getLastGoodPath(taxPath));
  await fs.rm(tmpDir, { recursive: true, force: true });
});

test('juejin taxonomy：POST 游标分页、64 位雪花 ID 字符串精度与空标签分类容错', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-tax-post-'));
  const taxPath = path.join(tmpDir, 'juejin-taxonomy.json');
  const catIdBackend = '7717586684593831946';
  const catIdEmpty = '7717586684593831999';
  const tagId1 = '7467857238494020123';
  const tagId2 = '7467857238494020456';
  const recorded = [];

  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('query_category_briefs')) {
      return makeRawResponse(
        `{"err_no":0,"data":[{"category_id":${catIdBackend},"category_name":"后端","category_url":"backend"},{"category_id":${catIdEmpty},"category_name":"综合","category_url":"all"}]}`
      );
    }
    if (u.includes('query_tag_list')) {
      const body = JSON.parse(init.body || '{}');
      recorded.push({ url: u, method: init.method, headers: init.headers, body });
      if (body.category_id === catIdEmpty) {
        return makeRawResponse('{"err_no":0,"data":[],"cursor":"0","has_more":false}');
      }
      if (body.cursor === '0') {
        return makeRawResponse(
          `{"err_no":0,"data":[{"tag_id":${tagId1},"tag_name":"C++"}],"cursor":"1","has_more":true}`
        );
      }
      // Second page includes duplicate tagId1 to verify deduplication + nested tag object shape
      return makeRawResponse(
        `{"err_no":0,"data":[{"tag_id":${tagId1},"tag_name":"C++"},{"tag":{"tag_id":${tagId2},"tag_name":"Drogon"}}],"cursor":"2","has_more":false}`
      );
    }
    return makeRawResponse({ err_no: 1 }, 404);
  };

  const res = await syncTaxonomy({
    taxonomyPath: taxPath,
    tagPageLimit: 1,
    fetchImpl,
    retryDelaysMs: [1, 1, 1],
  });
  assert.equal(res.categoriesCount, 2);
  assert.equal(res.tagsCount, 2);
  assert.equal(res.emptyCategoriesCount, 1);

  for (const req of recorded) {
    assert.equal(req.url, DEFAULT_TAG_LIST_URL);
    assert.equal(req.method, 'POST');
    assert.match(req.headers['Content-Type'], /application\/json/i);
    assert.equal(typeof req.body.category_id, 'string');
    assert.equal(typeof req.body.cursor, 'string');
    assert.equal(req.body.limit, 1);
    assert.equal(req.body.sort_type, 1);
  }
  assert.equal(recorded.length, 3);

  const loaded = await loadTaxonomy(taxPath);
  assert.equal(loaded.snapshot.categories[0].category_id, catIdBackend);
  assert.equal(loaded.snapshot.categories[1].category_id, catIdEmpty);
  assert.deepEqual(
    loaded.snapshot.tags.map((t) => [t.tag_id, t.tag_name, t.category_id]),
    [
      [tagId1, 'C++', catIdBackend],
      [tagId2, 'Drogon', catIdBackend],
    ]
  );

  await fs.rm(tmpDir, { recursive: true, force: true });
});
