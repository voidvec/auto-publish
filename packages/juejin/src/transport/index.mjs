import {
  RateLimitedTransport,
  TransportError,
} from '@auto-publish/publisher-core';

export class JuejinTransport extends RateLimitedTransport {
  async createOrPublish(payload) {
    if (this.dryRun) {
      return {
        simulated: true,
        action: payload.mode === 'publish' ? 'dry_run_publish' : 'dry_run_draft',
        draftId: payload.existingDraftId || 'dry-run-draft-id',
        articleId: payload.mode === 'publish' ? 'dry-run-article-id' : null,
      };
    }
    if (payload.mode === 'publish' && !payload.confirmPublish) {
      throw new TransportError('公开发布必须经过双重确认（缺少 confirmPublish=true）');
    }
    if (!payload.writer) {
      throw new TransportError('未注入实盘写接口适配器，禁止直接向 api.juejin.cn 发送写请求。');
    }
    const draftRes = await this.execute(
      () => payload.writer.upsertDraft(payload),
      { isWrite: true, signal: payload.signal }
    );
    const draftId = draftRes?.draftId;
    if (!draftId) throw new TransportError('草稿创建/更新未返回有效 draftId');
    if (payload.mode === 'draft') {
      return {
        simulated: false,
        action: payload.existingDraftId ? 'updated_draft' : 'created_draft',
        draftId,
        articleId: null,
      };
    }
    const pubRes = await this.execute(
      () => payload.writer.publishDraft({ ...payload, draftId }),
      { isWrite: true, signal: payload.signal }
    );
    return {
      simulated: false,
      action: 'published',
      draftId,
      articleId: pubRes?.articleId || null,
    };
  }
}
