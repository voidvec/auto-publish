import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_TEMPLATE = `# {{title}}\n\n- Platform: {{platform}}\n- Dashboard: {{dashboard_url}}\n- Summary: {{summary}}\n- Files:\n{{files_list}}\n`;

export function assertSafeRelPath(relPath) {
  const s = String(relPath ?? '');
  if (!s || s.includes('\\') || s.startsWith('/') || /^[a-zA-Z]:/.test(s) || s.split('/').includes('..')) {
    throw new Error(`Unsafe file path in listing.json: ${relPath}`);
  }
  return s;
}

export function renderListingGuide(listing, { templatesDir = process.env.PRESSKIT_SKILLS_DIR ? path.join(process.env.PRESSKIT_SKILLS_DIR, 'templates', 'listing-kit') : null } = {}) {
  const platform = String(listing.platform || '').toLowerCase();
  if (platform === 'x_twitter' && listing.delivery_mode !== 'disabled') throw new Error('x_twitter must remain disabled');
  if ((platform === 'creem' || platform === 'dodo') && listing.product_type === 'manual_service') throw new Error(`${platform} forbids product_type=manual_service`);
  if ((platform === 'xiaobot' || platform === 'zsxq') && listing.channel_role === 'offline_zip_cashier') throw new Error(`${platform} cannot act as offline_zip_cashier`);
  for (const f of listing.files || []) assertSafeRelPath(f.path);

  let template = DEFAULT_TEMPLATE;
  if (templatesDir) {
    const candidate = path.join(templatesDir, `${platform}.md`);
    if (fs.existsSync(candidate)) template = fs.readFileSync(candidate, 'utf8').replace(/^\uFEFF/, '');
  }
  const filesList = (listing.files || []).map((f) => `- \`${f.path}\` (${f.size_bytes} bytes, under_10mb=${Boolean(f.under_10mb)})`).join('\n') || '- (none)';
  return template
    .replaceAll('{{title}}', String(listing.title || ''))
    .replaceAll('{{platform}}', String(listing.platform || ''))
    .replaceAll('{{dashboard_url}}', String(listing.dashboard_url || ''))
    .replaceAll('{{summary}}', String(listing.summary || ''))
    .replaceAll('{{files_list}}', filesList);
}
