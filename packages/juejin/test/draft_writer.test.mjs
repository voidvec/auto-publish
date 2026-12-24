import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  AuthError,
  EXIT_CODES,
  LEDGER_STATES,
  PolicyBlockedError,
  PublishLedger,
  RateLimitError,
  ReconcileRequiredError,
} from '@auto-publish/publisher-core';
import {
  JuejinDraftWriter,
  JuejinTransport,
  JUEJIN_DRAFT_CREATE_URL,
  JUEJIN_DRAFT_UPDATE_URL,
  JUEJIN_ARTICLE_PUBLISH_URL,
  parseJsonPreserveSnowflakeIds,
} from '../src/transport/index.mjs';
import { parseArgs } from '../src/cli/args.mjs';
import { runPublishPipeline } from '../src/cli/index.mjs';

function makeRawJsonResponse(rawBody, status = 200, headers = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: {
      get: (key) => headers[String(key).toLowerCase()] ?? headers[key] ?? null,
    },
    text: async () => rawBody,
    json: async () => JSON.parse(rawBody),
  };
}

const TEST_CREDS = { alias: 'test-acct', cookie: 'sessionid=super_secret_cookie_value_12345' };

test('draft writer：创建草稿与雪花 ID 字符串无精度丢失', async () => {
  const requests = [];
  const logs = [];
  const writer = new JuejinDraftWriter({
    creds: TEST_CREDS,
    logger: (line) => logs.push(line),
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      // Intentionally unquoted 19-digit snowflake ID (> Number.MAX_SAFE_INTEGER)
      return makeRawJsonResponse(
        '{"err_no":0,"err_msg":"success","data":{"id":7467857238494020123,"article_id":0}}'
      );
    },
  });

  const transport = new JuejinTransport({ dryRun: false, sleepFn: async () => {} });
  const res = await transport.createOrPublish({
    title: '测试草稿标题',
    content: '# Hello Juejin',
    briefContent: '摘要内容',
    categoryId: '6809637767543259144',
    tagIds: ['6809640398105870343', '6809640407484334093'],
    mode: 'draft',
    writer,
  });

  assert.equal(res.simulated, false);
  assert.equal(res.action, 'created_draft');
  assert.equal(res.draftId, '7467857238494020123');
  assert.equal(typeof res.draftId, 'string');
  assert.equal(requests.length, 1);
  assert.ok(requests[0].url.startsWith(JUEJIN_DRAFT_CREATE_URL));
  assert.equal(requests[0].init.method, 'POST');
  const sentBody = JSON.parse(requests[0].init.body);
  assert.equal(sentBody.category_id, '6809637767543259144');
  assert.deepEqual(sentBody.tag_ids, ['6809640398105870343', '6809640407484334093']);
  assert.equal(sentBody.edit_type, 10);
  assert.equal(sentBody.mark_content, '# Hello Juejin');
  assert.equal(sentBody.html_content, 'deprecated');
  // Logs must never leak raw cookie
  assert.equal(logs.some((l) => l.includes('super_secret_cookie_value_12345')), false);
});

test('draft writer：parseJsonPreserveSnowflakeIds 仅转换引号外长整数', () => {
  const parsed = parseJsonPreserveSnowflakeIds(
    '{"id":7467857238494020123,"count":42,"note":"num 12345678901234567890"}'
  );
  assert.equal(parsed.id, '7467857238494020123');
  assert.equal(parsed.count, 42);
  assert.equal(parsed.note, 'num 12345678901234567890');
});

test('draft writer：更新已有草稿走 article_draft/update 并携带 string id', async () => {
  const requests = [];
  const existingId = '7467857238494020456';
  const writer = new JuejinDraftWriter({
    creds: TEST_CREDS,
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return makeRawJsonResponse(`{"err_no":0,"err_msg":"success","data":{"id":"${existingId}"}}`);
    },
  });

  const transport = new JuejinTransport({ dryRun: false, sleepFn: async () => {} });
  const res = await transport.createOrPublish({
    title: '更新后标题',
    content: '# Updated',
    categoryId: '6809637767543259144',
    tagIds: ['6809640398105870343'],
    existingDraftId: existingId,
    mode: 'draft',
    writer,
  });

  assert.equal(res.action, 'updated_draft');
  assert.equal(res.draftId, existingId);
  assert.equal(requests.length, 1);
  assert.ok(requests[0].url.startsWith(JUEJIN_DRAFT_UPDATE_URL));
  const sentBody = JSON.parse(requests[0].init.body);
  assert.equal(sentBody.id, existingId);
});

test('draft writer：401 与未登录 err_no 立即熔断（Exit Code 2，不重试）', async () => {
  let calls401 = 0;
  const writer401 = new JuejinDraftWriter({
    creds: TEST_CREDS,
    fetchImpl: async () => {
      calls401 += 1;
      return makeRawJsonResponse('{"err_no":401,"err_msg":"unauthorized"}', 401);
    },
  });
  const transport = new JuejinTransport({ dryRun: false, maxRetries: 3, sleepFn: async () => {} });
  await assert.rejects(
    () => transport.createOrPublish({
      title: 't', content: 'c', categoryId: '1', tagIds: ['2'], mode: 'draft', writer: writer401,
    }),
    (err) => err instanceof AuthError && err.exitCode === EXIT_CODES.AUTH_FAILED
  );
  assert.equal(calls401, 1);

  let callsBiz = 0;
  const writerBiz = new JuejinDraftWriter({
    creds: TEST_CREDS,
    fetchImpl: async () => {
      callsBiz += 1;
      return makeRawJsonResponse('{"err_no":403,"err_msg":"用户未登录"}', 200);
    },
  });
  await assert.rejects(
    () => transport.createOrPublish({
      title: 't', content: 'c', categoryId: '1', tagIds: ['2'], mode: 'draft', writer: writerBiz,
    }),
    (err) => err instanceof AuthError && err.exitCode === EXIT_CODES.AUTH_FAILED
  );
  assert.equal(callsBiz, 1);
});

test('draft writer：429 遵守 Retry-After/AIMD 退避，重试耗尽抛 Exit Code 4', async () => {
  let attempt = 0;
  const sleeps = [];
  const writerRecover = new JuejinDraftWriter({
    creds: TEST_CREDS,
    fetchImpl: async () => {
      attempt += 1;
      if (attempt === 1) {
        return makeRawJsonResponse('', 429, { 'retry-after': '2' });
      }
      return makeRawJsonResponse('{"err_no":0,"data":{"id":"7467857238494020789"}}', 200);
    },
  });
  const transport = new JuejinTransport({
    dryRun: false,
    maxRetries: 2,
    rate: 2,
    burst: 2,
    sleepFn: async (ms) => { sleeps.push(ms); },
  });
  const res = await transport.createOrPublish({
    title: 't', content: 'c', categoryId: '1', tagIds: ['2'], mode: 'draft', writer: writerRecover,
  });
  assert.equal(res.draftId, '7467857238494020789');
  assert.equal(attempt, 2);
  assert.ok(sleeps.some((ms) => ms === 2000));

  let exhaustedCalls = 0;
  const writerExhausted = new JuejinDraftWriter({
    creds: TEST_CREDS,
    fetchImpl: async () => {
      exhaustedCalls += 1;
      return makeRawJsonResponse('', 429, { 'retry-after': '1' });
    },
  });
  const transportExhaust = new JuejinTransport({ dryRun: false, maxRetries: 2, sleepFn: async () => {} });
  await assert.rejects(
    () => transportExhaust.createOrPublish({
      title: 't', content: 'c', categoryId: '1', tagIds: ['2'], mode: 'draft', writer: writerExhausted,
    }),
    (err) => err instanceof RateLimitError && err.exitCode === EXIT_CODES.RATE_LIMITED
  );
  assert.equal(exhaustedCalls, 3);
});

test('draft writer：网络超时转 PENDING_RECONCILE（Exit Code 5，不盲目重发）', async () => {
  let calls = 0;
  const writer = new JuejinDraftWriter({
    creds: TEST_CREDS,
    timeoutMs: 30,
    fetchImpl: async (_url, init) => {
      calls += 1;
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    },
  });
  const transport = new JuejinTransport({ dryRun: false, maxRetries: 3, sleepFn: async () => {} });
  await assert.rejects(
    () => transport.createOrPublish({
      title: 't', content: 'c', categoryId: '1', tagIds: ['2'], mode: 'draft', writer,
    }),
    (err) => err instanceof ReconcileRequiredError && err.exitCode === EXIT_CODES.RECONCILE_REQUIRED
  );
  // Must NOT retry when remote outcome is unknown!
  assert.equal(calls, 1);
});

test('draft writer：未传 --confirm-publish 拒绝公开发布；显式确认后走 article/publish', async () => {
  const requests = [];
  const writer = new JuejinDraftWriter({
    creds: TEST_CREDS,
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      if (url.startsWith(JUEJIN_DRAFT_UPDATE_URL)) {
        return makeRawJsonResponse('{"err_no":0,"data":{"id":"7467857238494020111"}}');
      }
      if (url.startsWith(JUEJIN_ARTICLE_PUBLISH_URL)) {
        return makeRawJsonResponse('{"err_no":0,"data":{"article_id":7467857238494020222}}');
      }
      throw new Error(`Unexpected url: ${url}`);
    },
  });

  const transport = new JuejinTransport({ dryRun: false, sleepFn: async () => {} });
  await assert.rejects(
    () => transport.createOrPublish({
      title: 't', content: 'c', categoryId: '1', tagIds: ['2'],
      existingDraftId: '7467857238494020111', mode: 'publish', confirmPublish: false, writer,
    }),
    (err) => err instanceof PolicyBlockedError && err.exitCode === EXIT_CODES.POLICY_BLOCKED
  );
  assert.equal(requests.length, 0);

  await assert.rejects(
    () => writer.publishDraft({ draftId: '7467857238494020111', confirmPublish: false }),
    (err) => err instanceof PolicyBlockedError && err.exitCode === EXIT_CODES.POLICY_BLOCKED
  );

  const pubRes = await transport.createOrPublish({
    title: 't', content: 'c', categoryId: '1', tagIds: ['2'],
    existingDraftId: '7467857238494020111', mode: 'publish', confirmPublish: true, writer,
  });
  assert.equal(pubRes.action, 'published');
  assert.equal(pubRes.draftId, '7467857238494020111');
  assert.equal(pubRes.articleId, '7467857238494020222');
  assert.equal(requests.length, 2);
  assert.ok(requests[1].url.startsWith(JUEJIN_ARTICLE_PUBLISH_URL));
  assert.equal(JSON.parse(requests[1].init.body).draft_id, '7467857238494020111');
});

test('CLI：--writer 参数解析、超时写入账本 PENDING_RECONCILE 与拒绝无确认公开发布', async () => {
  const parsed = parseArgs(['--markdown', 'a.md', '--writer', 'live', '--no-dry-run']);
  assert.equal(parsed.writer, 'live');
  assert.equal(parsed.dryRun, false);

  const parsedEq = parseArgs(['--markdown', 'a.md', '--writer=mock']);
  assert.equal(parsedEq.writer, 'mock');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ap-cli-writer-'));
  const ledgerPath = path.join(tmpDir, 'ledger.json');
  const credDir = path.join(tmpDir, 'accounts');
  await fs.mkdir(credDir, { recursive: true });
  const credFile = path.join(credDir, 'default.json');
  await fs.writeFile(credFile, JSON.stringify({ cookie: 'sessionid=mock_cli_cookie_123' }), { mode: 0o600 });

  const baseConfig = {
    account: 'default',
    mode: 'draft',
    writer: 'live',
    dryRun: false,
    taxonomyPath: './packages/juejin/examples/juejin-taxonomy.sample.json',
    ledgerPath,
    credentialsDir: credDir,
    imageCachePath: path.join(tmpDir, 'img-cache.json'),
    rateLimit: { rate: 2, burst: 2 },
    policy: { maxTitleLength: 100, maxBriefLength: 100, maxBodyLength: 120_000, maxTagsCount: 3 },
  };

  // Refuse publish without --confirm-publish
  await assert.rejects(
    () => runPublishPipeline(
      { markdown: './packages/juejin/examples/sample-article.md', confirmPublish: false },
      { ...baseConfig, mode: 'publish' }
    ),
    (err) => err instanceof PolicyBlockedError && err.exitCode === EXIT_CODES.POLICY_BLOCKED
  );

  // Timeout on live write persists PENDING_RECONCILE in ledger
  await assert.rejects(
    () => runPublishPipeline(
      { markdown: './packages/juejin/examples/sample-article.md', confirmPublish: false },
      baseConfig,
      {
        timeoutMs: 25,
        sleepFn: async () => {},
        fetchImpl: async (url, init) => {
          if (String(url).includes('/user_api/v1/user/get')) {
            return makeRawJsonResponse('{"err_no":0,"data":{"user_name":"tester"}}', 200);
          }
          return new Promise((_resolve, reject) => {
            init.signal.addEventListener('abort', () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            });
          });
        },
      }
    ),
    (err) => err instanceof ReconcileRequiredError && err.exitCode === EXIT_CODES.RECONCILE_REQUIRED
  );

  const ledger = new PublishLedger(ledgerPath);
  const records = await ledger.list();
  assert.equal(records.length, 1);
  assert.equal(records[0].state, LEDGER_STATES.PENDING_RECONCILE);

  await fs.rm(tmpDir, { recursive: true, force: true });
});
