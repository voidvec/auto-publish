import test from 'node:test';
import assert from 'node:assert/strict';
import { renderListingGuide, ADAPTER_EXIT_CODES } from '@presskit/listing-kit';

test('hackernews strictly requires explicit delivery_mode=manual_only (rejects omitted or non-manual modes)', () => {
  assert.throws(
    () => renderListingGuide({ platform: 'hackernews', title: 'Show HN: Demo', files: [] }),
    (err) => err.code === 'LISTING_KIT_HN_MANUAL_ONLY' && err.exitCode === ADAPTER_EXIT_CODES.POLICY_BLOCKED
  );
  assert.throws(
    () => renderListingGuide({ platform: 'hackernews', delivery_mode: 'api_draft', title: 'Show HN: Demo', files: [] }),
    (err) => err.code === 'LISTING_KIT_HN_MANUAL_ONLY' && err.exitCode === ADAPTER_EXIT_CODES.POLICY_BLOCKED
  );
  const okMd = renderListingGuide({
    platform: 'hackernews',
    delivery_mode: 'manual_only',
    title: 'Show HN: Demo',
    files: [],
  });
  assert.ok(okMd.includes('Show HN: Demo'));
});
