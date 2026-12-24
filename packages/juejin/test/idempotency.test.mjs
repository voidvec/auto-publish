import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  computeArticleFingerprint,
  computeImageFingerprint,
  parseFrontmatter,
  PublishLedger,
  LEDGER_STATES,
} from '@auto-publish/publisher-core';

test('juejin 迁移：Frontmatter 解析与双层 SHA-256 幂等指纹稳定性', () => {
  const md1 = `---\ntitle: Hello\ncategory: 后端\ntags:\n  - C++\n  - 架构\n---\n\n正文行1  \r\n正文行2\r\n`;
  const md2 = `---\ntitle: Hello\ncategory: 后端\ntags: [架构, C++]\n---\n\n正文行1\n正文行2`;
  const p1 = parseFrontmatter(md1);
  const p2 = parseFrontmatter(md2);
  const fp1 = computeArticleFingerprint({ title: p1.frontmatter.title, category: p1.frontmatter.category, tags: p1.frontmatter.tags, body: p1.body });
  const fp2 = computeArticleFingerprint({ title: p2.frontmatter.title, category: p2.frontmatter.category, tags: p2.frontmatter.tags, body: p2.body });
  assert.equal(fp1, fp2);
  assert.equal(fp1.length, 64);
  assert.equal(computeImageFingerprint(Buffer.from('a')), computeImageFingerprint(Buffer.from('a')));
});

test('juejin 迁移：账本状态机与 PENDING_RECONCILE 人工解锁', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-ledger-'));
  const ledger = new PublishLedger(path.join(tmpDir, 'ledger.json'));
  const fp = 'a'.repeat(64);
  assert.equal((await ledger.evaluate(fp, { mode: 'draft' })).action, 'create_draft');
  await ledger.upsert(fp, { state: LEDGER_STATES.DRAFT, draftId: 'draft-101' });
  assert.equal((await ledger.evaluate(fp, { mode: 'draft' })).action, 'update_draft');
  await ledger.upsert(fp, { state: LEDGER_STATES.PUBLISHED, articleId: 'art-202' });
  assert.equal((await ledger.evaluate(fp, { mode: 'publish', force: false })).action, 'skip_published');
  await ledger.upsert(fp, { state: LEDGER_STATES.PENDING_RECONCILE });
  assert.equal((await ledger.evaluate(fp, { mode: 'publish', force: true })).action, 'blocked_reconcile');
  const unlocked = await ledger.reconcile(fp, { resolution: 'draft', remoteId: 'draft-999' });
  assert.equal(unlocked.state, LEDGER_STATES.DRAFT);
  await fs.rm(tmpDir, { recursive: true, force: true });
});
