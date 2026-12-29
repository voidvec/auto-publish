import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { renderListingGuide } from '../packages/listing-kit/src/index.mjs';
import { CircuitBreaker } from '../packages/publisher-core/src/circuit-breaker.mjs';
import { writePublishReportAtomic } from '../packages/publisher-core/src/report-writer.mjs';

test('renderListingGuide works 100% offline with zero outbound fetch calls', () => {
  const originalFetch = globalThis.fetch;
  let outboundCalls = 0;
  globalThis.fetch = async () => { outboundCalls += 1; throw new Error('network blocked'); };
  try {
    const md = renderListingGuide({
      platform: 'mianbaoduo', delivery_mode: 'listing_kit_manual', channel_role: 'offline_zip_cashier',
      product_type: 'ebook', title: 'Sample Book', summary: 'Offline guide test',
      dashboard_url: 'https://example.com/dashboard', files: [{ path: 'dist/book.zip', size_bytes: 2048, under_10mb: true }]
    });
    assert.ok(md.includes('Sample Book'));
    assert.equal(outboundCalls, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test('renderListingGuide blocks traversal paths, x_twitter, creem/dodo manual_service, xiaobot cashier', () => {
  assert.throws(() => renderListingGuide({ platform: 'mianbaoduo', delivery_mode: 'listing_kit_manual', files: [{ path: '../secret', size_bytes: 1 }] }));
  assert.throws(() => renderListingGuide({ platform: 'x_twitter', delivery_mode: 'listing_kit_manual', files: [] }));
  assert.throws(() => renderListingGuide({ platform: 'creem', delivery_mode: 'api_draft', product_type: 'manual_service', files: [] }));
  assert.throws(() => renderListingGuide({ platform: 'dodo', delivery_mode: 'api_draft', product_type: 'manual_service', files: [] }));
  assert.throws(() => renderListingGuide({ platform: 'xiaobot', delivery_mode: 'listing_kit_manual', channel_role: 'offline_zip_cashier', files: [] }));
});

test('CircuitBreaker separates 401 auth expiration from 2x risk-control 24h circuit open', () => {
  const cb = new CircuitBreaker({ threshold: 2, cooldownMs: 86400000 });
  assert.equal(cb.recordResult({ status: 401 }, 1000).tripped, false);
  assert.equal(cb.recordResult({ status: 401 }, 2000).tripped, false);
  assert.equal(cb.isOpen(3000), false);
  assert.equal(cb.recordResult({ status: 403 }, 4000).tripped, false);
  assert.equal(cb.recordResult({ kind: 'captcha' }, 5000).tripped, true);
  assert.equal(cb.isOpen(6000), true);
  assert.equal(cb.recordResult({ kind: 'non_idempotent_timeout' }, 7000).action, 'PENDING_RECONCILE');
});

test('writePublishReportAtomic retries EPERM', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'presskit-pub-'));
  try {
    let n = 0;
    const out = writePublishReportAtomic(tmp, { schema_version: '1.0', producer: 'publish', artifacts: [] }, {
      renameFn: (a, b) => { n += 1; if (n < 2) { const e = new Error('busy'); e.code = 'EPERM'; throw e; } fs.renameSync(a, b); }
    });
    assert.equal(fs.existsSync(out), true);
    assert.equal(n, 2);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
