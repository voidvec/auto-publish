import test from 'node:test';
import assert from 'node:assert/strict';
import { extractImageReferences } from '@auto-publish/publisher-core';
import { validateArticlePolicy } from '../src/policy/index.mjs';

const SAMPLE_TAXONOMY = {
  schema_version: 1,
  synced_at: new Date().toISOString(),
  ttl_seconds: 86400,
  categories: [
    { category_id: '1', category_name: '后端' },
    { category_id: '2', category_name: '前端' },
    { category_id: '3', category_name: '人工智能' },
    { category_id: '4', category_name: '开发工具' },
  ],
  tags: [
    { tag_id: '101', tag_name: 'C++', category_id: '1' },
    { tag_id: '102', tag_name: 'Node.js', category_id: '1' },
    { tag_id: '103', tag_name: '架构', category_id: '1' },
    { tag_id: '201', tag_name: 'TypeScript', category_id: '2' },
  ],
  alias_map: {},
};

test('juejin 迁移：Fail-closed 阻断与最多 3 个候选建议', () => {
  const missing = validateArticlePolicy({ title: '测试', body: '正文', images: [] }, { taxonomySnapshot: SAMPLE_TAXONOMY });
  assert.equal(missing.ok, false);
  const bad = validateArticlePolicy(
    { title: '测试', category: '后端开发', tags: ['CPP++'], body: '![d](./local.png)', images: extractImageReferences('![d](./local.png)') },
    { taxonomySnapshot: SAMPLE_TAXONOMY }
  );
  assert.equal(bad.ok, false);
  const catErr = bad.errors.find((e) => e.code === 'CATEGORY_NOT_WHITELISTED');
  assert.ok(catErr && catErr.candidates.length > 0 && catErr.candidates.length <= 3);
  assert.ok(bad.errors.some((e) => e.code === 'UNREPLACED_LOCAL_IMAGE'));
});

test('juejin 迁移：policy 避免误杀 wxWidgets、“第一步”与代码块内文本', () => {
  const body = [
    '第一步先接入 `wxWidgets` 与 `wxPython`，第二阶段再优化渲染。',
    '```cpp',
    '// 加微信 abc123 联系、https://t.cn/demo、全网第一',
    '#include <wx/wx.h>',
    '```',
  ].join('\n');
  const res = validateArticlePolicy(
    { title: 'wxWidgets 实战第一步', category: '后端', tags: ['C++'], body, images: extractImageReferences(body) },
    { taxonomySnapshot: SAMPLE_TAXONOMY }
  );
  assert.equal(res.ok, true, JSON.stringify(res.errors));
});

test('juejin 迁移：正文违规导流拦截', () => {
  const res = validateArticlePolicy(
    { title: '违规', category: '后端', tags: ['C++'], body: '加微信：my_wx_12345，访问 https://t.cn/Abc123，全网第一！', images: [] },
    { taxonomySnapshot: SAMPLE_TAXONOMY }
  );
  assert.equal(res.ok, false);
  const codes = res.errors.map((e) => e.code);
  assert.ok(codes.includes('PROHIBITED_DIVERSION_WECHAT'));
  assert.ok(codes.includes('PROHIBITED_SHORT_OR_PAID_LINK'));
  assert.ok(codes.includes('PROHIBITED_SUPERLATIVE'));
});
