import {
  PolicyBlockedError,
  RateLimitedTransport,
  TransportError,
} from '@auto-publish/publisher-core';
import {
  JuejinDraftWriter,
  MockJuejinDraftWriter,
  JUEJIN_DRAFT_CREATE_URL,
  JUEJIN_DRAFT_UPDATE_URL,
  JUEJIN_ARTICLE_PUBLISH_URL,
  JUEJIN_API_NOTICE,
  DEFAULT_JUEJIN_WRITE_TIMEOUT_MS,
  parseJsonPreserveSnowflakeIds,
  normalizeSnowflakeId,
} from '../adapter/juejin-draft-writer.mjs';

export {
  JuejinDraftWriter,
  MockJuejinDraftWriter,
  JUEJIN_DRAFT_CREATE_URL,
  JUEJIN_DRAFT_UPDATE_URL,
  JUEJIN_ARTICLE_PUBLISH_URL,
  JUEJIN_API_NOTICE,
  DEFAULT_JUEJIN_WRITE_TIMEOUT_MS,
  parseJsonPreserveSnowflakeIds,
  normalizeSnowflakeId,
};

export class JuejinTransport extends RateLimitedTransport {
  async createOrPublish(payload) {
    if (payload.mode === 'publish' && payload.confirmPublish !== true) {
      throw new PolicyBlockedError('公开发布必须经过双重确认（缺少 --confirm-publish）', [
        { level: 'ERROR', code: 'CONFIRM_PUBLISH_REQUIRED', field: 'confirmPublish', message: '未传 --confirm-publish，拒绝公开发布' },
      ]);
    }
    if (this.dryRun) {
      return {
        simulated: true,
        action: payload.mode === 'publish' ? 'dry_run_publish' : 'dry_run_draft',
        draftId: payload.existingDraftId ? String(payload.existingDraftId) : 'dry-run-draft-id',
        articleId: payload.mode === 'publish' ? 'dry-run-article-id' : null,
      };
    }
    if (!payload.writer) {
      throw new TransportError('未注入实盘写接口适配器，禁止直接向 api.juejin.cn 发送写请求。', { noRetry: true });
    }
    const draftRes = await this.execute(
      () => payload.writer.upsertDraft(payload),
      { isWrite: true, signal: payload.signal }
    );
    const draftId = draftRes?.draftId ? String(draftRes.draftId) : '';
    if (!draftId) throw new TransportError('草稿创建/更新未返回有效 draftId', { noRetry: true });
    if (payload.mode === 'draft') {
      return {
        simulated: false,
        action: payload.existingDraftId ? 'updated_draft' : 'created_draft',
        draftId,
        articleId: null,
        apiNotice: draftRes.apiNotice || JUEJIN_API_NOTICE,
      };
    }
    const pubRes = await this.execute(
      () => payload.writer.publishDraft({ ...payload, draftId, confirmPublish: true }),
      { isWrite: true, signal: payload.signal }
    );
    return {
      simulated: false,
      action: 'published',
      draftId,
      articleId: pubRes?.articleId ? String(pubRes.articleId) : null,
      apiNotice: pubRes?.apiNotice || JUEJIN_API_NOTICE,
    };
  }
}
