export const WECHAT_DEFAULT_MODE = 'inline_html_paste';

export function resolveWechatDeliveryMode({ advancedOptionalApi = false } = {}) {
  return advancedOptionalApi === true ? 'api_draft' : WECHAT_DEFAULT_MODE;
}
