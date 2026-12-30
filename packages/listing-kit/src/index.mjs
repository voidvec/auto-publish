import fs from 'node:fs';
import path from 'node:path';

export * from './official-adapters.mjs';

const DEFAULT_TEMPLATE = `# {{title}}

- Platform: {{platform}}
- Region: {{region}}
- Delivery Mode: {{delivery_mode}}
- Dashboard: {{dashboard_url}}
- Summary: {{summary}}
- Compliance Note: {{compliance_note}}

## Upload Checklist
{{checklist}}

## Files
{{files_list}}
`;

const PLATFORM_ID_RE = /^[a-z0-9_-]+$/;
const XHS_DIVERSION_RE = /https?:\/\/|微信号|V信|\bvx\b|私信领取|加V|公众号/i;

export const LISTING_KIT_PLATFORMS = Object.freeze({
  mianbaoduo: Object.freeze({
    id: 'mianbaoduo',
    label: '面包多',
    region: 'domestic',
    delivery_mode: 'listing_kit_manual',
    channel_role: 'offline_zip_cashier',
    dashboard_hint: '面包多创作者后台（商品管理 -> 新建/编辑作品）',
    compliance_note: '国内离线 ZIP/PDF 收银台，人工上传附件（预览 PDF 需 < 10 MB）。',
    checklist: [
      '登录面包多创作者后台并创建/编辑作品草稿',
      '粘贴标题、简介与商品详情文案',
      '上传封面图及离线压缩包/PDF 交付物并核对文件大小',
      '预览无误后人工点击发布',
    ],
  }),
  afdian: Object.freeze({
    id: 'afdian',
    label: '爱发电',
    region: 'domestic',
    delivery_mode: 'listing_kit_manual',
    channel_role: 'offline_zip_cashier',
    dashboard_hint: '爱发电创作者后台（商品/赞助方案管理）',
    compliance_note: '国内离线赞助/商品交付，人工上传并核验档位说明。',
    checklist: [
      '进入爱发电创作者后台选择商品或赞助方案',
      '粘贴简介与交付物说明',
      '配置离线下载包或交付说明（不含违规导流）',
      '保存草稿并人工核验后上架',
    ],
  }),
  xiaobot: Object.freeze({
    id: 'xiaobot',
    label: '小报童',
    region: 'domestic',
    delivery_mode: 'listing_kit_manual',
    channel_role: 'column_distribution_only',
    dashboard_hint: '小报童创作者后台（专栏 -> 新建文章）',
    compliance_note: '仅作专栏连载分发，不可充当离线 ZIP 收银台。',
    checklist: [
      '进入小报童专栏后台新建单篇更新',
      '粘贴专栏正文与目录摘要',
      '检查排版与代码块展示',
      '人工保存草稿或发布更新',
    ],
  }),
  bilibili: Object.freeze({
    id: 'bilibili',
    label: 'B站',
    region: 'domestic',
    delivery_mode: 'listing_kit_manual',
    channel_role: 'video_manual_listing',
    dashboard_hint: 'B 站创作中心（投稿 -> 视频投稿）',
    compliance_note: '人工在 B 站创作中心投稿，核对分区、标签与自制声明。',
    checklist: [
      '打开 B 站创作中心上传视频母带与 16:9 封面',
      '填入标题、简介、分区与标签',
      '核对原创自制声明与字幕文件',
      '人工保存草稿或定时投稿',
    ],
  }),
  douyin: Object.freeze({
    id: 'douyin',
    label: '抖音',
    region: 'domestic',
    delivery_mode: 'listing_kit_manual',
    channel_role: 'video_manual_listing',
    dashboard_hint: '抖音创作者服务平台（发布视频）',
    compliance_note: '人工在抖音创作者服务平台投稿，避免站外引流敏感词。',
    checklist: [
      '打开抖音创作者服务平台上传成片与封面',
      '填入短标题、话题标签与合集归属',
      '检查文案无站外导流敏感词',
      '人工存草稿或发布',
    ],
  }),
  wechat_channels: Object.freeze({
    id: 'wechat_channels',
    label: '视频号',
    region: 'domestic',
    delivery_mode: 'listing_kit_manual',
    channel_role: 'video_manual_listing',
    dashboard_hint: '微信视频号助手（动态管理 -> 发表视频）',
    compliance_note: '人工在微信视频号助手发表，核对短标题与话题标签。',
    checklist: [
      '打开视频号助手上传视频与封面图',
      '粘贴视频描述、短标题与话题',
      '按需关联原创声明与合集',
      '人工保存草稿或发表',
    ],
  }),
  xiaohongshu: Object.freeze({
    id: 'xiaohongshu',
    label: '小红书（仅人工）',
    region: 'domestic',
    delivery_mode: 'listing_kit_manual',
    channel_role: 'manual_social_listing',
    dashboard_hint: '小红书创作服务平台（仅限人工手动发布）',
    compliance_note: '合规红线：2026-03-10 官方封禁 AI 托管自动发文，仅允许人工 Listing Kit，严禁外链与私信/加V导流。',
    checklist: [
      '人工打开小红书创作服务平台（严禁任何自动发文脚本）',
      '上传图文/封面并粘贴已通过防导流校验的正文',
      '再次确认不含外部链接、微信号或私信引导词',
      '人工点击存草稿或发布',
    ],
  }),
  x_twitter: Object.freeze({
    id: 'x_twitter',
    label: 'X（仅人工）',
    region: 'overseas',
    delivery_mode: 'listing_kit_manual',
    channel_role: 'manual_social_listing',
    dashboard_hint: 'X Composer（仅限人工手动发布）',
    compliance_note: '合规红线：X 仅走人工 Listing Kit，禁止通过未授权自动化脚本或 API 自动发帖。',
    checklist: [
      '人工登录 X 并打开 Composer',
      '粘贴精简英文 Thread / 摘要与技术截图',
      '检查字数上限与主链接位置（建议放在回复楼层）',
      '人工确认后发布',
    ],
  }),
});

export function listListingKitPlatforms({ region = null } = {}) {
  const all = Object.values(LISTING_KIT_PLATFORMS);
  if (!region || region === 'all') return all;
  return all.filter((p) => p.region === region);
}

export function assertSafeRelPath(relPath) {
  const s = String(relPath ?? '');
  if (!s || s.includes('\\') || s.startsWith('/') || /^[a-zA-Z]:/.test(s) || s.split('/').includes('..')) {
    throw new Error(`Unsafe file path in listing.json: ${relPath}`);
  }
  return s;
}

export function renderListingGuide(
  listing,
  {
    templatesDir = process.env.PRESSKIT_SKILLS_DIR
      ? path.join(process.env.PRESSKIT_SKILLS_DIR, 'templates', 'listing-kit')
      : null,
  } = {}
) {
  const platform = String(listing.platform || '').trim().toLowerCase();
  if (!PLATFORM_ID_RE.test(platform)) throw new Error(`Invalid platform identifier: ${listing.platform}`);
  if (platform === 'zsxq' && listing.delivery_mode !== 'disabled') {
    throw new Error('zsxq must remain disabled');
  }
  if (platform === 'x_twitter' && listing.delivery_mode !== 'listing_kit_manual') {
    throw new Error('x_twitter only permits delivery_mode=listing_kit_manual');
  }
  if (platform === 'hackernews' && listing.delivery_mode === 'api_draft') {
    throw new Error('hackernews forbids api_draft');
  }
  if ((platform === 'creem' || platform === 'dodo') && listing.product_type === 'manual_service') {
    throw new Error(`${platform} forbids product_type=manual_service`);
  }
  if ((platform === 'xiaobot' || platform === 'zsxq') && listing.channel_role === 'offline_zip_cashier') {
    throw new Error(`${platform} cannot act as offline_zip_cashier`);
  }
  if (platform === 'xiaohongshu') {
    if (listing.delivery_mode !== 'listing_kit_manual') {
      throw new Error('xiaohongshu only permits delivery_mode=listing_kit_manual');
    }
    const checkBlob = [
      listing.title,
      listing.summary,
      listing.description_md,
      ...(listing.tags || []),
      JSON.stringify(listing.platform_overrides || {}),
    ]
      .filter(Boolean)
      .join('\n');
    if (XHS_DIVERSION_RE.test(checkBlob)) {
      throw new Error('xiaohongshu forbids external redirect / diversion CTA');
    }
  }
  for (const f of listing.files || []) assertSafeRelPath(f.path);

  const meta = LISTING_KIT_PLATFORMS[platform] || null;
  let template = DEFAULT_TEMPLATE;
  if (templatesDir && fs.existsSync(templatesDir)) {
    const realRoot = fs.realpathSync.native(templatesDir);
    const candidate = path.resolve(realRoot, `${platform}.md`);
    if (fs.existsSync(candidate)) {
      const realCandidate = fs.realpathSync.native(candidate);
      const rel = path.relative(realRoot, realCandidate);
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new Error(`Template path escapes templatesDir: ${platform}`);
      }
      template = fs.readFileSync(realCandidate, 'utf8').replace(/^\uFEFF/, '');
    }
  }

  const filesList =
    (listing.files || [])
      .map((f) => `- \`${f.path}\` (${f.size_bytes ?? 0} bytes, under_10mb=${Boolean(f.under_10mb)})`)
      .join('\n') || '- (none)';
  const checklistItems = Array.isArray(listing.checklist)
    ? listing.checklist
    : meta?.checklist || ['Review title, summary, and attachments manually before publishing'];
  const checklist = checklistItems.map((item, idx) => `${idx + 1}. [ ] ${item}`).join('\n');

  const values = {
    title: String(listing.title || ''),
    platform: String(listing.platform || ''),
    region: String(listing.region || meta?.region || 'unknown'),
    delivery_mode: String(listing.delivery_mode || meta?.delivery_mode || 'listing_kit_manual'),
    dashboard_url: String(listing.dashboard_url || meta?.dashboard_hint || ''),
    summary: String(listing.summary || ''),
    compliance_note: String(listing.compliance_note || meta?.compliance_note || ''),
    checklist,
    files_list: filesList,
  };
  return template.replace(/\{\{(\w+)\}\}/g, (match, key) =>
    Object.prototype.hasOwnProperty.call(values, key) ? values[key] : match
  );
}

export function resolveListingKitTargets(platformArg, fallbackPlatform = null) {
  const rawList = [];
  if (Array.isArray(platformArg)) {
    rawList.push(...platformArg);
  } else if (typeof platformArg === 'string' && platformArg.trim()) {
    rawList.push(...platformArg.split(/[,，\s]+/));
  } else if (fallbackPlatform) {
    if (Array.isArray(fallbackPlatform)) rawList.push(...fallbackPlatform);
    else rawList.push(String(fallbackPlatform));
  } else {
    rawList.push('all');
  }

  const out = [];
  const seen = new Set();
  for (const item of rawList) {
    const token = String(item || '').trim().toLowerCase();
    if (!token) continue;
    if (token === 'all') {
      for (const p of Object.keys(LISTING_KIT_PLATFORMS)) {
        if (!seen.has(p)) {
          seen.add(p);
          out.push(p);
        }
      }
      continue;
    }
    if (token === 'domestic' || token === 'overseas') {
      for (const p of listListingKitPlatforms({ region: token })) {
        if (!seen.has(p.id)) {
          seen.add(p.id);
          out.push(p.id);
        }
      }
      continue;
    }
    if (!seen.has(token)) {
      seen.add(token);
      out.push(token);
    }
  }
  return out;
}

export function buildListingKitBundle(
  baseInput = {},
  { platform = null, platforms = null, templatesDir = undefined, outDir = null, dryRun = true } = {}
) {
  const targetPlatforms = resolveListingKitTargets(platforms ?? platform, baseInput.platforms ?? baseInput.platform);
  if (targetPlatforms.length === 0) {
    throw new Error('No target platforms resolved for listing-kit');
  }

  const kits = [];
  for (const plat of targetPlatforms) {
    const meta = LISTING_KIT_PLATFORMS[plat] || null;
    const merged = {
      ...baseInput,
      platform: plat,
      region: baseInput.region || meta?.region || 'unknown',
      delivery_mode: baseInput.delivery_mode || meta?.delivery_mode || 'listing_kit_manual',
      channel_role: baseInput.channel_role || meta?.channel_role || undefined,
      dashboard_url: baseInput.dashboard_url || meta?.dashboard_hint || '',
      compliance_note: baseInput.compliance_note || meta?.compliance_note || '',
      checklist: baseInput.checklist || meta?.checklist || undefined,
      files: Array.isArray(baseInput.files) ? baseInput.files : [],
    };
    const guideMd = renderListingGuide(merged, templatesDir === undefined ? {} : { templatesDir });
    const guidePath = outDir ? path.resolve(outDir, plat, 'listing-guide.md') : null;
    const manifestPath = outDir ? path.resolve(outDir, plat, 'listing-manifest.json') : null;

    if (!dryRun && outDir) {
      const rootAbs = path.resolve(outDir);
      const platDir = path.resolve(rootAbs, plat);
      const rel = path.relative(rootAbs, platDir);
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new Error(`Output directory escapes outDir for platform: ${plat}`);
      }
      fs.mkdirSync(platDir, { recursive: true });
      fs.writeFileSync(guidePath, guideMd, 'utf8');
      fs.writeFileSync(
        manifestPath,
        `${JSON.stringify(
          {
            schema_version: '1.0',
            platform: plat,
            label: meta?.label || plat,
            region: merged.region,
            delivery_mode: merged.delivery_mode,
            dashboard_url: merged.dashboard_url,
            compliance_note: merged.compliance_note,
            title: String(merged.title || ''),
            summary: String(merged.summary || ''),
            tags: Array.isArray(merged.tags) ? merged.tags : [],
            files: merged.files,
          },
          null,
          2
        )}\n`,
        'utf8'
      );
    }

    kits.push({
      platform: plat,
      label: meta?.label || plat,
      region: merged.region,
      delivery_mode: merged.delivery_mode,
      dashboard_url: merged.dashboard_url,
      compliance_note: merged.compliance_note,
      checklist: merged.checklist || [],
      files: merged.files,
      guide_md: guideMd,
      dry_run: Boolean(dryRun),
      written: Boolean(!dryRun && outDir),
      output_guide_path: guidePath,
      output_manifest_path: manifestPath,
    });
  }

  return {
    ok: true,
    dry_run: Boolean(dryRun),
    count: kits.length,
    out_dir: outDir ? path.resolve(outDir) : null,
    kits,
  };
}
