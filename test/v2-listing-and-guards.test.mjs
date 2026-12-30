import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderListingGuide } from '../packages/listing-kit/src/index.mjs';
import { CircuitBreaker } from '../packages/publisher-core/src/circuit-breaker.mjs';
import { writePublishReportAtomic } from '../packages/publisher-core/src/report-writer.mjs';
import { applyRequiredSqlitePragmas, REQUIRED_SQLITE_PRAGMAS } from '../packages/publisher-core/src/sqlite-pragmas.mjs';
import { resolveWechatDeliveryMode, WECHAT_DEFAULT_MODE } from '../packages/wechat-adapter/src/default-mode.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('renderListingGuide works 100% offline with zero outbound fetch calls and no secondary template expansion', () => {
  const originalFetch = globalThis.fetch;
  let outboundCalls = 0;
  globalThis.fetch = async () => { outboundCalls += 1; throw new Error('network blocked'); };
  try {
    const md = renderListingGuide({
      platform: 'mianbaoduo', delivery_mode: 'listing_kit_manual', channel_role: 'offline_zip_cashier',
      product_type: 'ebook', title: 'Literal {{summary}} Title', summary: 'Offline guide test',
      dashboard_url: 'https://example.com/dashboard', files: [{ path: 'dist/book.zip', size_bytes: 2048, under_10mb: true }]
    });
    assert.ok(md.includes('Literal {{summary}} Title'));
    assert.equal(outboundCalls, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test('renderListingGuide blocks platform traversal, xiaohongshu diversion/api, HN api, zsxq enabled, x_twitter api_draft, creem/dodo manual_service', () => {
  assert.throws(() => renderListingGuide({ platform: '../../secret', delivery_mode: 'listing_kit_manual', files: [] }));
  assert.throws(() => renderListingGuide({ platform: 'mianbaoduo', delivery_mode: 'listing_kit_manual', files: [{ path: '../secret', size_bytes: 1 }] }));
  assert.throws(() => renderListingGuide({ platform: 'x_twitter', delivery_mode: 'api_draft', files: [] }));
  assert.ok(renderListingGuide({ platform: 'x_twitter', delivery_mode: 'listing_kit_manual', title: 'Manual X Post', files: [] }).includes('Manual X Post'));
  assert.throws(() => renderListingGuide({ platform: 'zsxq', delivery_mode: 'listing_kit_manual', channel_role: 'column_distribution_only', files: [] }));
  assert.throws(() => renderListingGuide({ platform: 'hackernews', delivery_mode: 'api_draft', files: [] }));
  assert.throws(() => renderListingGuide({ platform: 'xiaohongshu', delivery_mode: 'api_draft', files: [] }));
  assert.throws(() => renderListingGuide({ platform: 'xiaohongshu', delivery_mode: 'listing_kit_manual', summary: '私信领取 https://example.com', files: [] }));
  assert.throws(() => renderListingGuide({ platform: 'creem', delivery_mode: 'api_draft', product_type: 'manual_service', files: [] }));
  assert.throws(() => renderListingGuide({ platform: 'dodo', delivery_mode: 'api_draft', product_type: 'manual_service', files: [] }));
  assert.throws(() => renderListingGuide({ platform: 'xiaobot', delivery_mode: 'listing_kit_manual', channel_role: 'offline_zip_cashier', files: [] }));
});

test('CircuitBreaker separates 401 from 2x risk open and resets riskFailures after cooldown expires', () => {
  const cb = new CircuitBreaker({ threshold: 2, cooldownMs: 10_000 });
  assert.equal(cb.recordResult({ status: 401 }, 1000).tripped, false);
  assert.equal(cb.recordResult({ status: 401 }, 2000).tripped, false);
  assert.equal(cb.isOpen(3000), false);
  assert.equal(cb.recordResult({ status: 403 }, 4000).tripped, false);
  assert.equal(cb.recordResult({ kind: 'captcha' }, 5000).tripped, true);
  assert.equal(cb.isOpen(6000), true);
  assert.equal(cb.recordResult({ status: 403 }, 16000).action, 'risk_warn');
  assert.equal(cb.recordResult({ status: 403 }, 17000).tripped, true);
  assert.equal(cb.recordResult({ kind: 'non_idempotent_timeout' }, 18000).action, 'PENDING_RECONCILE');
});

test('writePublishReportAtomic retries EPERM and cleans .tmp on exhausted retries', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'presskit-pub-'));
  try {
    let n = 0;
    const out = writePublishReportAtomic(tmp, { schema_version: '1.0', producer: 'publish', artifacts: [] }, {
      baseDelayMs: 5,
      renameFn: (a, b) => { n += 1; if (n < 2) { const e = new Error('busy'); e.code = 'EPERM'; throw e; } fs.renameSync(a, b); }
    });
    assert.equal(fs.existsSync(out), true);
    assert.equal(n, 2);
    assert.throws(() => writePublishReportAtomic(tmp, { schema_version: '1.0', producer: 'publish', artifacts: [] }, {
      maxRetries: 2, baseDelayMs: 2, renameFn: () => { const e = new Error('locked'); e.code = 'EPERM'; throw e; }
    }));
    assert.deepEqual(fs.readdirSync(path.join(tmp, 'dist', 'reports')).filter((f) => f.endsWith('.tmp')), []);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('WeChat default mode is inline_html_paste and SQLite pragmas enforce WAL + busy_timeout=5000', () => {
  assert.equal(WECHAT_DEFAULT_MODE, 'inline_html_paste');
  assert.equal(resolveWechatDeliveryMode(), 'inline_html_paste');
  assert.equal(resolveWechatDeliveryMode({ advancedOptionalApi: true }), 'api_draft');
  const executed = [];
  applyRequiredSqlitePragmas({ exec: (s) => executed.push(s) });
  assert.deepEqual(executed, REQUIRED_SQLITE_PRAGMAS);
});

test('Public repo hygiene scan: zero GPL-3.0 bundle refs, secrets, or private pricing/paths in V2 files', () => {
  const v2Files = [
    'packages/listing-kit/src/index.mjs', 'packages/listing-kit/src/official-adapters.mjs',
    'packages/publisher-core/src/circuit-breaker.mjs',
    'packages/publisher-core/src/report-writer.mjs', 'packages/publisher-core/src/sqlite-pragmas.mjs',
    'packages/wechat-adapter/src/default-mode.mjs', 'policies/channels.json', 'docs/ARCHITECTURE_PUBLIC.md'
  ];
  for (const rel of v2Files) {
    const content = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    assert.equal(/wechatsync|¥499|D:\\GoogleDrive|D:\\work\\|ROADMAP_V2_2|AIza[0-9A-Za-z_-]{30,}|ghp_[a-zA-Z0-9]{30,}|sk-(?:proj-)?[a-zA-Z0-9_-]{20,}/i.test(content), false, `Leak detected in ${rel}`);
  }
});
