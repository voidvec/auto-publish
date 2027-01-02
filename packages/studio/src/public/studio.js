const PLATFORM_LABELS = {
  juejin: '稀土掘金',
  zhihu: '知乎',
  csdn: 'CSDN',
  wechat: '微信公众号',
  hexo: 'Hexo 源站',
  devto: 'Dev.to',
  medium: 'Medium',
  reddit: 'Reddit',
  hn: 'Hacker News',
  youtube: 'YouTube',
  bilibili: 'B站 (Bilibili)',
  douyin: '抖音 (Douyin)',
  wechat_channels: '微信视频号',
  xiaohongshu: '小红书',
  x_twitter: 'X / Twitter',
  creem: 'Creem',
  gumroad: 'Gumroad',
  leanpub: 'Leanpub',
  mianbaoduo: '面包多',
  afdian: '爱发电',
  xiaobot: '小报童',
};
const PLATFORM_SHORT = {
  juejin: '掘', zhihu: '知', csdn: 'C', wechat: '微',
  hexo: 'Hexo', devto: 'Dev', medium: 'Med', reddit: 'Red', hn: 'HN',
  youtube: 'YT', bilibili: 'B站', douyin: '抖', wechat_channels: '视', xiaohongshu: '红', x_twitter: 'X',
  creem: 'Creem', gumroad: 'Gum', leanpub: 'Lean', mianbaoduo: '面', afdian: '爱', xiaobot: '报',
};
const DOMESTIC_PLATFORMS = ['juejin', 'zhihu', 'csdn', 'wechat'];
const OVERSEAS_PLATFORMS = ['hexo', 'devto', 'medium', 'reddit', 'hn'];
const VIDEO_SOCIAL_KIT_IDS = ['bilibili', 'douyin', 'wechat_channels', 'xiaohongshu', 'x_twitter'];
const PRODUCT_KIT_IDS = ['mianbaoduo', 'afdian', 'xiaobot'];
const STATE_LABELS = {
  DRAFT: { text: '已存草稿', cls: 'ok' },
  PUBLISHED: { text: '已发布', cls: 'ok' },
  DONE: { text: '已完成', cls: 'ok' },
  PENDING_RECONCILE: { text: '待人工核验', cls: 'warn' },
  PUSHING: { text: '推送中', cls: 'info' },
  FAILED: { text: '失败', cls: 'err' },
};

const CHANNEL_CATALOG = [
  { id: 'juejin', group: 'article', region: '国内', mode: '官方 API', credKey: 'juejin', envKey: 'JUEJIN_COOKIE', editable: true },
  { id: 'wechat', group: 'article', region: '国内', mode: '本地脚本 / API', credKey: 'wechat', envKey: '', editable: true },
  { id: 'zhihu', group: 'article', region: '国内', mode: 'Wechatsync 桥接', credKey: 'wechatsync', envKey: 'WECHATSYNC_TOKEN', editable: true },
  { id: 'csdn', group: 'article', region: '国内', mode: 'Wechatsync 桥接', credKey: 'wechatsync', envKey: 'WECHATSYNC_TOKEN', editable: true },
  { id: 'hexo', group: 'article', region: '海外', mode: '本地导出', credKey: null, envKey: '', editable: true },
  { id: 'devto', group: 'article', region: '海外', mode: '官方 API', credKey: 'devto', envKey: 'DEVTO_API_KEY', editable: true },
  { id: 'medium', group: 'article', region: '海外', mode: '半自动发布包', credKey: null, envKey: '', editable: false },
  { id: 'reddit', group: 'article', region: '海外', mode: '半自动发布包', credKey: null, envKey: '', editable: false },
  { id: 'hn', group: 'article', region: '海外', mode: '半自动发布包', credKey: null, envKey: '', editable: false },
  { id: 'youtube', group: 'video', region: '海外', mode: '官方 API 骨架', credKey: 'youtube', envKey: 'YOUTUBE_ACCESS_TOKEN', editable: false },
  { id: 'bilibili', group: 'video', region: '国内', mode: '人工上架包', credKey: null, envKey: '', editable: false },
  { id: 'douyin', group: 'video', region: '国内', mode: '人工上架包', credKey: null, envKey: '', editable: false },
  { id: 'wechat_channels', group: 'video', region: '国内', mode: '人工上架包', credKey: null, envKey: '', editable: false },
  { id: 'xiaohongshu', group: 'video', region: '国内', mode: '人工上架包', credKey: null, envKey: '', editable: false },
  { id: 'x_twitter', group: 'video', region: '海外', mode: '人工上架包', credKey: null, envKey: '', editable: false },
  { id: 'creem', group: 'product', region: '海外', mode: '官方 API 骨架', credKey: 'creem', envKey: 'CREEM_API_KEY', editable: false },
  { id: 'gumroad', group: 'product', region: '海外', mode: '官方 API 骨架', credKey: 'gumroad', envKey: 'GUMROAD_ACCESS_TOKEN', editable: false },
  { id: 'leanpub', group: 'product', region: '海外', mode: '官方 API 骨架', credKey: 'leanpub', envKey: 'LEANPUB_API_KEY', editable: false },
  { id: 'mianbaoduo', group: 'product', region: '国内', mode: '人工上架包', credKey: null, envKey: '', editable: false },
  { id: 'afdian', group: 'product', region: '国内', mode: '人工上架包', credKey: null, envKey: '', editable: false },
  { id: 'xiaobot', group: 'product', region: '国内', mode: '人工上架包', credKey: null, envKey: '', editable: false },
];

const state = {
  articles: [],
  filteredArticles: [],
  sources: [],
  activeSourceId: '',
  articleStatusFilter: 'all', // 'all' | 'unpushed' | 'pushed' | 'reconcile'
  platformsInfo: {},
  selectedKey: null,
  detail: null,
  workMode: 'domestic', // 'domestic' | 'overseas'
  selectedPlatforms: new Set(),
  lastPreview: null,
  wbStage: 'select', // 'select' | 'preview_ok' | 'preview_err' | 'pushing' | 'done'
  pollTimer: null,
  settings: null,
  settingsDirty: false,
  settingsSection: 'channels',
  channelGroupFilter: 'all',
  drawerPlatform: null,
  drawerDirty: false,
  dirtySections: new Set(),
  useIsolatedChrome: false,
  editableSources: [],
  auditLogsCache: [],
};

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function showToast(msg, type = 'ok') {
  const wrap = document.getElementById('toast-wrap');
  if (!wrap) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = String(msg || '');
  el.title = '点击关闭';
  el.addEventListener('click', () => el.remove());
  wrap.appendChild(el);
  const ttl = type === 'err' ? 6000 : 3800;
  setTimeout(() => { el.remove(); }, ttl);
}

function computeWeightedLen(str) {
  const normalized = String(str || '').replace(/\r?\n+/g, ' ').trim();
  let weighted = 0;
  for (const ch of normalized) {
    weighted += (ch.codePointAt(0) ?? 0) > 127 ? 2 : 1;
  }
  return weighted;
}

async function withButtonBusy(btn, busyText, fn) {
  if (!btn) return fn();
  if (btn.disabled) return;
  const orig = btn.textContent;
  btn.disabled = true;
  if (busyText) btn.textContent = busyText;
  try {
    return await fn();
  } finally {
    btn.disabled = false;
    btn.textContent = orig;
  }
}

function clearPollTimer() {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
  state.pollBatchArticleKey = null;
}

function formatStateBadge(st) {
  const info = STATE_LABELS[st] || { text: st || '-', cls: '' };
  const pulsing = st === 'PUSHING' ? ' pulsing' : '';
  return `<span class="pill ${info.cls}${pulsing}">${esc(info.text)}</span>`;
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || `请求失败 (${res.status})`);
  return data;
}

function switchTab(name) {
  for (const t of ['publish', 'video-social', 'products', 'records', 'logs', 'settings']) {
    document.getElementById(`view-${t}`)?.classList.toggle('hidden', t !== name);
    document.getElementById(`tab-${t}`)?.classList.toggle('active', t === name);
  }
  if (name !== 'settings') {
    document.getElementById('sticky-save-bar').classList.add('hidden');
  } else if (state.settingsDirty) {
    document.getElementById('sticky-save-bar').classList.remove('hidden');
  }
  if (name === 'video-social') loadHubView('video-social');
  if (name === 'products') loadHubView('products');
  if (name === 'records') loadRecords();
  if (name === 'logs') loadAuditLogs();
  if (name === 'settings' && !state.settingsDirty) loadSettings();
}

function syncStickySaveBar() {
  const bar = document.getElementById('sticky-save-bar');
  const txt = document.getElementById('sticky-save-text');
  if (!bar) return;
  const inSettings = !document.getElementById('view-settings')?.classList.contains('hidden');
  const activeDirty = state.dirtySections.has(state.settingsSection);
  state.settingsDirty = state.dirtySections.size > 0;
  bar.classList.toggle('hidden', !(inSettings && activeDirty && !state.drawerPlatform));
  if (txt && activeDirty) {
    const names = { creator: '创作者与全局默认', sources: '内容源目录', system: '运行环境与诊断' };
    txt.textContent = `「${names[state.settingsSection] || '当前分区'}」有未保存的设置修改`;
  }
}

function discardSettings() {
  state.dirtySections.clear();
  state.settingsDirty = false;
  syncStickySaveBar();
  loadSettings();
  showToast('已放弃未保存的设置修改', 'warn');
}

function markSectionDirty(sec) {
  if (sec) state.dirtySections.add(sec);
  syncStickySaveBar();
}

function markSettingsDirty() {
  markSectionDirty(state.settingsSection || 'sources');
}

function markDrawerDirty() {
  state.drawerDirty = true;
}

function switchSettingsSection(sec) {
  state.settingsSection = sec || 'channels';
  for (const k of ['channels', 'creator', 'sources', 'system']) {
    document.getElementById(`settings-sec-${k}`)?.classList.toggle('hidden', k !== state.settingsSection);
    document.getElementById(`snav-${k}`)?.classList.toggle('active', k === state.settingsSection);
  }
  if (state.settingsSection === 'channels') renderChannelsList();
  syncStickySaveBar();
}

async function loadPlatforms() {
  const data = await api('/api/platforms');
  state.platformsInfo = data.platforms || {};
}

function getArticleRecordFlags(a) {
  const recs = Object.values(a.records || {}).filter((r) => r && r.state);
  const hasReconcile = recs.some((r) => r.state === 'PENDING_RECONCILE');
  const hasPushed = recs.some((r) => r.state === 'DRAFT' || r.state === 'PUBLISHED' || r.state === 'DONE');
  return { hasReconcile, hasPushed, isUnpushed: !hasPushed && !hasReconcile };
}

async function loadArticles() {
  const [srcData, artData] = await Promise.all([api('/api/sources'), api('/api/articles')]);
  state.sources = srcData.sources || [];
  state.articles = artData.articles || [];
  renderSourceFilterChips();
  renderArticleList();
  if (!state.selectedKey) renderEmptyWorkbench();
}

function renderEmptyWorkbench() {
  const statsEl = document.getElementById('wb-empty-stats');
  const recentEl = document.getElementById('wb-empty-recent');
  if (!statsEl || !recentEl) return;
  const total = state.articles.length;
  let unpushed = 0;
  let reconcile = 0;
  const unpushedList = [];
  for (const a of state.articles) {
    const f = getArticleRecordFlags(a);
    if (f.hasReconcile) reconcile += 1;
    if (f.isUnpushed) {
      unpushed += 1;
      if (unpushedList.length < 4) unpushedList.push(a);
    }
  }
  statsEl.innerHTML = `
    <div class="empty-kpi"><div class="muted">已扫描文章</div><div class="empty-kpi-val">${total}</div></div>
    <div class="empty-kpi"><div class="muted">待首发文章</div><div class="empty-kpi-val" style="color:var(--primary);">${unpushed}</div></div>
    <div class="empty-kpi"><div class="muted">待人工核验</div><div class="empty-kpi-val" style="color:${reconcile > 0 ? 'var(--warn)' : 'var(--ok)'};">${reconcile}</div></div>`;
  if (!unpushedList.length) {
    recentEl.innerHTML = total > 0
      ? '<div class="muted" style="text-align:center;">所有扫描到的文章均已有发版记录，可在左侧任选一篇更新草稿。</div>'
      : '<div class="muted" style="text-align:center;">暂无扫描到的 Markdown 文章，请先前往「设置 → 内容源目录」添加本地文章目录。</div>';
    return;
  }
  recentEl.innerHTML = `
    <div class="section-title" style="margin-bottom:8px;"><span>快速开始（待首发文章）</span><span class="muted">点击即进入工作台</span></div>
    <div class="stack" style="gap:8px;">${unpushedList.map((a) => `
      <div class="quick-pick-item" data-action="select-article" data-source-key="${esc(a.sourceKey)}">
        <div style="min-width:0;">
          <div style="font-weight:600;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(a.title)}</div>
          <div class="muted" style="font-family:Consolas,monospace;font-size:11px;">${esc(a.fileName)} · ${esc(a.sourceName)}</div>
        </div>
        <button class="btn sm primary" data-action="select-article" data-source-key="${esc(a.sourceKey)}">开始分发 ›</button>
      </div>`).join('')}</div>`;
}

function renderSourceFilterChips() {
  const el = document.getElementById('source-filter-chips');
  if (!el) return;
  if (state.sources.length <= 1) {
    el.innerHTML = '';
    return;
  }
  const chips = [
    `<button class="chip ${state.activeSourceId === '' ? 'active' : ''}" data-action="filter-source" data-source-id="">全部 (${state.articles.length})</button>`,
    ...state.sources.map((s) => {
      const cnt = state.articles.filter((a) => a.sourceId === s.id).length;
      return `<button class="chip ${state.activeSourceId === s.id ? 'active' : ''}" data-action="filter-source" data-source-id="${esc(s.id)}">${esc(s.name)} (${cnt})</button>`;
    }),
  ];
  el.innerHTML = chips.join('');
}

function renderArticleList() {
  const el = document.getElementById('article-list');
  const q = (document.getElementById('search-input')?.value || '').trim().toLowerCase();
  const list = state.articles.filter((a) => {
    if (state.activeSourceId && a.sourceId !== state.activeSourceId) return false;
    const flags = getArticleRecordFlags(a);
    if (state.articleStatusFilter === 'unpushed' && !flags.isUnpushed) return false;
    if (state.articleStatusFilter === 'pushed' && !flags.hasPushed) return false;
    if (state.articleStatusFilter === 'reconcile' && !flags.hasReconcile) return false;
    if (q && !a.title.toLowerCase().includes(q) && !a.fileName.toLowerCase().includes(q)) return false;
    return true;
  });
  state.filteredArticles = list;
  const cntPill = document.getElementById('article-count-pill');
  if (cntPill) cntPill.textContent = list.length === state.articles.length ? String(list.length) : `${list.length}/${state.articles.length}`;
  if (list.length === 0) {
    el.innerHTML = '<div class="muted" style="padding:12px 4px;">没有匹配的文章。可切换上方状态筛选或在「设置」中检查文章源目录。</div>';
    return;
  }
  el.innerHTML = list.map((a) => {
    const targetBadges = (a.recommendedPlatforms || [])
      .map((p) => `<span class="pill info" style="font-size:10px;padding:1px 6px;">${esc(PLATFORM_SHORT[p] || PLATFORM_LABELS[p] || p)}</span>`)
      .join('');
    const recBadges = Object.entries(a.records || {})
      .filter(([, r]) => r && r.state)
      .map(([p, r]) => {
        const cls = r.state === 'PENDING_RECONCILE' ? 'warn' : (r.state === 'DRAFT' || r.state === 'PUBLISHED') ? 'ok' : '';
        return `<span class="mini-badge ${cls}">${esc(PLATFORM_SHORT[p] || p)}</span>`;
      })
      .join('');
    return `
      <div class="article-item ${state.selectedKey === a.sourceKey ? 'selected' : ''}" data-action="select-article" data-source-key="${esc(a.sourceKey)}">
        <div class="article-title" title="${esc(a.title)}">${esc(a.title)}</div>
        <div class="article-filename" style="font-family:Consolas,monospace;" title="${esc(a.fileName)}">${esc(a.fileName)}</div>
        <div class="article-meta">
          <span>${esc(a.sourceName)}</span>
          ${targetBadges}
          ${recBadges}
        </div>
      </div>`;
  }).join('');
}

async function selectArticle(sourceKey) {
  clearPollTimer();
  state.selectedKey = sourceKey;
  state.lastPreview = null;
  state.wbStage = 'select';
  renderArticleList();
  const data = await api(`/api/articles/detail?sourceKey=${encodeURIComponent(sourceKey)}`);
  state.detail = data.detail;
  const recs = data.detail.recommendedPlatforms || [];
  const overseasRecs = recs.filter((p) => OVERSEAS_PLATFORMS.includes(p));
  const isOverseas = overseasRecs.length > 0 || /_(devto|en|hexo|medium|reddit|hn|showhn)\.md$/i.test(data.detail.fileName || '');
  state.workMode = isOverseas ? 'overseas' : 'domestic';
  if (isOverseas) {
    state.selectedPlatforms = new Set(overseasRecs.length > 0 ? overseasRecs : ['devto']);
  } else {
    const domRecs = recs.filter((p) => DOMESTIC_PLATFORMS.includes(p));
    state.selectedPlatforms = new Set(domRecs.length > 0 ? domRecs : ['juejin']);
  }
  renderWorkbench();
  if (isOverseas && [...state.selectedPlatforms].some((p) => ['medium', 'reddit', 'hn'].includes(p))) {
    loadCopyPackFromWorkbench();
  }
}

function setWorkMode(mode) {
  clearPollTimer();
  state.workMode = mode;
  state.lastPreview = null;
  state.wbStage = 'select';
  if (mode === 'overseas') {
    const overseasRecs = (state.detail?.recommendedPlatforms || []).filter((p) => OVERSEAS_PLATFORMS.includes(p));
    state.selectedPlatforms = new Set(overseasRecs.length > 0 ? overseasRecs : ['devto']);
  } else {
    const recs = (state.detail?.recommendedPlatforms || []).filter((p) => DOMESTIC_PLATFORMS.includes(p));
    state.selectedPlatforms = new Set(recs.length ? recs : ['juejin']);
  }
  renderWorkbench();
  if (mode === 'overseas' && [...state.selectedPlatforms].some((p) => ['medium', 'reddit', 'hn'].includes(p))) {
    loadCopyPackFromWorkbench();
  }
}

function togglePlatform(p) {
  if (state.selectedPlatforms.has(p)) state.selectedPlatforms.delete(p);
  else state.selectedPlatforms.add(p);
  state.lastPreview = null;
  state.wbStage = 'select';
  if (state.workMode === 'overseas') {
    renderWorkbench();
    if ([...state.selectedPlatforms].some((x) => ['medium', 'reddit', 'hn'].includes(x))) {
      loadCopyPackFromWorkbench();
    }
    return;
  }
  const card = document.querySelector(`.platform-card[data-platform="${p}"]`);
  if (card) card.classList.toggle('checked', state.selectedPlatforms.has(p));
  updateLiveFieldCounters();
  syncWorkbenchStatusBar();
}

function formatBytesKb(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function updateCoverPreviewUi(val) {
  const img = document.getElementById('ov-cover-preview');
  if (!img) return;
  const v = String(val || '').trim();
  if (!v) {
    img.style.display = 'none';
    img.removeAttribute('src');
    return;
  }
  if (/^https?:\/\//i.test(v)) img.src = v;
  else img.src = `/api/articles/cover-preview?sourceKey=${encodeURIComponent(state.selectedKey || '')}&path=${encodeURIComponent(v)}`;
  img.style.display = 'block';
}

function onCoverSelectChange() {
  const sel = document.getElementById('ov-cover-select');
  const input = document.getElementById('ov-cover');
  if (!sel || !input) return;
  input.value = sel.value;
  state.lastPreview = null;
  updateCoverPreviewUi(sel.value);
}

function onCoverInputChange() {
  const sel = document.getElementById('ov-cover-select');
  const input = document.getElementById('ov-cover');
  if (!input) return;
  const val = input.value.trim();
  if (sel) {
    const match = [...sel.options].some((o) => o.value === val);
    sel.value = match ? val : '';
  }
  state.lastPreview = null;
  updateCoverPreviewUi(val);
}

function collectOverrides(targetPlatforms = null) {
  const parsed = state.detail?.parsed || {};
  const platforms = targetPlatforms || [...state.selectedPlatforms];
  const title = document.getElementById('ov-title')?.value?.trim() || '';
  const category = document.getElementById('ov-category')?.value?.trim() || '';
  const tags = document.getElementById('ov-tags')?.value?.trim() || '';
  const devtoTags = document.getElementById('ov-devto-tags')?.value?.trim() || '';
  const brief = document.getElementById('ov-brief')?.value?.trim() || '';
  const coverImage = document.getElementById('ov-cover')?.value?.trim() || '';
  const canonicalUrl = document.getElementById('ov-canonical')?.value?.trim() || document.getElementById('ov-hexo-canonical')?.value?.trim() || '';
  const series = document.getElementById('ov-series')?.value?.trim() || '';
  const aiDisclosureLevel = document.getElementById('ov-devto-ai')?.value || '';
  const defaultTags = (parsed.tags || []).join(',');
  const defaultAsciiTags = (parsed.tags || []).filter((t) => /^[a-zA-Z0-9+#.\s/_-]+$/.test(String(t))).join(',');
  const out = {};
  for (const p of platforms) {
    out[p] = {};
    if (title && title !== (parsed.title || '')) out[p].title = title;
    if (brief && brief !== (parsed.briefContent || '')) out[p].brief = brief;
    if (coverImage && coverImage !== (parsed.coverImage || '')) out[p].coverImage = coverImage;
    if (p === 'devto') {
      if (devtoTags && devtoTags !== defaultAsciiTags) out[p].tags = devtoTags;
      if (canonicalUrl && canonicalUrl !== (parsed.canonicalUrl || '')) out[p].canonicalUrl = canonicalUrl;
      if (series && series !== (parsed.series || '')) out[p].series = series;
      if (aiDisclosureLevel) out[p].aiDisclosureLevel = aiDisclosureLevel;
    } else {
      if (category && category !== (parsed.category || '')) out[p].category = category;
      if (tags && tags !== defaultTags) out[p].tags = tags;
    }
  }
  return out;
}

function renderPlatformLinkBtn(url, label = '打开草稿箱', primary = false) {
  if (!url) return '';
  const cls = primary ? 'btn sm primary' : 'btn sm';
  if (state.useIsolatedChrome) {
    return `<button class="${cls}" data-action="open-isolated" data-url="${esc(url)}">${esc(label)}</button>`;
  }
  return `<a class="${cls}" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`;
}

function renderDiagnosisCard(diag, platform) {
  if (!diag) return '';
  const isReconcile = diag.severity === 'reconcile_required';
  const isFixable = diag.severity === 'fix_metadata_or_content';
  const cardCls = isReconcile ? 'reconcile' : isFixable ? 'fixable' : '';
  const stepsHtml = (diag.steps || []).map((s) => `<li>${esc(s)}</li>`).join('');
  const copyHtml = diag.copyCommand
    ? `<div class="code-copy">${esc(diag.copyCommand)}</div><button class="btn sm" data-action="copy-text" data-text="${esc(diag.copyCommand)}">复制命令</button>`
    : '';
  const helpBtn = diag.helpUrl ? renderPlatformLinkBtn(diag.helpUrl, '打开平台页面', false) : '';
  const qaType = diag.quickAction?.type;
  let actionBtn = '';
  if (qaType === 'probe_and_retry') {
    actionBtn = `<button class="btn sm primary" data-action="unlock-retry" data-platform="${esc(platform)}">${esc(diag.quickAction.label)}</button>`;
  } else if (qaType === 'edit_overrides') {
    actionBtn = `<button class="btn sm primary" data-action="focus-overrides">${esc(diag.quickAction.label || '临时调整元信息并重检')}</button>`;
  } else if (qaType === 'retry') {
    actionBtn = `<button class="btn sm primary" data-action="run-push">${esc(diag.quickAction.label || '重试')}</button>`;
  } else if (isReconcile && state.selectedKey) {
    actionBtn = `<button class="btn sm" data-action="reconcile-wb" data-platform="${esc(platform)}" data-resolution="draft">确认已生成</button>
         <button class="btn sm primary" data-action="reconcile-wb" data-platform="${esc(platform)}" data-resolution="reset">确认未生成（解锁重推）</button>`;
  }
  const detailHtml = diag.detail
    ? `<details style="margin-top:8px;"><summary class="muted" style="cursor:pointer;">查看脱敏诊断详情</summary><div class="code-copy" style="white-space:pre-wrap;word-break:break-all;">${esc(diag.detail)}</div></details>`
    : '';
  return `
    <div class="diag-card ${cardCls}">
      <div class="diag-title">${esc(diag.title)}</div>
      <div class="muted">${esc(diag.cause)}</div>
      <ol class="diag-steps">${stepsHtml}</ol>
      ${copyHtml}
      <div class="row" style="margin-top:8px;">${helpBtn}${actionBtn}</div>
      ${detailHtml}
    </div>`;
}

function updateLiveFieldCounters() {
  const titleEl = document.getElementById('ov-title');
  const titleCnt = document.getElementById('cnt-ov-title');
  if (titleEl && titleCnt) {
    const val = titleEl.value || '';
    const charLen = [...val.trim()].length;
    const weighted = computeWeightedLen(val);
    const csdnSelected = state.selectedPlatforms.has('csdn');
    titleCnt.textContent = csdnSelected ? `${charLen} 字 · CSDN 加权 ${weighted}/100` : `${charLen} 字`;
    titleCnt.className = 'field-counter';
    if (csdnSelected && weighted > 100) titleCnt.classList.add('err');
    else if (csdnSelected && weighted >= 90) titleCnt.classList.add('warn');
  }
  const tagsEl = document.getElementById('ov-tags');
  const tagsCnt = document.getElementById('cnt-ov-tags');
  if (tagsEl && tagsCnt) {
    const count = (tagsEl.value || '').split(/[,，]/).map((s) => s.trim()).filter(Boolean).length;
    tagsCnt.textContent = `${count}/3 个`;
    tagsCnt.className = `field-counter${count > 3 ? ' err' : ''}`;
  }
  const briefEl = document.getElementById('ov-brief');
  const briefCnt = document.getElementById('cnt-ov-brief');
  if (briefEl && briefCnt) {
    const limit = state.workMode === 'overseas' ? 160 : 100;
    const len = (briefEl.value || '').trim().length;
    briefCnt.textContent = `${len}/${limit} 字`;
    briefCnt.className = `field-counter${len > limit ? ' err' : len >= Math.floor(limit * 0.9) ? ' warn' : ''}`;
  }
  const devtoTagsEl = document.getElementById('ov-devto-tags');
  const devtoTagsCnt = document.getElementById('cnt-ov-devto-tags');
  if (devtoTagsEl && devtoTagsCnt) {
    const parts = (devtoTagsEl.value || '').split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    const hasInvalid = parts.some((t) => !/^[a-zA-Z0-9+#.\s/_-]+$/.test(t));
    devtoTagsCnt.textContent = `${parts.length}/4 个${hasInvalid ? ' · 含非英文字符' : ''}`;
    devtoTagsCnt.className = `field-counter${parts.length > 4 || hasInvalid ? ' err' : ''}`;
  }
}

function onOverrideFieldInput() {
  state.lastPreview = null;
  updateLiveFieldCounters();
}

function focusOverridesSection() {
  const details = document.getElementById('domestic-overrides-details');
  if (details) details.open = true;
  const titleEl = document.getElementById('ov-title');
  if (titleEl) {
    titleEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    titleEl.focus();
    titleEl.select();
    titleEl.classList.add('input-flash');
    setTimeout(() => titleEl.classList.remove('input-flash'), 1600);
  }
}

function openArticlePreviewDrawer() {
  const d = state.detail;
  if (!d) return;
  state.drawerPlatform = '__article_preview__';
  state.drawerDirty = false;
  const readMins = Math.max(1, Math.round((d.parsed.bodyLength || 0) / 400));
  document.getElementById('drawer-title').textContent = d.parsed.title || d.fileName;
  document.getElementById('drawer-subtitle').textContent = `${d.fileName} · ${d.parsed.bodyLength} 字 · 约 ${readMins} 分钟阅读`;
  const tagsHtml = (d.parsed.tags || []).map((t) => `<span class="pill">${esc(t)}</span>`).join(' ');
  document.getElementById('drawer-body').innerHTML = `
    <div class="cred-box">
      <div class="muted">只读原稿路径：<code>${esc(d.sourcePath)}</code></div>
      <div class="row" style="flex-wrap:wrap;"><span class="muted">标签：</span>${tagsHtml || '<span class="muted">无</span>'}</div>
    </div>
    <div class="preview-box" style="max-height:none;flex:1;">${esc(d.parsed.bodyPreview || '')}</div>`;
  document.getElementById('drawer-save-btn')?.classList.add('hidden');
  document.getElementById('channel-drawer-backdrop')?.classList.remove('hidden');
  document.getElementById('channel-drawer')?.classList.remove('hidden');
}

function syncWorkbenchStatusBar() {
  const stepper = document.getElementById('wb-stepper');
  if (stepper) {
    const s1 = stepper.querySelector('[data-step="1"]');
    const s2 = stepper.querySelector('[data-step="2"]');
    const s3 = stepper.querySelector('[data-step="3"]');
    const hasSel = state.selectedPlatforms.size > 0;
    if (s1) s1.className = `wb-step ${hasSel ? 'done' : 'active'}`;
    if (s2) s2.className = `wb-step ${state.wbStage === 'preview_ok' || state.wbStage === 'pushing' || state.wbStage === 'done' ? 'done' : state.wbStage === 'preview_err' ? 'err' : hasSel ? 'active' : ''}`;
    if (s3) s3.className = `wb-step ${state.wbStage === 'done' ? 'done' : state.wbStage === 'pushing' || state.wbStage === 'preview_ok' ? 'active' : ''}`;
  }
  const dockSel = document.getElementById('wb-dock-selected');
  const dockPill = document.getElementById('wb-dock-pill');
  if (dockSel) {
    const sel = [...state.selectedPlatforms].filter((p) => (state.workMode === 'domestic' ? DOMESTIC_PLATFORMS : OVERSEAS_PLATFORMS).includes(p));
    dockSel.textContent = sel.length ? `已选 ${sel.length} 个平台：${sel.map((p) => PLATFORM_LABELS[p] || p).join(' / ')}` : '尚未勾选目标平台';
  }
  if (dockPill) {
    if (state.wbStage === 'preview_ok') { dockPill.className = 'pill ok'; dockPill.textContent = '预检通过 ✓ 可推送'; }
    else if (state.wbStage === 'preview_err') { dockPill.className = 'pill err'; dockPill.textContent = '预检有拦截项'; }
    else if (state.wbStage === 'pushing') { dockPill.className = 'pill info pulsing'; dockPill.textContent = '推送中...'; }
    else if (state.wbStage === 'done') { dockPill.className = 'pill ok'; dockPill.textContent = '草稿已就绪'; }
    else { dockPill.className = 'pill'; dockPill.textContent = '待预检'; }
  }
}

function applyQuickPlatformSelection(mode) {
  const pool = state.workMode === 'overseas' ? OVERSEAS_PLATFORMS : DOMESTIC_PLATFORMS;
  if (mode === 'all') {
    state.selectedPlatforms = new Set(pool);
  } else if (mode === 'none') {
    state.selectedPlatforms = new Set();
  } else {
    const recs = (state.detail?.recommendedPlatforms || []).filter((p) => pool.includes(p));
    state.selectedPlatforms = new Set(recs.length ? recs : [pool[0]]);
  }
  state.lastPreview = null;
  state.wbStage = 'select';
  renderWorkbench();
}

function renderWorkbench() {
  const d = state.detail;
  if (!d) return;
  const wb = document.getElementById('workbench');
  if (wb) wb.dataset.mode = state.workMode;
  const juejinOv = d.overridesByPlatform?.juejin || {};
  const wechatOv = d.overridesByPlatform?.wechat || {};
  const devtoOv = d.overridesByPlatform?.devto || {};
  const initTags = Array.isArray(juejinOv.tags) ? juejinOv.tags.join(',') : (juejinOv.tags || (d.parsed.tags || []).join(','));
  const asciiParsedTags = (d.parsed.tags || []).filter((t) => /^[a-zA-Z0-9+#.\s/_-]+$/.test(String(t))).join(',');
  const initDevtoTags = Array.isArray(devtoOv.tags) ? devtoOv.tags.join(',') : (devtoOv.tags || asciiParsedTags);
  const initCover = wechatOv.coverImage || juejinOv.coverImage || devtoOv.coverImage || d.parsed.coverImage || '';
  const candidates = Array.isArray(d.candidateCovers) ? d.candidateCovers : [];
  const coverOptionsHtml = [
    `<option value="">自动检测（原稿封面 / 正文首图 / imgs/cover.png）</option>`,
    ...candidates.map((c) => `<option value="${esc(c.relPath)}" ${initCover === c.relPath ? 'selected' : ''}>${esc(c.relPath)} (${formatBytesKb(c.sizeBytes)})</option>`),
  ].join('');

  const recs = d.recommendedPlatforms || [];
  const recSummary = recs.map((p) => `<span class="pill info">${esc(PLATFORM_LABELS[p] || p)}</span>`).join(' ');
  const readMins = Math.max(1, Math.round((d.parsed.bodyLength || 0) / 400));
  const headerHtml = `
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:12px;">
      <div style="min-width:0;flex:1;">
        <div style="font-weight:700;font-size:17px;margin-bottom:4px;line-height:1.35;">${esc(d.parsed.title || d.fileName)}</div>
        <div class="muted" style="margin-bottom:6px;"><code>${esc(d.fileName)}</code> · ${esc(d.sourceName)} · ${d.parsed.bodyLength} 字 · 约 ${readMins} 分钟阅读</div>
        <div class="row muted"><span>推荐目标：</span>${recSummary}</div>
      </div>
      <div class="row" style="gap:8px;align-items:center;">
        <button class="btn sm" data-action="open-article-preview">正文预览</button>
        <div class="mode-switch">
          <button class="mode-btn ${state.workMode === 'domestic' ? 'active' : ''}" data-action="set-mode" data-mode="domestic">国内分发</button>
          <button class="mode-btn ${state.workMode === 'overseas' ? 'active' : ''}" data-action="set-mode" data-mode="overseas">海外分发</button>
        </div>
      </div>
    </div>
    <div id="wb-stepper" class="wb-stepper">
      <div class="wb-step" data-step="1"><span class="wb-step-num">1</span><span>选择目标平台</span></div>
      <div class="wb-step" data-step="2"><span class="wb-step-num">2</span><span>预检与合规校验</span></div>
      <div class="wb-step" data-step="3"><span class="wb-step-num">3</span><span>推送草稿箱与核验</span></div>
    </div>
  `;

  const quickSelectHtml = `
    <div class="row" style="gap:6px;">
      <button class="btn sm" data-action="select-platforms-rec">推荐</button>
      <button class="btn sm" data-action="select-platforms-all">全选</button>
      <button class="btn sm" data-action="select-platforms-none">清空</button>
    </div>`;

  if (state.workMode === 'domestic') {
    const domesticCards = DOMESTIC_PLATFORMS.map((p) => {
      const info = state.platformsInfo[p] || {};
      const rec = d.recordsByPlatform?.[p];
      const locked = info.lock?.status === 'LOCKED';
      const dotCls = locked ? 'err' : info.healthy ? 'ok' : 'warn';
      const isChecked = state.selectedPlatforms.has(p);
      const fixLink = (!info.healthy || locked)
        ? `<button type="button" class="link-btn" data-action="jump-platform-settings" data-platform="${esc(p)}">去配置 ›</button>`
        : '';
      return `
        <label class="platform-card ${isChecked ? 'checked' : ''}" data-platform="${p}">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <span class="platform-card-head">
              <input type="checkbox" ${isChecked ? 'checked' : ''} onchange="togglePlatform('${p}')" />
              <span class="dot ${dotCls}"></span>
              <span>${esc(PLATFORM_LABELS[p])}</span>
            </span>
            ${rec ? formatStateBadge(rec.state) : ''}
          </div>
          <div class="platform-card-foot">
            <span class="muted" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(info.detail || '')}</span>
            ${fixLink}
          </div>
        </label>`;
    }).join('');

    wb.innerHTML = `
      ${headerHtml}
      <div class="section-title"><span>1. 选择要推送的国内平台（草稿箱）</span>${quickSelectHtml}</div>
      <div class="platform-grid">${domesticCards}</div>

      <details id="domestic-overrides-details" ${candidates.length > 0 && !initCover ? 'open' : ''} class="subcard" style="margin-bottom:14px;">
        <summary style="cursor:pointer;font-weight:600;">2. 元信息与封面图微调（可选，仅本次推送生效，不改原稿）</summary>
        <div class="override-grid">
          <div class="field"><label><span>标题</span><span id="cnt-ov-title" class="field-counter"></span></label><input id="ov-title" value="${esc(juejinOv.title || d.parsed.title || '')}" oninput="onOverrideFieldInput()" /></div>
          <div class="field"><label><span>分类（掘金必填）</span></label><input id="ov-category" value="${esc(juejinOv.category || d.parsed.category || '')}" oninput="onOverrideFieldInput()" /></div>
          <div class="field"><label><span>国内平台标签（掘金最多 3 个）</span><span id="cnt-ov-tags" class="field-counter"></span></label><input id="ov-tags" value="${esc(initTags)}" oninput="onOverrideFieldInput()" /></div>
          <div class="field"><label><span>摘要（掘金上限 100 字）</span><span id="cnt-ov-brief" class="field-counter"></span></label><input id="ov-brief" value="${esc(juejinOv.brief || d.parsed.briefContent || '')}" oninput="onOverrideFieldInput()" /></div>
          <div class="field" style="grid-column:1 / -1;">
            <label><span>封面图（公众号 API / 掘金，自动扫描到 ${candidates.length} 张同目录候选图）</span></label>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
              <select id="ov-cover-select" onchange="onCoverSelectChange()">${coverOptionsHtml}</select>
              <input id="ov-cover" value="${esc(initCover)}" oninput="onCoverInputChange()" placeholder="相对路径或图片链接" />
            </div>
            <img id="ov-cover-preview" alt="封面图预览" onerror="this.style.display='none';const e=document.getElementById('ov-cover-err');if(e)e.classList.remove('hidden');" onload="const e=document.getElementById('ov-cover-err');if(e)e.classList.add('hidden');" style="display:none;margin-top:8px;max-height:130px;max-width:300px;border-radius:8px;border:1px solid var(--border);object-fit:cover;" />
            <div id="ov-cover-err" class="muted hidden" style="color:var(--err);margin-top:4px;">封面图无法加载，请检查相对路径或链接是否有效。</div>
          </div>
        </div>
      </details>

      <div id="result-area" class="job-list"></div>
      <div class="wb-action-dock">
        <div class="row" style="gap:8px;">
          <span id="wb-dock-pill" class="pill">待预检</span>
          <span id="wb-dock-selected" class="muted"></span>
        </div>
        <div class="row" style="gap:8px;">
          <button class="btn" data-action="run-preview">先预检（Dry-Run）</button>
          <button class="btn primary" data-action="run-push">一键推送草稿 (⌘↵)</button>
        </div>
      </div>
    `;
    updateCoverPreviewUi(initCover);
    updateLiveFieldCounters();
    syncWorkbenchStatusBar();
    return;
  }

  // 海外分发：按勾选平台独立展示（不强制绑定固定顺序，支持自由跨平台勾选）
  const hexoRec = d.recordsByPlatform?.hexo;
  const devtoRec = d.recordsByPlatform?.devto;
  const devtoInfo = state.platformsInfo.devto || {};
  const devtoDot = devtoInfo.lock?.status === 'LOCKED' ? 'err' : devtoInfo.healthy ? 'ok' : 'warn';
  const initCanonical = hexoRec?.article_url || hexoRec?.draft_url || devtoOv.canonicalUrl || d.parsed.canonicalUrl || '';

  const overseasMeta = {
    hexo: { desc: '本地导出到 source/_drafts（不自动 push）', dot: 'ok' },
    devto: { desc: devtoInfo.detail || 'Forem 官方 API 草稿箱', dot: devtoDot },
    medium: { desc: '半自动发布包（Story Importer / 手动 Canonical）', dot: 'ok' },
    reddit: { desc: '半自动发布包（Link / 4空格 Markdown）', dot: 'ok' },
    hn: { desc: '半自动发布包（80字符校验 / 手写首评提纲）', dot: 'ok' },
  };

  const overseasCards = OVERSEAS_PLATFORMS.map((p) => {
    const rec = d.recordsByPlatform?.[p];
    const isChecked = state.selectedPlatforms.has(p);
    const isRecommended = recs.includes(p);
    return `
      <label class="platform-card ${isChecked ? 'checked' : ''}" data-platform="${p}">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:4px;">
          <span class="platform-card-head">
            <input type="checkbox" ${isChecked ? 'checked' : ''} onchange="togglePlatform('${p}')" />
            <span class="dot ${overseasMeta[p].dot}"></span>
            <span>${esc(PLATFORM_LABELS[p])}</span>
          </span>
          <div class="row" style="gap:4px;">${isRecommended ? '<span class="pill info">推荐</span>' : ''}${rec ? formatStateBadge(rec.state) : ''}</div>
        </div>
        <div class="muted">${esc(overseasMeta[p].desc)}</div>
      </label>`;
  }).join('');

  const crossWarn = (p) => (!recs.includes(p)
    ? `<div class="pill warn" style="margin-bottom:8px;display:inline-flex;">跨平台提示：本文原稿并非专为 ${esc(PLATFORM_LABELS[p])} 改写，发布前请注意该社区文化与红线差异</div>`
    : '');

  const showHexo = state.selectedPlatforms.has('hexo');
  const showDevto = state.selectedPlatforms.has('devto');
  const selectedCopyPack = ['medium', 'reddit', 'hn'].filter((p) => state.selectedPlatforms.has(p));

  const hexoPanelHtml = showHexo ? `
      <div class="subcard">
        <div class="section-title">
          <span>Hexo 源站草稿导出（绝不自动 git push）</span>
          <span id="hexo-status-pill" class="pill ${hexoRec ? 'ok' : ''}">${hexoRec ? `已导出 abbrlink=${esc(hexoRec.draft_id || '-')}` : '未导出'}</span>
        </div>
        ${crossWarn('hexo')}
        <div class="override-grid">
          <div class="field"><label>Hexo 文件 Slug（小写字母/数字/连字符）</label><input id="ov-hexo-slug" value="${esc(d.suggestedSlug || '')}" /></div>
          <div class="field"><label>预期 / 已上线 Canonical URL</label><input id="ov-hexo-canonical" value="${esc(initCanonical)}" placeholder="自有博客上线后的永久链接" oninput="syncCanonicalToDevtoInput();onOverrideFieldInput();" /></div>
        </div>
        <div class="actions">
          <button class="btn primary" data-action="hexo-export">导出到 Hexo source/_drafts</button>
        </div>
        <div id="hexo-result-area" style="margin-top:8px;"></div>
      </div>` : '';

  const devtoPanelHtml = showDevto ? `
      <div class="subcard">
        <div class="section-title">
          <span class="row"><span class="dot ${devtoDot}"></span><span>Dev.to 官方草稿与 Canonical 管理</span></span>
          ${devtoRec ? formatStateBadge(devtoRec.state) : `<span class="muted">${esc(devtoInfo.detail || '')}</span>`}
        </div>
        ${crossWarn('devto')}
        <div class="override-grid">
          <div class="field"><label><span>英文标题</span><span id="cnt-ov-title" class="field-counter"></span></label><input id="ov-title" value="${esc(devtoOv.title || d.parsed.title || '')}" oninput="onOverrideFieldInput()" /></div>
          <div class="field"><label><span>Dev.to 英文标签（最多 4 个，小写字母数字）</span><span id="cnt-ov-devto-tags" class="field-counter"></span></label><input id="ov-devto-tags" value="${esc(initDevtoTags)}" placeholder="cpp,backend,opensource" oninput="onOverrideFieldInput()" /></div>
          <div class="field"><label><span>摘要（160 字符内）</span><span id="cnt-ov-brief" class="field-counter"></span></label><input id="ov-brief" value="${esc(devtoOv.brief || d.parsed.briefContent || '')}" oninput="onOverrideFieldInput()" /></div>
          <div class="field"><label><span>Series（系列名，可选）</span></label><input id="ov-series" value="${esc(devtoOv.series || d.parsed.series || '')}" oninput="onOverrideFieldInput()" /></div>
          <div class="field"><label><span>Canonical URL（可选，建议填已上线自有博客）</span></label><input id="ov-canonical" value="${esc(initCanonical)}" placeholder="自有博客上线后的永久链接" oninput="onOverrideFieldInput()" /></div>
          <div class="field">
            <label><span>AI 披露级别</span></label>
            <select id="ov-devto-ai" onchange="onOverrideFieldInput()">
              <option value="">沿用默认设置</option>
              <option value="no_ai" ${(devtoOv.aiDisclosureLevel || d.parsed.aiDisclosureLevel) === 'no_ai' ? 'selected' : ''}>no_ai（纯人工）</option>
              <option value="some_ai" ${(devtoOv.aiDisclosureLevel || d.parsed.aiDisclosureLevel) === 'some_ai' ? 'selected' : ''}>some_ai（AI 辅助）</option>
              <option value="fully_autonomous" ${(devtoOv.aiDisclosureLevel || d.parsed.aiDisclosureLevel) === 'fully_autonomous' ? 'selected' : ''}>fully_autonomous（全自动）</option>
            </select>
          </div>
        </div>
        <div class="actions">
          <button class="btn" data-action="run-preview">预检 Dev.to</button>
          <button class="btn primary" data-action="run-push">一键推送 Dev.to 草稿</button>
          <button class="btn" data-action="devto-backfill">探针校验并回填 Canonical</button>
        </div>
        <div id="result-area" class="job-list"></div>
      </div>` : '';

  const copyPackPanelHtml = selectedCopyPack.length > 0 ? `
      <div class="subcard">
        <div class="section-title">
          <span>海外半自动发布包（已勾选：${selectedCopyPack.map((p) => esc(PLATFORM_LABELS[p])).join(' / ')}）</span>
        </div>
        ${selectedCopyPack.filter((p) => !recs.includes(p)).map((p) => crossWarn(p)).join('')}
        <div class="override-grid">
          ${selectedCopyPack.includes('reddit') ? `
            <div class="field"><label>Reddit Subreddit（如 cpp / programming）</label><input id="ov-cp-subreddit" value="${esc(d.parsed.subreddit || 'cpp')}" /></div>
            <div class="field">
              <label>Reddit 投稿模式</label>
              <select id="ov-cp-reddit-mode">
                <option value="link" ${(d.parsed.redditMode || 'link') === 'link' ? 'selected' : ''}>Link Post（推荐，指向博客/仓库）</option>
                <option value="text" ${d.parsed.redditMode === 'text' ? 'selected' : ''}>Text Post（自动转 4 空格缩进代码块）</option>
              </select>
            </div>` : ''}
          ${selectedCopyPack.includes('hn') ? `
            <div class="field">
              <label>Hacker News 投稿类型</label>
              <select id="ov-cp-hn-type">
                <option value="story" ${(d.parsed.hnType || 'story') === 'story' ? 'selected' : ''}>HN Story（技术博客，禁加 Show HN 前缀）</option>
                <option value="show_hn" ${d.parsed.hnType === 'show_hn' ? 'selected' : ''}>Show HN（仅限可运行仓库/Demo，<=80字符）</option>
              </select>
            </div>` : ''}
          <div class="field"><label>Canonical / 投稿目标链接（可选）</label><input id="ov-cp-submit-url" value="${esc(d.parsed.submitUrl || initCanonical)}" placeholder="自有博客或开源仓库链接" /></div>
        </div>
        <div class="actions">
          <button class="btn primary" data-action="copypack-build">生成 / 刷新发布包</button>
          <label class="row muted" style="cursor:pointer;"><input type="checkbox" id="ov-cp-verify-live" /> 同时在线校验 Canonical 探针</label>
        </div>
        <div id="copypack-area" class="job-list"></div>
      </div>` : '';

  const emptyHint = (!showHexo && !showDevto && selectedCopyPack.length === 0)
    ? '<div class="muted" style="padding:12px 4px;">请先在上方勾选至少一个海外平台。</div>'
    : '';

  wb.innerHTML = `
    ${headerHtml}
    <div class="section-title"><span>1. 选择要发布的海外平台（已按文件名自动勾选推荐目标，可自由加选）</span>${quickSelectHtml}</div>
    <div class="platform-grid">${overseasCards}</div>
    <div class="stack">
      ${hexoPanelHtml}
      ${devtoPanelHtml}
      ${copyPackPanelHtml}
      ${emptyHint}
    </div>
  `;
  updateLiveFieldCounters();
  syncWorkbenchStatusBar();
}

function syncCanonicalToDevtoInput() {
  const src = document.getElementById('ov-hexo-canonical');
  const dst = document.getElementById('ov-canonical');
  if (src && dst) dst.value = src.value;
}

async function runPreview() {
  const platforms = state.workMode === 'overseas' ? ['devto'] : [...state.selectedPlatforms];
  if (platforms.length === 0) return showToast('请至少选择一个目标平台', 'warn');
  const overridesByPlatform = collectOverrides(platforms);
  try {
    for (const p of platforms) {
      await api('/api/overrides', { method: 'PUT', body: JSON.stringify({ platform: p, sourceKey: state.selectedKey, overrides: overridesByPlatform[p] || {} }) });
    }
    const res = await api('/api/preview', {
      method: 'POST',
      body: JSON.stringify({ sourceKey: state.selectedKey, platforms, overridesByPlatform }),
    });
    state.lastPreview = res.preview;
    const items = Object.values(res.preview.platforms || {});
    state.wbStage = items.every((i) => i.ok) ? 'preview_ok' : 'preview_err';
    syncWorkbenchStatusBar();
    const area = document.getElementById('result-area');
    area.innerHTML = items.map((item) => `
      <div class="card" style="padding:12px;">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong>${esc(PLATFORM_LABELS[item.platform])} · 预检${item.ok ? '通过' : '拦截'}</strong>
          <span class="pill ${item.ok ? 'ok' : 'err'}">${item.ok ? '可推送草稿' : '需处理'}</span>
        </div>
        ${item.warnings?.length ? `<div class="muted" style="margin-top:4px;">提醒：${item.warnings.map((w) => esc(w.message)).join('；')}</div>` : ''}
        ${renderDiagnosisCard(item.diagnosis, item.platform)}
      </div>`).join('');
  } catch (e) {
    state.wbStage = 'preview_err';
    syncWorkbenchStatusBar();
    showToast(`预检失败：${e.message}`, 'err');
  }
}

async function runPush(dryRun = false) {
  const platforms = state.workMode === 'overseas' ? ['devto'] : [...state.selectedPlatforms];
  if (platforms.length === 0) return showToast('请至少选择一个目标平台', 'warn');
  const overridesByPlatform = collectOverrides(platforms);
  try {
    if (!state.lastPreview) {
      const pv = await api('/api/preview', {
        method: 'POST',
        body: JSON.stringify({ sourceKey: state.selectedKey, platforms, overridesByPlatform }),
      });
      state.lastPreview = pv.preview;
    }
    state.wbStage = 'pushing';
    syncWorkbenchStatusBar();
    const started = await api('/api/push', {
      method: 'POST',
      body: JSON.stringify({
        sourceKey: state.selectedKey,
        platforms,
        previewHashes: state.lastPreview.previewHashes,
        overridesByPlatform,
        dryRun,
      }),
    });
    showToast('已提交草稿推送任务', 'ok');
    pollBatch(started.batchId);
  } catch (e) {
    state.wbStage = 'preview_err';
    syncWorkbenchStatusBar();
    showToast(`推送失败：${e.message}`, 'err');
  }
}

function pollBatch(batchId) {
  clearPollTimer();
  const targetKey = state.selectedKey;
  state.pollBatchArticleKey = targetKey;
  const tick = async () => {
    try {
      const data = await api(`/api/batches/${encodeURIComponent(batchId)}`);
      if (state.selectedKey === targetKey) {
        const area = document.getElementById('result-area');
        if (area) {
          area.innerHTML = (data.jobs || []).map((j) => {
            const openBtn = renderPlatformLinkBtn(j.draft_url, '打开草稿箱编辑', true);
            return `
              <div class="card" style="padding:12px;">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                  <strong>${esc(PLATFORM_LABELS[j.platform])}</strong>
                  <div class="row">${formatStateBadge(j.stage)}${openBtn}</div>
                </div>
                ${renderDiagnosisCard(j.diagnosis, j.platform)}
              </div>`;
          }).join('');
        }
      }
      if (data.allFinished) {
        clearPollTimer();
        const jobs = data.jobs || [];
        const okCount = jobs.filter((j) => j.stage === 'DONE' || j.stage === 'SKIPPED').length;
        const failCount = jobs.length - okCount;
        state.wbStage = failCount > 0 ? 'preview_err' : 'done';
        syncWorkbenchStatusBar();
        showToast(
          failCount > 0 ? `推送完成：${okCount} 成功，${failCount} 需处理` : `推送完成：${okCount} 个平台草稿已就绪`,
          failCount > 0 ? 'warn' : 'ok'
        );
        await Promise.all([loadArticles(), loadPlatforms()]);
      }
    } catch (err) {
      // Transient polling error: keep timer alive unless manually switched away
      console.warn('pollBatch tick error:', err);
    }
  };
  tick();
  state.pollTimer = setInterval(tick, 1000);
}

async function exportHexoFromWorkbench() {
  const area = document.getElementById('hexo-result-area');
  const slug = document.getElementById('ov-hexo-slug')?.value?.trim() || '';
  if (area) area.textContent = '正在导出 Hexo 草稿...';
  try {
    const res = await api('/api/hexo/export', {
      method: 'POST',
      body: JSON.stringify({ sourceKey: state.selectedKey, slug }),
    });
    const r = res.result || {};
    const canonicalInput = document.getElementById('ov-hexo-canonical');
    if (canonicalInput && r.canonicalUrl) {
      canonicalInput.value = r.canonicalUrl;
      syncCanonicalToDevtoInput();
    }
    const warnHtml = (r.warnings || []).length
      ? `<div class="muted" style="margin-top:6px;">提醒：${r.warnings.map((w) => esc(w.message)).join('；')}</div>`
      : '';
    const statusPill = document.getElementById('hexo-status-pill');
    if (statusPill) {
      statusPill.className = 'pill ok';
      statusPill.textContent = `已导出 abbrlink=${r.abbrlink || '-'}`;
    }
    if (area) {
      area.innerHTML = `
        <div class="pill ok">已写入 ${esc(r.relPath)}（abbrlink="${esc(r.abbrlink)}"）</div>
        <div class="muted" style="margin-top:6px;">预览：<code>${esc(r.previewCommand)}</code> · ${esc(r.promoteHint)}</div>
        ${warnHtml}`;
    }
    showToast(`Hexo 草稿已导出：${r.relPath}`, 'ok');
    await loadArticles();
  } catch (e) {
    if (area) area.innerHTML = `<div class="pill err">导出失败：${esc(e.message)}</div>`;
    showToast(`Hexo 导出失败：${e.message}`, 'err');
  }
}

async function backfillDevtoFromWorkbench() {
  const area = document.getElementById('result-area');
  const canonicalUrl = document.getElementById('ov-canonical')?.value?.trim() || document.getElementById('ov-hexo-canonical')?.value?.trim() || '';
  if (!canonicalUrl) return showToast('请先填写或导出 Hexo Canonical URL', 'warn');
  if (!confirm(`确认探针校验并将以下自有博客链接回填到 Dev.to Canonical？\n\n${canonicalUrl}`)) return;
  try {
    const res = await api('/api/devto/backfill-canonical', {
      method: 'POST',
      body: JSON.stringify({ sourceKey: state.selectedKey, canonicalUrl }),
    });
    const r = res.result || {};
    const msg = r.patchedRemote
      ? '探针通过，已回填到 Dev.to 远端文章'
      : '探针通过，已保存到 Dev.to 覆写（下次推草稿自动带上）';
    if (area) area.innerHTML = `<div class="card" style="padding:12px;"><span class="pill ok">${esc(msg)}</span></div>`;
    showToast(msg, 'ok');
  } catch (e) {
    if (area) area.innerHTML = `<div class="card" style="padding:12px;"><span class="pill err">回填拦截：${esc(e.message)}</span></div>`;
    showToast(`回填拦截：${e.message}`, 'err');
  }
}

async function loadCopyPackFromWorkbench() {
  const area = document.getElementById('copypack-area');
  if (!area) return;
  const selected = ['medium', 'reddit', 'hn'].filter((p) => state.selectedPlatforms.has(p));
  if (selected.length === 0) {
    area.innerHTML = '';
    return;
  }
  area.textContent = '正在生成发布包...';
  try {
    const submitOrCanon = document.getElementById('ov-cp-submit-url')?.value?.trim() || '';
    const overrides = {
      canonicalUrl: document.getElementById('ov-hexo-canonical')?.value?.trim() || document.getElementById('ov-canonical')?.value?.trim() || submitOrCanon,
      subreddit: document.getElementById('ov-cp-subreddit')?.value?.trim() || 'cpp',
      redditMode: document.getElementById('ov-cp-reddit-mode')?.value || 'link',
      hnType: document.getElementById('ov-cp-hn-type')?.value || 'story',
      submitUrl: submitOrCanon,
    };
    const verifyLive = Boolean(document.getElementById('ov-cp-verify-live')?.checked);
    const res = await api('/api/copypack', {
      method: 'POST',
      body: JSON.stringify({ sourceKey: state.selectedKey, overrides, verifyLive }),
    });
    const { packs, records } = res.result || {};
    const renderPackCard = (p) => {
      const rec = records?.[p.platform];
      const badgeCls = rec?.state === 'PUBLISHED' ? 'ok' : p.status === 'ready_to_submit' ? 'ok' : 'warn';
      const badgeText = rec?.state === 'PUBLISHED' ? '已登记外链' : p.status === 'ready_to_submit' ? '已就绪' : '待补充';
      const errHtml = (p.errors || []).length
        ? `<div style="color:#991b1b;font-size:12px;margin-top:6px;">阻断：${p.errors.map((e) => esc(e.message)).join('；')}</div>`
        : '';
      const warnHtml = (p.warnings || []).length
        ? `<div class="muted" style="margin-top:4px;">提醒：${p.warnings.map((w) => esc(w.message)).join('；')}</div>`
        : '';
      const outlineHtml = Array.isArray(p.authorCommentOutline)
        ? `<div class="muted" style="margin-top:6px;"><strong>人工手写首评提纲（不提供一键复制，严守 HN 规范）：</strong><ul style="margin:4px 0 0 18px;padding:0;">${p.authorCommentOutline.map((b) => `<li>${esc(b)}</li>`).join('')}</ul></div>`
        : '';
      const copyBtn = p.copyText
        ? `<button class="btn sm" data-action="copy-text" data-text="${esc(p.copyText)}">复制 Reddit Markdown（4空格）</button>`
        : '';
      const submitHref = /^https:\/\//i.test(p.submitUrl || '') ? p.submitUrl : '';
      const submitLink = submitHref
        ? `<a class="btn sm" href="${esc(submitHref)}" target="_blank" rel="noopener noreferrer">打开投稿页</a>`
        : '';
      return `
        <div class="card" style="padding:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <strong>${esc(PLATFORM_LABELS[p.platform] || p.platform)}</strong>
            <span class="pill ${badgeCls}">${esc(badgeText)}</span>
          </div>
          ${errHtml}${warnHtml}${outlineHtml}
          <div class="row" style="margin-top:10px;">
            ${submitLink}${copyBtn}
            <input id="reg-url-${esc(p.platform)}" style="flex:1;min-width:200px;padding:6px 8px;border:1px solid var(--border);border-radius:6px;font-size:12px;" value="${esc(rec?.article_url || '')}" placeholder="人工提交后粘贴线上链接登记" />
            <button class="btn sm primary" data-action="register-url" data-platform="${esc(p.platform)}">登记已发布链接</button>
          </div>
        </div>`;
    };
    area.innerHTML = selected.map((k) => packs[k]).filter(Boolean).map(renderPackCard).join('');
  } catch (e) {
    if (area) area.innerHTML = `<div class="pill err">生成失败：${esc(e.message)}</div>`;
    showToast(`生成发布包失败：${e.message}`, 'err');
  }
}

async function registerExternalUrlFromCopyPack(platform) {
  const input = document.getElementById(`reg-url-${platform}`);
  const url = input?.value?.trim() || '';
  if (!url) return showToast('请先粘贴已发布链接', 'warn');
  try {
    await api('/api/records/register-url', {
      method: 'POST',
      body: JSON.stringify({ platform, sourceKey: state.selectedKey, url }),
    });
    showToast(`已登记 ${PLATFORM_LABELS[platform] || platform} 发布链接`, 'ok');
    await Promise.all([loadCopyPackFromWorkbench(), loadArticles()]);
  } catch (e) {
    showToast(`登记失败：${e.message}`, 'err');
  }
}

async function reconcileFromWorkbench(platform, resolution) {
  if (!state.selectedKey) return;
  try {
    await api('/api/records/reconcile', {
      method: 'POST',
      body: JSON.stringify({ platform, sourceKey: state.selectedKey, resolution }),
    });
    if (resolution === 'reset' && state.platformsInfo[platform]?.lock?.status === 'LOCKED') {
      await api(`/api/platforms/${encodeURIComponent(platform)}/unlock`, { method: 'POST' });
    }
    state.lastPreview = null;
    await Promise.all([loadPlatforms(), loadArticles()]);
    renderWorkbench();
    showToast('已更新核验状态', 'ok');
  } catch (e) {
    showToast(`核验解锁失败：${e.message}`, 'err');
  }
}

async function unlockAndRetry(platform) {
  try {
    const res = await api(`/api/platforms/${encodeURIComponent(platform)}/unlock`, { method: 'POST' });
    if (!res.ok) {
      showToast(`复检仍未通过：${res.probe?.detail || '请先按诊断步骤处理'}`, 'warn');
      return;
    }
    await loadPlatforms();
    renderWorkbench();
    showToast(`${PLATFORM_LABELS[platform]} 已解锁`, 'ok');
  } catch (e) {
    showToast(`解锁失败：${e.message}`, 'err');
  }
}

async function loadRecords() {
  const p = document.getElementById('record-platform-filter').value;
  const qs = p ? `?platform=${encodeURIComponent(p)}` : '';
  const data = await api(`/api/records${qs}`);
  const tbody = document.getElementById('records-tbody');
  if (!data.records?.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="muted">暂无发版记录。</td></tr>';
    return;
  }
  tbody.innerHTML = data.records.map((r) => {
    const isManualKey = String(r.source_key || '').startsWith('manual:');
    return `
    <tr>
      <td class="muted">${esc((r.updated_at || '').replace('T', ' ').slice(0, 19))}</td>
      <td>${esc(r.title || r.source_key)}</td>
      <td>${esc(PLATFORM_LABELS[r.platform] || r.platform)}</td>
      <td>${formatStateBadge(r.state)}</td>
      <td class="muted">${esc(r.draft_id || '-')}</td>
      <td class="row">
        ${isManualKey ? '' : `<button class="btn sm" data-action="jump-article" data-source-key="${esc(r.source_key)}">回到工作台</button>`}
        ${renderPlatformLinkBtn(r.article_url || r.draft_url, '查看链接', false)}
        ${r.state === 'PENDING_RECONCILE'
          ? `${r.platform === 'devto' ? `<button class="btn sm primary" data-action="devto-scan" data-source-key="${esc(r.source_key)}">分页对账</button>` : ''}
             <button class="btn sm" data-action="reconcile-rec" data-platform="${esc(r.platform)}" data-source-key="${esc(r.source_key)}" data-resolution="draft">标为草稿</button>
             <button class="btn sm" data-action="reconcile-rec" data-platform="${esc(r.platform)}" data-source-key="${esc(r.source_key)}" data-resolution="reset">解锁重推</button>`
          : ''}
        ${r.draft_id && r.platform === 'devto'
          ? `<button class="btn sm danger" data-action="unbind-rec" data-platform="${esc(r.platform)}" data-source-key="${esc(r.source_key)}">解绑 ID</button>`
          : ''}
      </td>
    </tr>`;
  }).join('');
}

async function doReconcile(platform, sourceKey, resolution) {
  await api('/api/records/reconcile', { method: 'POST', body: JSON.stringify({ platform, sourceKey, resolution }) });
  showToast('已更新记录状态', 'ok');
  await loadRecords();
}

async function doUnbind(platform, sourceKey) {
  if (!confirm(`确认解绑 ${PLATFORM_LABELS[platform]} 远端草稿 ID？仅在远端草稿已被手动删除时使用。`)) return;
  await api('/api/records/unbind', { method: 'POST', body: JSON.stringify({ platform, sourceKey }) });
  showToast('已解绑远端草稿 ID', 'ok');
  await loadRecords();
}

async function doDevtoScanReconcile(sourceKey) {
  try {
    const res = await api('/api/devto/reconcile', { method: 'POST', body: JSON.stringify({ sourceKey }) });
    const r = res.result || {};
    if (r.status === 'matched_single' && r.matches?.[0]) {
      const m = r.matches[0];
      if (confirm(`对账命中唯一 Dev.to 文章 (id=${m.id}, ${m.title})，是否确认绑定？`)) {
        await api('/api/records/reconcile', {
          method: 'POST',
          body: JSON.stringify({ platform: 'devto', sourceKey, resolution: 'draft', remoteId: m.id, draftUrl: m.draftUrl }),
        });
        showToast('已绑定对账命中的 Dev.to 草稿', 'ok');
        await loadRecords();
      }
    } else if (r.status === 'matched_multiple') {
      showToast(`命中 ${r.matches.length} 篇同名候选，请核验后人工处理`, 'warn');
    } else if (r.status === 'not_found') {
      showToast('远端未找到匹配草稿，可点「解锁重推」', 'warn');
    } else {
      showToast(`对账结果：${r.status}`, 'ok');
    }
  } catch (e) {
    showToast(`Dev.to 分页对账失败：${e.message}`, 'err');
  }
}

async function loadAuditLogs() {
  const p = document.getElementById('log-platform-filter').value;
  const qs = p ? `?platform=${encodeURIComponent(p)}&limit=100` : '?limit=100';
  const data = await api(`/api/audit${qs}`);
  state.auditLogsCache = data.logs || [];
  renderAuditLogs();
}

function renderAuditLogs() {
  const tbody = document.getElementById('logs-tbody');
  const onlyErrors = Boolean(document.getElementById('log-errors-only')?.checked);
  const logs = state.auditLogsCache.filter(
    (l) => !onlyErrors || l.exit_code !== 0 || l.stage === 'FAILED' || l.stage === 'PRECHECK_FAILED' || l.stage === 'PENDING_RECONCILE'
  );
  if (!logs.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="muted">暂无匹配的运行日志。</td></tr>';
    return;
  }
  tbody.innerHTML = logs.map((l) => {
    const cls = l.stage === 'SKIPPED' ? 'warn' : l.exit_code === 0 ? 'ok' : l.exit_code === 5 ? 'warn' : 'err';
    return `
      <tr>
        <td class="muted">${esc((l.ts || l.created_at || '').replace('T', ' ').slice(0, 19))}</td>
        <td>${esc(PLATFORM_LABELS[l.platform] || l.platform || '系统')}</td>
        <td><span class="pill ${cls}">${esc(l.stage)}</span></td>
        <td>${esc(l.exit_code ?? '-')}</td>
        <td class="muted">${l.duration_ms ? `${l.duration_ms}ms` : '-'}</td>
        <td style="word-break:break-all;">${esc(l.message || '')}</td>
      </tr>`;
  }).join('');
}

function syncIsolatedChromeUi() {
  const fields = document.getElementById('isolated-chrome-fields');
  if (fields) fields.classList.toggle('hidden', !state.useIsolatedChrome);
}

function onToggleIsolatedChrome() {
  state.useIsolatedChrome = Boolean(document.getElementById('set-use-isolated-chrome')?.checked);
  syncIsolatedChromeUi();
}

function getChannelStatusInfo(ch, s) {
  const cs = s?.credentialsStatus || {};
  if (ch.id === 'juejin' && s?.paths?.taxonomyMigratedFrom) {
    return { kind: 'warn', text: '白名单路径已回退', needsSetup: true };
  }
  if (ch.credKey === 'wechat') {
    const ok = Boolean(state.platformsInfo.wechat?.healthy);
    return ok ? { kind: 'ok', text: '脚本已就绪', needsSetup: false } : { kind: 'warn', text: '未检测到技能目录', needsSetup: true };
  }
  if (ch.credKey && cs[ch.credKey]) {
    const c = cs[ch.credKey];
    return c.configured
      ? { kind: 'ok', text: `已就绪 (${c.preview || '***'})`, needsSetup: false }
      : { kind: 'warn', text: `缺 ${ch.envKey}`, needsSetup: true };
  }
  return { kind: 'neutral', text: '免配直用', needsSetup: false };
}

function getChannelSummary(ch, s) {
  const d = s?.defaults || {};
  if (ch.id === 'juejin') {
    const tags = (d.juejin?.defaultTags || []).length;
    return `${d.juejin?.defaultCategory || '未设分类'} · ${tags} 默认标签`;
  }
  if (ch.id === 'wechat') {
    const author = d.wechat?.author || d.creator?.defaultAuthor || '未设作者';
    return `${d.wechat?.method || 'api'} · ${d.wechat?.theme || 'default'} · ${author}`;
  }
  if (ch.id === 'zhihu') {
    const allow = (d.zhihu?.twoHopAllowlist || []).length;
    return `AI: ${d.zhihu?.defaultAiDisclosure || 'none'} · ${allow} 域名白名单`;
  }
  if (ch.id === 'csdn') {
    return `${d.csdn?.defaultColumn || '未设专栏'}${d.csdn?.enableTocDefault ? ' · 自动TOC' : ''}`;
  }
  if (ch.id === 'hexo') {
    return d.hexo?.blogCanonicalBaseUrl || d.hexo?.hexoRepoDir || '未配置本地仓库';
  }
  if (ch.id === 'devto') {
    const tags = (d.devto?.defaultTags || []).join(', ') || '无默认标签';
    return `${d.devto?.defaultSeries || '无系列'} · ${tags}`;
  }
  if (ch.group === 'product') {
    return `${d.commerce?.defaultCurrency || 'USD'} · ${d.commerce?.defaultBillingType === 'recurring' ? '订阅' : '买断'}`;
  }
  if (ch.group === 'video') {
    return d.creator?.defaultAuthor ? `默认署名：${d.creator.defaultAuthor}` : '使用全局默认署名';
  }
  return '按文稿自动生成';
}

function renderChannelsList() {
  const tbody = document.getElementById('channels-tbody');
  if (!tbody || !state.settings) return;
  const s = state.settings;
  const q = (document.getElementById('channel-search')?.value || '').trim().toLowerCase();
  const onlyNeeds = Boolean(document.getElementById('channel-needs-setup')?.checked);

  let okCount = 0;
  let warnCount = 0;
  let freeCount = 0;
  for (const ch of CHANNEL_CATALOG) {
    const st = getChannelStatusInfo(ch, s);
    if (st.kind === 'ok') okCount += 1;
    else if (st.kind === 'warn') warnCount += 1;
    else freeCount += 1;
  }
  const summaryEl = document.getElementById('channels-health-summary');
  if (summaryEl) {
    summaryEl.textContent = `${okCount} 已就绪 · ${warnCount} 待配置 · ${freeCount} 免配直用`;
  }

  const rows = CHANNEL_CATALOG.filter((ch) => {
    if (state.channelGroupFilter !== 'all' && ch.group !== state.channelGroupFilter) return false;
    const st = getChannelStatusInfo(ch, s);
    if (onlyNeeds && !st.needsSetup) return false;
    if (q) {
      const label = (PLATFORM_LABELS[ch.id] || ch.id).toLowerCase();
      const hay = `${ch.id} ${label} ${ch.envKey || ''} ${ch.mode}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="muted">没有匹配的通道，请清空筛选条件重试。</td></tr>';
    return;
  }

  tbody.innerHTML = rows.map((ch) => {
    const st = getChannelStatusInfo(ch, s);
    const pillCls = st.kind === 'ok' ? 'ok' : st.kind === 'warn' ? 'warn' : '';
    return `
      <tr>
        <td><strong>${esc(PLATFORM_LABELS[ch.id] || ch.id)}</strong> <span class="muted">${esc(ch.region)}</span></td>
        <td class="muted">${esc(ch.mode)}</td>
        <td><span class="pill ${pillCls}">${esc(st.text)}</span></td>
        <td class="muted">${esc(getChannelSummary(ch, s))}</td>
        <td><button class="btn sm" data-action="open-channel-drawer" data-platform="${esc(ch.id)}">配置 ›</button></td>
      </tr>`;
  }).join('');
}

function openChannelDrawer(platform) {
  const ch = CHANNEL_CATALOG.find((x) => x.id === platform);
  if (!ch || !state.settings) return;
  const s = state.settings;
  const d = s.defaults || {};
  const st = getChannelStatusInfo(ch, s);
  state.drawerPlatform = platform;
  state.drawerDirty = false;

  document.getElementById('drawer-title').textContent = `${PLATFORM_LABELS[platform] || platform} 配置`;
  document.getElementById('drawer-subtitle').textContent = `${ch.region} · ${ch.mode}`;

  const credCls = st.kind === 'ok' ? 'ok' : st.kind === 'warn' ? 'warn' : '';
  let credHtml = '';
  if (ch.envKey) {
    credHtml = `
      <div class="cred-box ${credCls}">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <strong>凭据体检（.env 只读）</strong>
          <span class="pill ${credCls}">${esc(st.text)}</span>
        </div>
        <div class="muted">请在项目根目录 <code>.env</code> 文件中配置 <code>${esc(ch.envKey)}</code>（系统仅读取并脱敏展示，绝不写入数据库）。</div>
        <div class="row">
          <button class="btn sm" data-action="copy-text" data-text="${esc(ch.envKey)}=">复制变量名</button>
          ${platform === 'juejin' ? '<button id="drawer-sync-taxonomy" class="btn sm" data-action="sync-taxonomy">立即刷新掘金白名单</button>' : ''}
        </div>
        ${platform === 'juejin' && s.paths?.taxonomyMigratedFrom ? `<div class="muted" style="color:#92400e;">提示：检测到旧仓库白名单路径已失效，已自动回退到当前仓库，建议点击「运行环境与诊断」保存固化。</div>` : ''}
      </div>`;
  } else if (ch.id === 'wechat') {
    credHtml = `
      <div class="cred-box ${credCls}">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <strong>本地技能脚本状态</strong>
          <span class="pill ${credCls}">${esc(st.text)}</span>
        </div>
        <div class="muted">调用本地已安装的 <code>baoyu-post-to-wechat</code>（不内置上游源码）。官方 API 凭据请在技能对应环境文件中配置。</div>
      </div>`;
  } else {
    credHtml = `
      <div class="cred-box">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <strong>合规与接入说明</strong>
          <span class="pill">免配直用</span>
        </div>
        <div class="muted">该平台走「${esc(ch.mode)}」，无需填写账号密码或 Cookie，直接在工作台生成只读发布指南并人工上架即可。</div>
      </div>`;
  }

  let formHtml = '';
  if (platform === 'juejin') {
    formHtml = `
      <div class="field"><label>默认分类</label><input id="dr-jj-cat" value="${esc(d.juejin?.defaultCategory || '')}" placeholder="后端" oninput="markDrawerDirty()" /></div>
      <div class="field"><label>默认标签（逗号分隔，最多 3 个）</label><input id="dr-jj-tags" value="${esc((d.juejin?.defaultTags || []).join(','))}" placeholder="C++,人工智能,后端" oninput="markDrawerDirty()" /></div>`;
  } else if (platform === 'wechat') {
    formHtml = `
      <div class="field">
        <label>推送模式</label>
        <select id="dr-wx-method" onchange="markDrawerDirty()">
          <option value="api" ${(d.wechat?.method || 'api') === 'api' ? 'selected' : ''}>api（官方草稿箱 API，推荐）</option>
          <option value="remote-api" ${d.wechat?.method === 'remote-api' ? 'selected' : ''}>remote-api（SSH 白名单代理）</option>
          <option value="browser" ${d.wechat?.method === 'browser' ? 'selected' : ''}>browser（Chrome 自动化）</option>
        </select>
      </div>
      <div class="field">
        <label>默认排版主题</label>
        <select id="dr-wx-theme" onchange="markDrawerDirty()">
          <option value="default" ${(d.wechat?.theme || 'default') === 'default' ? 'selected' : ''}>default</option>
          <option value="grace" ${d.wechat?.theme === 'grace' ? 'selected' : ''}>grace</option>
          <option value="simple" ${d.wechat?.theme === 'simple' ? 'selected' : ''}>simple</option>
          <option value="modern" ${d.wechat?.theme === 'modern' ? 'selected' : ''}>modern</option>
        </select>
      </div>
      <div class="field"><label>技能目录（留空自动搜索 ~/.claude/skills 等）</label><input id="dr-wx-skill-dir" value="${esc(d.wechat?.skillDir || '')}" placeholder="留空自动检测" oninput="markDrawerDirty()" /></div>
      <details class="subcard">
        <summary style="cursor:pointer;font-weight:600;">低频高级项（外部演练命令名）</summary>
        <div class="field" style="margin-top:8px;"><label>外部命令名（Dry-Run 占位）</label><input id="dr-wx-cmd" value="${esc(d.wechat?.command || '')}" oninput="markDrawerDirty()" /></div>
      </details>`;
  } else if (platform === 'zhihu') {
    formHtml = `
      <div class="field"><label>两跳外链白名单（逗号分隔）</label><input id="dr-zh-allowlist" value="${esc((d.zhihu?.twoHopAllowlist || []).join(','))}" oninput="markDrawerDirty()" /></div>
      <div class="field">
        <label>默认 AI 声明</label>
        <select id="dr-zh-ai" onchange="markDrawerDirty()">
          <option value="none" ${(d.zhihu?.defaultAiDisclosure || 'none') === 'none' ? 'selected' : ''}>无声明 (none)</option>
          <option value="assisted" ${d.zhihu?.defaultAiDisclosure === 'assisted' ? 'selected' : ''}>AI 辅助创作 (assisted)</option>
          <option value="generated" ${d.zhihu?.defaultAiDisclosure === 'generated' ? 'selected' : ''}>AI 生成 (generated)</option>
        </select>
      </div>`;
  } else if (platform === 'csdn') {
    formHtml = `
      <div class="field"><label>默认专栏名</label><input id="dr-csdn-col" value="${esc(d.csdn?.defaultColumn || '')}" placeholder="现代 C++20 后端实战" oninput="markDrawerDirty()" /></div>
      <label class="row muted" style="cursor:pointer;"><input type="checkbox" id="dr-csdn-strip" ${d.csdn?.stripLeadingComments !== false ? 'checked' : ''} onchange="markDrawerDirty()" /> 剥离顶部 <code>&lt;!-- --&gt;</code> 注释</label>
      <label class="row muted" style="cursor:pointer;"><input type="checkbox" id="dr-csdn-toc" ${d.csdn?.enableTocDefault ? 'checked' : ''} onchange="markDrawerDirty()" /> 文首自动插入 <code>@[toc]</code></label>`;
  } else if (platform === 'hexo') {
    formHtml = `
      <div class="field"><label>Hexo 博客仓库目录（仅写 source/_drafts，绝不自动 push）</label><input id="dr-hexo-repo" value="${esc(d.hexo?.hexoRepoDir || '')}" placeholder="本地 Hexo 仓库路径" oninput="markDrawerDirty()" /></div>
      <div class="field"><label>自有博客域名（Canonical Base URL）</label><input id="dr-hexo-base-url" value="${esc(d.hexo?.blogCanonicalBaseUrl || '')}" placeholder="自有博客根域名" oninput="markDrawerDirty()" /></div>
      <div class="field"><label>Permalink 模板</label><input id="dr-hexo-permalink" value="${esc(d.hexo?.permalinkPattern || 'posts/:abbrlink/')}" placeholder="posts/:abbrlink/" oninput="markDrawerDirty()" /></div>`;
  } else if (platform === 'devto') {
    formHtml = `
      <div class="field"><label>默认系列名 (Series)</label><input id="dr-devto-series" value="${esc(d.devto?.defaultSeries || '')}" placeholder="Modern C++20 Backend" oninput="markDrawerDirty()" /></div>
      <div class="field"><label>默认英文标签（最多 4 个）</label><input id="dr-devto-tags" value="${esc((d.devto?.defaultTags || []).join(','))}" placeholder="cpp,backend,opensource" oninput="markDrawerDirty()" /></div>
      <div class="field">
        <label>默认 AI 披露级别</label>
        <select id="dr-devto-ai" onchange="markDrawerDirty()">
          <option value="" ${!(d.devto?.defaultAiDisclosure) ? 'selected' : ''}>不传（留空）</option>
          <option value="no_ai" ${d.devto?.defaultAiDisclosure === 'no_ai' ? 'selected' : ''}>no_ai（纯人工）</option>
          <option value="some_ai" ${d.devto?.defaultAiDisclosure === 'some_ai' ? 'selected' : ''}>some_ai（AI 辅助）</option>
          <option value="fully_autonomous" ${d.devto?.defaultAiDisclosure === 'fully_autonomous' ? 'selected' : ''}>fully_autonomous（全自动生成）</option>
        </select>
      </div>`;
  } else {
    formHtml = `
      <div class="subcard">
        <div style="font-weight:600;margin-bottom:6px;">全局默认联动</div>
        <div class="muted">该平台自动复用「创作者与全局默认」中的默认作者署名（${esc(d.creator?.defaultAuthor || '未设置')}）${ch.group === 'product' ? `与默认商品货币（${esc(d.commerce?.defaultCurrency || 'USD')}）` : ''}。</div>
      </div>`;
  }

  document.getElementById('drawer-body').innerHTML = `${credHtml}${formHtml}`;
  const saveBtn = document.getElementById('drawer-save-btn');
  if (saveBtn) saveBtn.classList.toggle('hidden', !ch.editable);
  document.getElementById('channel-drawer-backdrop')?.classList.remove('hidden');
  document.getElementById('channel-drawer')?.classList.remove('hidden');
  syncStickySaveBar();
}

function closeChannelDrawer(force = false) {
  if (!force && state.drawerDirty) {
    if (!confirm('当前抽屉有未保存修改，确定放弃并关闭吗？')) return;
  }
  state.drawerPlatform = null;
  state.drawerDirty = false;
  document.getElementById('channel-drawer-backdrop')?.classList.add('hidden');
  document.getElementById('channel-drawer')?.classList.add('hidden');
  syncStickySaveBar();
}

async function loadSettings() {
  const data = await api('/api/settings');
  const s = data.settings;
  state.settings = s;
  state.dirtySections.clear();
  state.settingsDirty = false;
  state.editableSources = (s.sources || []).map((x) => ({ ...x }));
  renderSourcesEditor();

  const srcBadge = document.getElementById('settings-nav-badge-sources');
  if (srcBadge) srcBadge.textContent = String(state.editableSources.length);
  const sysBadge = document.getElementById('settings-nav-badge-system');
  if (sysBadge) sysBadge.classList.toggle('hidden', !s.paths?.taxonomyMigratedFrom);

  const elAuthor = document.getElementById('set-creator-author');
  if (elAuthor) elAuthor.value = s.defaults?.creator?.defaultAuthor || '';
  const elSite = document.getElementById('set-creator-site-url');
  if (elSite) elSite.value = s.defaults?.hexo?.blogCanonicalBaseUrl || '';
  const elAi = document.getElementById('set-creator-ai');
  if (elAi) elAi.value = s.defaults?.creator?.defaultAiDisclosure || 'none';
  const elCur = document.getElementById('set-commerce-currency');
  if (elCur) elCur.value = s.defaults?.commerce?.defaultCurrency || 'USD';
  const elBill = document.getElementById('set-commerce-billing');
  if (elBill) elBill.value = s.defaults?.commerce?.defaultBillingType || 'onetime';

  document.getElementById('set-use-isolated-chrome').checked = Boolean(s.paths.useIsolatedChrome);
  state.useIsolatedChrome = Boolean(s.paths.useIsolatedChrome);
  syncIsolatedChromeUi();
  document.getElementById('set-chrome-path').value = s.paths.chromeExecutablePath || '';
  const auto = s.paths.chromeAutoDetected || {};
  document.getElementById('set-chrome-auto-hint').textContent = auto.exists
    ? `自动检测命中（${auto.platform}）：${auto.detectedPath}`
    : '未自动检测到 Chrome，请手动填写路径';
  document.getElementById('set-chrome-profile').value = s.paths.chromeProfileDir || '';
  document.getElementById('set-taxonomy-path').value = s.paths.taxonomyPath || '';
  const taxHint = document.getElementById('set-taxonomy-hint');
  if (taxHint) {
    if (s.paths.taxonomyMigratedFrom) {
      taxHint.textContent = `已自动从失效旧路径（${s.paths.taxonomyMigratedFrom}）回退到当前仓库路径，建议点击「保存环境设置」固化。`;
      taxHint.style.color = '#92400e';
      const pathsDetails = document.getElementById('system-paths-details');
      if (pathsDetails) pathsDetails.open = true;
    } else {
      taxHint.textContent = '';
      taxHint.style.color = '';
    }
  }
  document.getElementById('set-compiled-dir').value = s.paths.compiledDir || '';
  document.getElementById('set-db-path').textContent = s.paths.dbPath || '';

  document.getElementById('set-to-probe').value = s.timeouts.probeMs;
  document.getElementById('set-to-juejin').value = s.timeouts.juejinWriteMs;
  document.getElementById('set-to-ws').value = s.timeouts.wechatsyncMs;
  document.getElementById('set-to-batch').value = s.timeouts.batchDeadlineMs;

  renderChannelsList();
  syncStickySaveBar();
}

function renderSourcesEditor() {
  const el = document.getElementById('settings-sources-list');
  if (state.editableSources.length === 0) {
    el.innerHTML = '<div class="muted">尚未配置任何文章目录，请点右上角「+ 添加目录」。</div>';
    return;
  }
  el.innerHTML = state.editableSources.map((src, idx) => `
    <div class="source-row">
      <input value="${esc(src.name)}" placeholder="显示名称（如：国内宣发）" oninput="state.editableSources[${idx}].name=this.value;markSettingsDirty()" />
      <input value="${esc(src.root)}" placeholder="本地绝对路径" oninput="state.editableSources[${idx}].root=this.value;markSettingsDirty()" />
      <div class="row">
        <button class="btn sm" data-action="check-source" data-idx="${idx}">检测</button>
        <button class="btn sm danger" data-action="remove-source" data-idx="${idx}">删除</button>
      </div>
    </div>
    <div id="src-check-${idx}" class="muted" style="margin:-4px 0 8px 4px;"></div>
  `).join('');
}

function addSourceRow() {
  const used = new Set(state.editableSources.map((s) => String(s.id || '').trim()));
  let n = state.editableSources.length + 1;
  while (used.has(`source-${n}`)) n += 1;
  state.editableSources.push({ id: `source-${n}`, name: `文章目录 ${n}`, root: '', enabled: true });
  markSettingsDirty();
  renderSourcesEditor();
}

function removeSourceRow(idx) {
  state.editableSources.splice(idx, 1);
  markSettingsDirty();
  renderSourcesEditor();
}

async function checkSourceDir(idx) {
  const p = state.editableSources[idx]?.root || '';
  const hint = document.getElementById(`src-check-${idx}`);
  if (!hint) return;
  hint.textContent = '检测中...';
  const res = await api('/api/settings/check-dir', { method: 'POST', body: JSON.stringify({ path: p }) });
  const c = res.check;
  hint.textContent = c.exists
    ? `目录有效，扫描到 ${c.markdownCount} 篇 Markdown 文章`
    : `目录无效：${c.error || '路径不存在'}`;
  hint.style.color = c.exists ? '#166534' : '#991b1b';
}

async function detectChromeNow() {
  const hint = document.getElementById('set-chrome-auto-hint');
  try {
    const res = await api('/api/settings/detect-chrome', { method: 'POST' });
    const d = res.detected || {};
    if (d.exists && d.detectedPath) {
      document.getElementById('set-chrome-path').value = d.detectedPath;
      hint.textContent = `已自动填入：${d.detectedPath}`;
      hint.style.color = '#166534';
      markSettingsDirty();
    } else {
      hint.textContent = '未检测到 Chrome，请手动填写路径';
      hint.style.color = '#991b1b';
    }
  } catch (e) {
    showToast(`检测失败：${e.message}`, 'err');
  }
}

async function syncTaxonomyNow() {
  const btn = document.getElementById('btn-sync-taxonomy');
  const hint = document.getElementById('set-taxonomy-hint');
  if (btn) { btn.disabled = true; btn.textContent = '同步中...'; }
  if (hint) { hint.textContent = '正在拉取掘金分类与标签白名单（约 10~30 秒）...'; hint.style.color = '#2563eb'; }
  try {
    const res = await api('/api/settings/sync-taxonomy', { method: 'POST' });
    const synced = res.synced || {};
    const okMsg = `白名单同步成功：分类 ${synced.categoriesCount ?? 0} 个 / 标签 ${synced.tagsCount ?? 0} 个`;
    if (hint) { hint.textContent = okMsg; hint.style.color = '#166534'; }
    showToast(okMsg, 'ok');
  } catch (e) {
    if (hint) { hint.textContent = `刷新失败：${e.message}`; hint.style.color = '#991b1b'; }
    showToast(`刷新失败：${e.message}`, 'err');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '立即刷新白名单'; }
  }
}

const splitCsvValues = (v) => String(v || '').split(/[、,，\n]+/).map((s) => s.trim()).filter(Boolean);

async function persistSettingsPatch(patch, { msgElId = '', section = '', toastText = '设置已保存并即时生效', reloadArticlesFlag = false } = {}) {
  try {
    const res = await api('/api/settings', { method: 'PUT', body: JSON.stringify(patch) });
    if (res.settings) state.settings = res.settings;
    if (section) state.dirtySections.delete(section);
    if (msgElId) {
      const el = document.getElementById(msgElId);
      if (el) el.textContent = `已保存（${new Date().toLocaleTimeString()}）`;
    }
    showToast(toastText, 'ok');
    await loadPlatforms();
    if (reloadArticlesFlag) await loadArticles();
    await loadSettings();
    return true;
  } catch (e) {
    showToast(`保存失败：${e.message}`, 'err');
    return false;
  }
}

async function saveChannelDrawer() {
  const p = state.drawerPlatform;
  if (!p) return;
  let defaultsPatch = null;
  if (p === 'juejin') {
    defaultsPatch = {
      juejin: {
        defaultCategory: document.getElementById('dr-jj-cat')?.value?.trim() || '',
        defaultTags: splitCsvValues(document.getElementById('dr-jj-tags')?.value),
      },
    };
  } else if (p === 'wechat') {
    defaultsPatch = {
      wechat: {
        method: document.getElementById('dr-wx-method')?.value || 'api',
        theme: document.getElementById('dr-wx-theme')?.value || 'default',
        skillDir: document.getElementById('dr-wx-skill-dir')?.value?.trim() || '',
        command: document.getElementById('dr-wx-cmd')?.value?.trim() || 'baoyu-post-to-wechat',
      },
    };
  } else if (p === 'zhihu') {
    defaultsPatch = {
      zhihu: {
        twoHopAllowlist: splitCsvValues(document.getElementById('dr-zh-allowlist')?.value),
        defaultAiDisclosure: document.getElementById('dr-zh-ai')?.value || 'none',
      },
    };
  } else if (p === 'csdn') {
    defaultsPatch = {
      csdn: {
        defaultColumn: document.getElementById('dr-csdn-col')?.value?.trim() || '',
        stripLeadingComments: Boolean(document.getElementById('dr-csdn-strip')?.checked),
        enableTocDefault: Boolean(document.getElementById('dr-csdn-toc')?.checked),
      },
    };
  } else if (p === 'hexo') {
    defaultsPatch = {
      hexo: {
        hexoRepoDir: document.getElementById('dr-hexo-repo')?.value?.trim() || '',
        blogCanonicalBaseUrl: document.getElementById('dr-hexo-base-url')?.value?.trim() || '',
        permalinkPattern: document.getElementById('dr-hexo-permalink')?.value?.trim() || 'posts/:abbrlink/',
      },
    };
  } else if (p === 'devto') {
    defaultsPatch = {
      devto: {
        defaultSeries: document.getElementById('dr-devto-series')?.value?.trim() || '',
        defaultTags: splitCsvValues(document.getElementById('dr-devto-tags')?.value),
        defaultAiDisclosure: document.getElementById('dr-devto-ai')?.value || '',
      },
    };
  }
  if (!defaultsPatch) {
    closeChannelDrawer(true);
    return;
  }
  const ok = await persistSettingsPatch(
    { defaults: defaultsPatch },
    { toastText: `${PLATFORM_LABELS[p] || p} 配置已保存` }
  );
  if (ok) closeChannelDrawer(true);
}

async function saveCreatorSettings() {
  const siteUrl = document.getElementById('set-creator-site-url')?.value?.trim() || '';
  await persistSettingsPatch(
    {
      defaults: {
        creator: {
          defaultAuthor: document.getElementById('set-creator-author')?.value?.trim() || '',
          defaultAiDisclosure: document.getElementById('set-creator-ai')?.value || 'none',
        },
        commerce: {
          defaultCurrency: document.getElementById('set-commerce-currency')?.value || 'USD',
          defaultBillingType: document.getElementById('set-commerce-billing')?.value || 'onetime',
        },
        hexo: { blogCanonicalBaseUrl: siteUrl },
      },
    },
    { section: 'creator', msgElId: 'creator-save-msg', toastText: '创作者与全局默认已保存' }
  );
}

async function saveSourcesSettings() {
  await persistSettingsPatch(
    { sources: state.editableSources },
    { section: 'sources', msgElId: 'sources-save-msg', toastText: '内容源目录已保存并刷新文章列表', reloadArticlesFlag: true }
  );
}

async function saveSystemSettings() {
  await persistSettingsPatch(
    {
      paths: {
        useIsolatedChrome: Boolean(document.getElementById('set-use-isolated-chrome')?.checked),
        chromeExecutablePath: document.getElementById('set-chrome-path')?.value?.trim() || '',
        chromeProfileDir: document.getElementById('set-chrome-profile')?.value?.trim() || '',
        taxonomyPath: document.getElementById('set-taxonomy-path')?.value?.trim() || '',
        compiledDir: document.getElementById('set-compiled-dir')?.value?.trim() || '',
      },
      timeouts: {
        probeMs: Number(document.getElementById('set-to-probe')?.value),
        juejinWriteMs: Number(document.getElementById('set-to-juejin')?.value),
        wechatsyncMs: Number(document.getElementById('set-to-ws')?.value),
        batchDeadlineMs: Number(document.getElementById('set-to-batch')?.value),
      },
    },
    { section: 'system', msgElId: 'system-save-msg', toastText: '运行环境设置已保存' }
  );
}

async function saveActiveSettings() {
  if (state.drawerPlatform) return saveChannelDrawer();
  if (state.settingsSection === 'creator') return saveCreatorSettings();
  if (state.settingsSection === 'sources') return saveSourcesSettings();
  if (state.settingsSection === 'system') return saveSystemSettings();
}

async function openInIsolatedBrowser(url) {
  try {
    await api('/api/browser/open', { method: 'POST', body: JSON.stringify({ url: url || null }) });
  } catch (e) {
    showToast(`无法启动独立 Chrome：${e.message}`, 'err');
  }
}

function copyText(text, btnEl = null) {
  if (!navigator.clipboard?.writeText) {
    showToast('当前环境不支持剪贴板 API，请手动复制', 'warn');
    return;
  }
  navigator.clipboard.writeText(text).then(
    () => {
      showToast('已复制到剪贴板', 'ok');
      if (btnEl && !btnEl.dataset.copyOrig) {
        btnEl.dataset.copyOrig = btnEl.textContent;
        btnEl.textContent = '已复制 ✓';
        setTimeout(() => {
          btnEl.textContent = btnEl.dataset.copyOrig || '复制';
          delete btnEl.dataset.copyOrig;
        }, 1500);
      }
    },
    () => showToast('复制失败，请检查浏览器剪贴板权限', 'err')
  );
}

document.addEventListener('click', (ev) => {
  const el = ev.target?.closest?.('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  if (action === 'switch-tab') switchTab(el.dataset.tab || 'publish');
  else if (action === 'refresh-articles') withButtonBusy(el, '刷新中...', () => loadArticles());
  else if (action === 'refresh-records') withButtonBusy(el, '刷新中...', () => loadRecords());
  else if (action === 'refresh-logs') withButtonBusy(el, '刷新中...', () => loadAuditLogs());
  else if (action === 'filter-source') {
    state.activeSourceId = el.dataset.sourceId || '';
    renderSourceFilterChips();
    renderArticleList();
  }
  else if (action === 'filter-article-status') {
    state.articleStatusFilter = el.dataset.status || 'all';
    document.querySelectorAll('#article-status-chips .chip').forEach((c) => c.classList.toggle('active', c.dataset.status === state.articleStatusFilter));
    renderArticleList();
  }
  else if (action === 'select-article') selectArticle(el.dataset.sourceKey || '');
  else if (action === 'open-article-preview') openArticlePreviewDrawer();
  else if (action === 'select-platforms-rec') applyQuickPlatformSelection('rec');
  else if (action === 'select-platforms-all') applyQuickPlatformSelection('all');
  else if (action === 'select-platforms-none') applyQuickPlatformSelection('none');
  else if (action === 'jump-platform-settings') {
    ev.preventDefault();
    ev.stopPropagation();
    const plat = el.dataset.platform || '';
    switchTab('settings');
    switchSettingsSection('channels');
    Promise.resolve(state.settings ? null : loadSettings()).then(() => openChannelDrawer(plat));
  }
  else if (action === 'jump-article') {
    switchTab('publish');
    selectArticle(el.dataset.sourceKey || '');
  }
  else if (action === 'set-mode') setWorkMode(el.dataset.mode || 'domestic');
  else if (action === 'run-preview') withButtonBusy(el, '预检中...', () => runPreview());
  else if (action === 'run-push') withButtonBusy(el, '提交中...', () => runPush(false));
  else if (action === 'focus-overrides') focusOverridesSection();
  else if (action === 'open-isolated') openInIsolatedBrowser(el.dataset.url || '');
  else if (action === 'copy-text') copyText(el.dataset.text || '', el);
  else if (action === 'unlock-retry') withButtonBusy(el, '重测中...', () => unlockAndRetry(el.dataset.platform || ''));
  else if (action === 'reconcile-wb') reconcileFromWorkbench(el.dataset.platform || '', el.dataset.resolution || '');
  else if (action === 'devto-scan') doDevtoScanReconcile(el.dataset.sourceKey || '');
  else if (action === 'reconcile-rec') doReconcile(el.dataset.platform || '', el.dataset.sourceKey || '', el.dataset.resolution || '');
  else if (action === 'unbind-rec') doUnbind(el.dataset.platform || '', el.dataset.sourceKey || '');
  else if (action === 'hexo-export') withButtonBusy(el, '导出中...', () => exportHexoFromWorkbench());
  else if (action === 'devto-backfill') withButtonBusy(el, '回填中...', () => backfillDevtoFromWorkbench());
  else if (action === 'copypack-build') withButtonBusy(el, '生成中...', () => loadCopyPackFromWorkbench());
  else if (action === 'register-url') registerExternalUrlFromCopyPack(el.dataset.platform || '');
  else if (action === 'add-source') addSourceRow();
  else if (action === 'remove-source') removeSourceRow(Number(el.dataset.idx));
  else if (action === 'check-source') checkSourceDir(Number(el.dataset.idx));
  else if (action === 'detect-chrome') detectChromeNow();
  else if (action === 'sync-taxonomy') syncTaxonomyNow();
  else if (action === 'switch-settings-sec') switchSettingsSection(el.dataset.sec || 'channels');
  else if (action === 'filter-channel-group') {
    state.channelGroupFilter = el.dataset.group || 'all';
    document.querySelectorAll('#channel-group-chips .chip').forEach((c) => c.classList.toggle('active', c.dataset.group === state.channelGroupFilter));
    renderChannelsList();
  }
  else if (action === 'open-channel-drawer') openChannelDrawer(el.dataset.platform || '');
  else if (action === 'close-drawer') closeChannelDrawer(false);
  else if (action === 'save-channel-drawer') withButtonBusy(el, '保存中...', () => saveChannelDrawer());
  else if (action === 'save-creator-settings') withButtonBusy(el, '保存中...', () => saveCreatorSettings());
  else if (action === 'save-sources-settings') withButtonBusy(el, '保存中...', () => saveSourcesSettings());
  else if (action === 'save-system-settings') withButtonBusy(el, '保存中...', () => saveSystemSettings());
  else if (action === 'save-active-settings') withButtonBusy(el, '保存中...', () => saveActiveSettings());
  else if (action === 'copy-db-path') copyText(document.getElementById('set-db-path')?.textContent || '', el);
  else if (action === 'discard-settings') discardSettings();
  else if (action === 'listing-kit-preview') withButtonBusy(el, '生成中...', () => runScopedListingKitPreview(el.dataset.scope || 'video-social'));
  else if (action === 'copy-listing-guide') {
    const guide = listingKitGuideCache.get(el.dataset.platform || '') || '';
    if (guide) copyText(guide, el);
  }
  else if (action === 'preview-official-api') withButtonBusy(el, '预检中...', () => runYoutubeOfficialPreview());
  else if (action === 'preview-product-api') withButtonBusy(el, '预检中...', () => runProductOfficialPreview());
  else if (action === 'mark-manual-quick') withButtonBusy(el, '登记中...', () => quickMarkManualRecord(el.dataset.platform || '', el.dataset.titleId || ''));
  else if (action === 'mark-manual-product-api') withButtonBusy(el, '登记中...', () => markCurrentProductApiRecord());
  else if (action === 'mark-listing-kit-record') withButtonBusy(el, '登记中...', () => markManualRecord({ platform: el.dataset.platform || '', title: el.dataset.title || '', sourceKey: el.dataset.sourceKey || '' }));
  else if (action === 'submit-manual-record') withButtonBusy(el, '写入中...', () => submitManualRecordForm());
});

let listingKitPlatformsCache = null;
const listingKitGuideCache = new Map();

function syncProductApiForm() {
  const platform = document.getElementById('prod-api-platform')?.value || 'creem';
  for (const p of ['creem', 'gumroad', 'leanpub']) {
    document.getElementById(`prod-form-${p}`)?.classList.toggle('hidden', p !== platform);
  }
}

async function loadHubView(scope) {
  const isVideo = scope === 'video-social';
  const selectId = isVideo ? 'vs-article-select' : 'prod-article-select';
  const containerId = isVideo ? 'vs-platform-list' : 'prod-platform-list';
  const allowedIds = isVideo ? VIDEO_SOCIAL_KIT_IDS : PRODUCT_KIT_IDS;
  const cbClass = isVideo ? 'vs-plat-cb' : 'prod-plat-cb';

  if (!isVideo) syncProductApiForm();

  const select = document.getElementById(selectId);
  if (select) {
    const prev = select.value;
    select.innerHTML =
      '<option value="">不绑定文章（手动填写下方标题与摘要）</option>' +
      (state.articles || [])
        .map((a) => `<option value="${esc(a.sourceKey)}">${esc(a.title || a.fileName || a.sourceKey)}</option>`)
        .join('');
    if (prev) select.value = prev;
  }
  const container = document.getElementById(containerId);
  if (!container) return;
  try {
    if (!listingKitPlatformsCache) {
      const res = await api('/api/listing-kit/platforms');
      listingKitPlatformsCache = res.platforms || [];
    }
    const subset = listingKitPlatformsCache.filter((p) => allowedIds.includes(p.id));
    container.innerHTML = subset
      .map(
        (p) =>
          `<label class="pill" style="cursor:pointer;display:inline-flex;align-items:center;gap:4px;">` +
          `<input type="checkbox" class="${cbClass}" value="${esc(p.id)}" checked />` +
          `<span>${esc(p.label)} (${esc(p.region === 'overseas' ? '海外' : '国内')})</span>` +
          `</label>`
      )
      .join('');
  } catch (e) {
    showToast(`加载上架包平台失败：${e.message}`, 'err');
  }
}

async function runScopedListingKitPreview(scope) {
  const isVideo = scope === 'video-social';
  const sourceKey = document.getElementById(isVideo ? 'vs-article-select' : 'prod-article-select')?.value || null;
  const title = document.getElementById(isVideo ? 'vs-title' : 'prod-title')?.value?.trim() || '';
  const summary = document.getElementById(isVideo ? 'vs-summary' : 'prod-summary')?.value?.trim() || '';
  const filePath = isVideo ? '' : (document.getElementById('prod-file-path')?.value?.trim() || '');
  const cbSelector = isVideo ? '.vs-plat-cb:checked' : '.prod-plat-cb:checked';
  const platforms = Array.from(document.querySelectorAll(cbSelector)).map((el) => el.value);
  const statusEl = document.getElementById(isVideo ? 'vs-status-msg' : 'prod-status-msg');
  const outEl = document.getElementById(isVideo ? 'vs-preview-output' : 'prod-preview-output');

  if (platforms.length === 0) {
    showToast('请至少选择一个目标人工上架平台', 'warn');
    return;
  }
  if (statusEl) statusEl.textContent = '生成只读预览中...';
  try {
    const overrides = {};
    if (title) overrides.title = title;
    if (summary) overrides.summary = summary;
    if (filePath) overrides.files = [filePath];
    const res = await api('/api/listing-kit/preview', {
      method: 'POST',
      body: JSON.stringify({ sourceKey, platforms, overrides }),
    });
    const bundle = res.result || {};
    for (const k of bundle.kits || []) {
      listingKitGuideCache.set(k.platform, k.guide_md || '');
    }
    if (statusEl) statusEl.textContent = `已生成 ${bundle.count || 0} 个平台只读上架包（Dry-Run，未写入磁盘）`;
    if (outEl) {
      outEl.innerHTML = (bundle.kits || [])
        .map(
          (k) =>
            `<div class="subcard">` +
            `<div class="section-title">` +
            `<span>${esc(k.label)} <code>${esc(k.platform)}</code> <span class="pill ok">${esc(k.delivery_mode)}</span></span>` +
            `<div class="row">` +
            `<button class="btn sm" data-action="copy-listing-guide" data-platform="${esc(k.platform)}">复制上架指南</button>` +
            `<button class="btn sm primary" data-action="mark-listing-kit-record" data-platform="${esc(k.platform)}" data-title="${esc(title || k.title || k.label)}" data-source-key="${esc(sourceKey || '')}">登记到台账</button>` +
            `</div>` +
            `</div>` +
            `<div class="muted" style="margin-bottom:6px;">${esc(k.compliance_note || '')}</div>` +
            `<pre style="white-space:pre-wrap;font-size:12px;margin:0;max-height:240px;overflow:auto;">${esc(k.guide_md)}</pre>` +
            `</div>`
        )
        .join('');
    }
    showToast(`已生成 ${bundle.count || 0} 份只读上架包`, 'ok');
  } catch (e) {
    if (statusEl) statusEl.textContent = `拦截/失败：${e.message}`;
    showToast(`生成失败：${e.message}`, 'err');
  }
}

async function runOfficialApiPreview(platform, payload, outEl) {
  if (!outEl) return;
  outEl.classList.remove('hidden');
  outEl.textContent = '正在执行官方 API 骨架 Dry-Run 预检...';
  try {
    const res = await api('/api/official-adapters/preview', {
      method: 'POST',
      body: JSON.stringify({ platform, payload }),
    });
    outEl.textContent = JSON.stringify(res.result, null, 2);
    showToast(`${PLATFORM_LABELS[platform] || platform} 官方 API 预检通过（仅 Dry-Run）`, 'ok');
  } catch (e) {
    outEl.textContent = `预检拦截：${e.message}`;
    showToast(`${PLATFORM_LABELS[platform] || platform} 预检拦截：${e.message}`, 'err');
  }
}

async function runYoutubeOfficialPreview() {
  const title = document.getElementById('yt-title')?.value?.trim() || '';
  const description = document.getElementById('yt-desc')?.value?.trim() || '';
  const fileBytes = Number(document.getElementById('yt-bytes')?.value || 0);
  const tags = (document.getElementById('yt-tags')?.value || '').split(/[,，]/).map((s) => s.trim()).filter(Boolean);
  const outEl = document.getElementById('yt-preview-out');
  await runOfficialApiPreview('youtube', { title, description, fileBytes, tags }, outEl);
}

async function runProductOfficialPreview() {
  const platform = document.getElementById('prod-api-platform')?.value || 'creem';
  const outEl = document.getElementById('prod-api-preview-out');
  let payload = {};
  if (platform === 'creem') {
    const fileName = document.getElementById('creem-filename')?.value?.trim() || '';
    const content = document.getElementById('creem-content')?.value?.trim() || '';
    payload = {
      product: {
        name: document.getElementById('creem-name')?.value?.trim() || '',
        productType: document.getElementById('creem-type')?.value || 'file',
      },
      files: fileName ? [{ filename: fileName, content: content || 'dry-run-placeholder' }] : [],
    };
  } else if (platform === 'gumroad') {
    const existingFileIds = (document.getElementById('gr-existing-files')?.value || '')
      .split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    payload = {
      productId: document.getElementById('gr-product-id')?.value?.trim() || '',
      filename: document.getElementById('gr-filename')?.value?.trim() || '',
      existingFileIds,
    };
  } else if (platform === 'leanpub') {
    payload = {
      slug: document.getElementById('lp-slug')?.value?.trim() || '',
      action: document.getElementById('lp-action')?.value || 'preview',
      hasPaidAuthorPlan: Boolean(document.getElementById('lp-paid-plan')?.checked),
    };
  }
  await runOfficialApiPreview(platform, payload, outEl);
}

async function markManualRecord({ platform, sourceKey = '', title = '', url = '', state: recState = 'PUBLISHED' }) {
  if (!platform) return showToast('缺少平台标识', 'warn');
  const finalTitle = String(title || '').trim() || `${PLATFORM_LABELS[platform] || platform} 手动发版`;
  try {
    await api('/api/records/mark-manual', {
      method: 'POST',
      body: JSON.stringify({ platform, sourceKey: sourceKey || undefined, title: finalTitle, url: url || undefined, state: recState }),
    });
    showToast(`已登记到发版台账：${PLATFORM_LABELS[platform] || platform}`, 'ok');
    if (!document.getElementById('view-records')?.classList.contains('hidden')) {
      await loadRecords();
    }
  } catch (e) {
    showToast(`登记台账失败：${e.message}`, 'err');
  }
}

async function quickMarkManualRecord(platform, titleInputId) {
  const title = document.getElementById(titleInputId)?.value?.trim() || '';
  await markManualRecord({ platform, title });
}

async function markCurrentProductApiRecord() {
  const platform = document.getElementById('prod-api-platform')?.value || 'creem';
  let title = '';
  if (platform === 'creem') title = document.getElementById('creem-name')?.value?.trim() || '';
  else if (platform === 'gumroad') title = document.getElementById('gr-filename')?.value?.trim() || document.getElementById('gr-product-id')?.value?.trim() || '';
  else if (platform === 'leanpub') title = document.getElementById('lp-slug')?.value?.trim() || '';
  await markManualRecord({ platform, title });
}

async function submitManualRecordForm() {
  const platform = document.getElementById('mr-platform')?.value || '';
  const recState = document.getElementById('mr-state')?.value || 'PUBLISHED';
  const title = document.getElementById('mr-title')?.value?.trim() || '';
  const url = document.getElementById('mr-url')?.value?.trim() || '';
  if (!title) return showToast('请先填写标题 / 产物名', 'warn');
  await markManualRecord({ platform, title, url, state: recState });
  const titleEl = document.getElementById('mr-title');
  const urlEl = document.getElementById('mr-url');
  if (titleEl) titleEl.value = '';
  if (urlEl) urlEl.value = '';
  await loadRecords();
}

document.addEventListener('keydown', (ev) => {
  const tag = String(ev.target?.tagName || '').toLowerCase();
  const inInput = tag === 'input' || tag === 'textarea' || tag === 'select';
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'k') {
    ev.preventDefault();
    switchTab('publish');
    const search = document.getElementById('search-input');
    if (search) {
      search.focus();
      search.select();
    }
    return;
  }
  if (!inInput && ev.key === '/' && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
    const search = document.getElementById('search-input');
    if (search && !document.getElementById('view-publish')?.classList.contains('hidden')) {
      ev.preventDefault();
      search.focus();
      search.select();
    }
    return;
  }
  if (ev.key === 'Escape' && state.drawerPlatform) {
    ev.preventDefault();
    closeChannelDrawer(false);
    return;
  }
  if (ev.key === 'Escape' && document.activeElement?.id === 'search-input') {
    const search = document.getElementById('search-input');
    if (search.value) {
      search.value = '';
      renderArticleList();
    }
    search.blur();
    return;
  }
  const publishVisible = !document.getElementById('view-publish')?.classList.contains('hidden');
  if (publishVisible && !inInput && !state.drawerPlatform && (ev.key === 'ArrowDown' || ev.key === 'ArrowUp')) {
    const list = state.filteredArticles || [];
    if (list.length > 0) {
      ev.preventDefault();
      const idx = list.findIndex((a) => a.sourceKey === state.selectedKey);
      const nextIdx = ev.key === 'ArrowDown'
        ? (idx < 0 ? 0 : Math.min(list.length - 1, idx + 1))
        : (idx <= 0 ? 0 : idx - 1);
      if (list[nextIdx] && list[nextIdx].sourceKey !== state.selectedKey) {
        selectArticle(list[nextIdx].sourceKey);
      }
    }
    return;
  }
  if (publishVisible && (ev.ctrlKey || ev.metaKey) && ev.key === 'Enter' && state.selectedKey) {
    ev.preventDefault();
    if (state.wbStage === 'preview_ok') runPush(false);
    else runPreview();
    return;
  }
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 's') {
    const settingsVisible = !document.getElementById('view-settings')?.classList.contains('hidden');
    if (settingsVisible && (state.drawerPlatform || state.settingsDirty)) {
      ev.preventDefault();
      saveActiveSettings();
    }
  }
});

async function initApp() {
  try {
    const res = await api('/api/settings');
    state.settings = res.settings;
    state.useIsolatedChrome = Boolean(res.settings?.paths?.useIsolatedChrome);
    syncIsolatedChromeUi();
  } catch {
    // ignore
  }
  await loadPlatforms();
  await loadArticles();
}

initApp();
