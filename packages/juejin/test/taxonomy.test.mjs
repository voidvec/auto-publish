import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { syncTaxonomy, loadTaxonomy, getLastGoodPath, TaxonomyError } from '../src/taxonomy/index.mjs';

function makeMockFetch(categories, tagsByCat) {
  return async (url) => {
    const u = String(url);
    if (u.includes('query_category_briefs')) return { status: 200, json: async () => ({ err_no: 0, data: categories }) };
    if (u.includes('query_tag_list')) {
      const catId = new URL(u).searchParams.get('category_id');
      return { status: 200, json: async () => ({ err_no: 0, data: tagsByCat[catId] || [] }) };
    }
    return { status: 404, json: async () => ({ err_no: 1 }) };
  };
}

test('juejin 迁移：taxonomy 缩水 >30% Fail-closed 阻断与 last-good 快照回滚', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-tax-'));
  const taxPath = path.join(tmpDir, 'juejin-taxonomy.json');
  const cats10 = Array.from({ length: 10 }, (_, i) => ({ category_id: `cat-${i}`, category_name: `分类${i}`, category_url: `c${i}` }));
  const tags10 = Object.fromEntries(cats10.map((c) => [c.category_id, [{ tag_id: `tag-${c.category_id}`, tag_name: `标签-${c.category_id}` }]]));

  const res = await syncTaxonomy({ taxonomyPath: taxPath, fetchImpl: makeMockFetch(cats10, tags10), retryDelaysMs: [1, 1, 1] });
  assert.equal(res.categoriesCount, 10);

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
