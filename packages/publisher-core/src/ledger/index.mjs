import { atomicWriteJson, expandHome, readJsonIfExists } from '../utils/fs.mjs';
import { PublishCoreError, EXIT_CODES } from '../utils/errors.mjs';

export const LEDGER_SCHEMA_VERSION = 1;
export const LEDGER_STATES = Object.freeze({
  DRAFT: 'DRAFT',
  PUBLISHED: 'PUBLISHED',
  PENDING_RECONCILE: 'PENDING_RECONCILE',
});

export function defaultLedgerPath(namespace = 'auto-publish') {
  return expandHome(`~/.${namespace}/ledger.json`);
}

function makeEmptyLedger() {
  return {
    schema_version: LEDGER_SCHEMA_VERSION,
    updated_at: new Date().toISOString(),
    records: {},
  };
}

/**
 * Platform-agnostic idempotent publication ledger with atomic writes and PENDING_RECONCILE unlock.
 */
export class PublishLedger {
  constructor(filePath = defaultLedgerPath()) {
    this.filePath = expandHome(filePath);
    this.data = makeEmptyLedger();
    this.loaded = false;
  }

  async load() {
    const existing = await readJsonIfExists(this.filePath);
    if (existing && typeof existing === 'object' && existing.records) {
      this.data = existing;
    } else {
      this.data = makeEmptyLedger();
    }
    this.loaded = true;
    return this.data;
  }

  async ensureLoaded() {
    if (!this.loaded) await this.load();
  }

  async save() {
    this.data.updated_at = new Date().toISOString();
    await atomicWriteJson(this.filePath, this.data);
  }

  async get(fingerprint) {
    await this.ensureLoaded();
    return this.data.records[fingerprint] || null;
  }

  async list() {
    await this.ensureLoaded();
    return Object.values(this.data.records);
  }

  async evaluate(fingerprint, options) {
    const record = await this.get(fingerprint);
    if (!record) return { action: 'create_draft', record: null };
    if (record.state === LEDGER_STATES.PENDING_RECONCILE) {
      return {
        action: 'blocked_reconcile',
        record,
        reason: '账本处于 PENDING_RECONCILE 状态，远端结果未知。请先执行 reconcile 人工核验解锁后再重试。',
      };
    }
    if (record.state === LEDGER_STATES.PUBLISHED && !options.force) {
      return {
        action: 'skip_published',
        record,
        reason: '文章指纹已标记为 PUBLISHED（未指定 --force），跳过重复发布。',
      };
    }
    if (record.state === LEDGER_STATES.DRAFT && record.draftId) {
      return {
        action: options.mode === 'publish' ? 'update_and_publish' : 'update_draft',
        record,
      };
    }
    return { action: 'create_draft', record };
  }

  async upsert(fingerprint, patch) {
    await this.ensureLoaded();
    const prev = this.data.records[fingerprint] || {
      fingerprint,
      created_at: new Date().toISOString(),
    };
    const next = {
      ...prev,
      ...patch,
      fingerprint,
      updated_at: new Date().toISOString(),
    };
    this.data.records[fingerprint] = next;
    await this.save();
    return next;
  }

  async reconcile(fingerprint, options) {
    await this.ensureLoaded();
    const record = this.data.records[fingerprint];
    if (!record) {
      throw new PublishCoreError(`账本中未找到指纹记录：${fingerprint}`, {
        code: 'LEDGER_NOT_FOUND',
        exitCode: EXIT_CODES.ERROR,
      });
    }
    if (record.state !== LEDGER_STATES.PENDING_RECONCILE) {
      throw new PublishCoreError(`记录当前状态为 ${record.state}，无需 reconcile 解锁`, {
        code: 'LEDGER_INVALID_STATE',
        exitCode: EXIT_CODES.ERROR,
      });
    }
    const now = new Date().toISOString();
    if (options.resolution === 'reset') {
      delete this.data.records[fingerprint];
      await this.save();
      return { fingerprint, state: 'RESET', reconciled_at: now };
    }
    if (options.resolution === 'draft') {
      return this.upsert(fingerprint, {
        state: LEDGER_STATES.DRAFT,
        draftId: options.remoteId || record.draftId || null,
        reconciled_at: now,
        reconcile_note: options.note || 'manual reconcile -> DRAFT',
      });
    }
    if (options.resolution === 'published') {
      return this.upsert(fingerprint, {
        state: LEDGER_STATES.PUBLISHED,
        articleId: options.remoteId || record.articleId || null,
        reconciled_at: now,
        reconcile_note: options.note || 'manual reconcile -> PUBLISHED',
      });
    }
    throw new PublishCoreError(`不支持的 reconcile 决议类型：${options.resolution}`, {
      code: 'INVALID_RESOLUTION',
      exitCode: EXIT_CODES.ERROR,
    });
  }
}
