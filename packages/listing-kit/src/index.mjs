import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_TEMPLATE = `# {{title}}\n\n- Platform: {{platform}}\n- Dashboard: {{dashboard_url}}\n- Summary: {{summary}}\n- Files:\n{{files_list}}\n`;
const PLATFORM_ID_RE = /^[a-z0-9_-]+$/;
const XHS_DIVERSION_RE = /https?:\/\/|微信号|V信|\bvx\b|私信领取|加V|公众号/i;

export function assertSafeRelPath(relPath) {
  const s = String(relPath ?? '');
  if (!s || s.includes('\\') || s.startsWith('/') || /^[a-zA-Z]:/.test(s) || s.split('/').includes('..')) throw new Error(`Unsafe file path in listing.json: ${relPath}`);
  return s;
}

export function renderListingGuide(listing, { templatesDir = process.env.PRESSKIT_SKILLS_DIR ? path.join(process.env.PRESSKIT_SKILLS_DIR, 'templates', 'listing-kit') : null } = {}) {
  const platform = String(listing.platform || '').trim().toLowerCase();
  if (!PLATFORM_ID_RE.test(platform)) throw new Error(`Invalid platform identifier: ${listing.platform}`);
  if ((platform === 'x_twitter' || platform === 'zsxq') && listing.delivery_mode !== 'disabled') throw new Error(`${platform} must remain disabled`);
  if (platform === 'hackernews' && listing.delivery_mode === 'api_draft') throw new Error('hackernews forbids api_draft');
  if ((platform === 'creem' || platform === 'dodo') && listing.product_type === 'manual_service') throw new Error(`${platform} forbids product_type=manual_service`);
  if ((platform === 'xiaobot' || platform === 'zsxq') && listing.channel_role === 'offline_zip_cashier') throw new Error(`${platform} cannot act as offline_zip_cashier`);
  if (platform === 'xiaohongshu') {
    if (listing.delivery_mode !== 'listing_kit_manual') throw new Error('xiaohongshu only permits delivery_mode=listing_kit_manual');
    const checkBlob = [listing.title, listing.summary, listing.description_md, ...(listing.tags || []), JSON.stringify(listing.platform_overrides || {})].filter(Boolean).join('\n');
    if (XHS_DIVERSION_RE.test(checkBlob)) throw new Error('xiaohongshu forbids external redirect / diversion CTA');
  }
  for (const f of listing.files || []) assertSafeRelPath(f.path);

  let template = DEFAULT_TEMPLATE;
  if (templatesDir && fs.existsSync(templatesDir)) {
    const realRoot = fs.realpathSync.native(templatesDir);
    const candidate = path.resolve(realRoot, `${platform}.md`);
    if (fs.existsSync(candidate)) {
      const realCandidate = fs.realpathSync.native(candidate);
      const rel = path.relative(realRoot, realCandidate);
      if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`Template path escapes templatesDir: ${platform}`);
      template = fs.readFileSync(realCandidate, 'utf8').replace(/^\uFEFF/, '');
    }
  }
  const filesList = (listing.files || []).map((f) => `- \`${f.path}\` (${f.size_bytes} bytes, under_10mb=${Boolean(f.under_10mb)})`).join('\n') || '- (none)';
  const values = { title: String(listing.title || ''), platform: String(listing.platform || ''), dashboard_url: String(listing.dashboard_url || ''), summary: String(listing.summary || ''), files_list: filesList };
  return template.replace(/\{\{(\w+)\}\}/g, (match, key) => (Object.prototype.hasOwnProperty.call(values, key) ? values[key] : match));
}
