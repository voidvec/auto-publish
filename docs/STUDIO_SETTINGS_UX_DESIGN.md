# PressKit Studio Settings UI/UX Redesign & Zero-Regression Specification

> **Status**: Approved & Implemented  
> **Target Repo**: `presskit-publish` (Public MIT Repository)  
> **Target Branch**: `feat/studio-v2.2-full-hub-and-bugfixes`

## 1. Design Principles & Commercial Benchmarks

The current Studio Settings page exposes all platform configuration cards in a single vertical stack. As PressKit expands from an article-only tool to a **21-platform full-format publishing hub** (Articles, Video & Social, Books & Digital Products), a flat card wall creates severe cognitive load ("card-sea overload") and forces users to risk global saves when tweaking a single platform.

This redesign applies four proven commercial SaaS UX patterns:

| Benchmark | Adopted Pattern | Design Decision for PressKit Studio |
| :--- | :--- | :--- |
| **Buffer** | Separate **Channels** from **Workspace / Global Defaults** | Elevate all 21 platforms into a compact, scannable **Channels** list instead of expanding 10+ forms on screen. |
| **Stripe / Linear** | **List-to-Drawer (`ContextView`)** + <=4 top-level sections | Clicking **Configure (`配置 ›`)** on any platform opens a focused **460px right-side slide-over drawer** while keeping the channel list visible behind it. |
| **Ghost Admin** | Built-in instant search, avoiding single-page mega-scroll | Add instant keyword + category filtering on the Channels list; isolate each of the 4 settings sections cleanly (no scroll-spy mega-page). |
| **Notion / HubSpot** | **Frequency-based layering & conditional disclosure** | Keep daily/setup-once items upfront; hide Chrome executable/profile inputs when Isolated Mode is off; collapse timeouts and local cache paths under System & Diagnostics. |

## 2. Information Architecture (4 Sections + Channel Drawer)

Left sticky navigation rail (`200px` on desktop, horizontal scrollable pill bar below `960px`) with 4 focused sections:

### Section 1: Channels & Platforms (`channels` — Default Landing View)
- **Toolbar**: Instant search input (matches platform name, ID, or `.env` variable name), segmented filter pills (`全部 (21)` / `文章 (9)` / `视频与社媒 (6)` / `电子书与商品 (6)`), and `仅看待配置` toggle.
- **Compact Table (5 Columns)**: Platform (name + region), Integration Mode, Status (Green/Amber/Gray), Active Defaults Summary, Action (`配置 ›`).
- **Right-Side Slide-Over Drawer (`460px`)**:
  - **Block A — Connection & Credential Health (Read-Only)**: Required `.env` variable name(s), redacted preview if configured, one-click Copy Variable Name button, plus platform-specific quick actions (e.g. Juejin **立即刷新白名单**).
  - **Block B — Platform-Specific Defaults**: Only fields for the selected platform; low-frequency fields collapsed inside `<details>`.
  - **Sticky Drawer Footer**: `取消` + `保存该平台配置` (independent scoped save).

### Section 2: Creator Profile & Global Defaults (`creator`)
Single-column form (`max-width: 680px`):
- **Creator Identity (New Persistent Fields)**: `defaults.creator.defaultAuthor`, Primary Site / Blog Base URL (synced with `defaults.hexo.blogCanonicalBaseUrl`), Cross-platform default AI disclosure (`defaults.creator.defaultAiDisclosure`).
- **Books & Digital Commerce Defaults (New Persistent Fields)**: `defaults.commerce.defaultCurrency` (`USD` / `CNY` / `EUR`), `defaults.commerce.defaultBillingType` (`onetime` / `recurring`).
- Independent `保存全局默认` button.

### Section 3: Content Sources (`sources`)
Dedicated view for local read-only Markdown source directories with inline scan badge, `检测`, `删除`, `+ 添加目录`, and independent `保存源目录` button.

### Section 4: System & Diagnostics (`system`)
- **Isolated Chrome Environment** (Conditional Disclosure on `paths.useIsolatedChrome`): hides Chrome path + Profile dir when off; reveals path + `自动检测 Chrome` + Profile dir when on.
- **Timeouts (`<details>`, collapsed by default)**: `probeMs`, `juejinWriteMs`, `wechatsyncMs`, `batchDeadlineMs`.
- **Local Cache & Ledger Paths (`<details>`, auto-expanded when `taxonomyMigratedFrom` is present)**: `taxonomyPath`, `compiledDir`, `dbPath` (read-only + Copy Path).

## 3. Complete Setting Inventory & Zero-Regression Matrix

Every existing setting key in `GET /api/settings` and `PUT /api/settings` is preserved with 100% backward compatibility; new fields are strictly additive:

| API Key Path | Existing / New | New UI Location | Notes |
| :--- | :--- | :--- | :--- |
| `sources[]` (`id`, `name`, `root`, `enabled`) | Existing | Section 3: Content Sources | Preserves auto-deduplicated IDs & `/api/settings/check-dir` |
| `defaults.juejin.defaultCategory`, `defaultTags` | Existing | Section 1: Juejin Drawer | Includes `/api/settings/sync-taxonomy` trigger |
| `defaults.wechat.method`, `theme`, `skillDir`, `command` | Existing | Section 1: WeChat Drawer | `command` collapsed under Advanced in drawer |
| `defaults.zhihu.twoHopAllowlist`, `defaultAiDisclosure` | Existing | Section 1: Zhihu Drawer | Unchanged persistence |
| `defaults.csdn.defaultColumn`, `stripLeadingComments`, `enableTocDefault` | Existing | Section 1: CSDN Drawer | Unchanged persistence |
| `defaults.hexo.hexoRepoDir`, `blogCanonicalBaseUrl`, `permalinkPattern` | Existing | Section 1: Hexo Drawer | `blogCanonicalBaseUrl` also mirrored in Section 2 |
| `defaults.devto.defaultSeries`, `defaultTags`, `defaultAiDisclosure` | Existing | Section 1: Dev.to Drawer | Unchanged persistence |
| `defaults.creator.defaultAuthor`, `defaultAiDisclosure` | **New** | Section 2: Creator & Defaults | Persisted in SQLite `defaults`; feeds WeChat/Listing Kit fallbacks |
| `defaults.commerce.defaultCurrency`, `defaultBillingType` | **New** | Section 2: Creator & Defaults | Persisted in SQLite `defaults`; feeds Product Hub defaults |
| `credentialsStatus.juejin`, `wechatsync`, `devto` | Existing | Section 1: Channels List + Drawers | Strictly read-only from `.env`, redacted preview only |
| `credentialsStatus.youtube`, `creem`, `gumroad`, `leanpub` | **New** | Section 1: Channels List + Drawers | Strictly read-only from `.env`, zero SQLite storage |
| `paths.useIsolatedChrome`, `chromeExecutablePath`, `chromeProfileDir` | Existing | Section 4: System & Diagnostics | Conditional disclosure on `useIsolatedChrome` |
| `paths.taxonomyPath`, `compiledDir`, `dbPath`, `taxonomyMigratedFrom` | Existing | Section 4: System & Diagnostics + Juejin Drawer | Preserves stale-path auto-fallback & amber hint |
| `timeouts.probeMs`, `juejinWriteMs`, `wechatsyncMs`, `batchDeadlineMs` | Existing | Section 4: System & Diagnostics | Collapsed by default |

## 4. Engineering Review & Risk Mitigations

1. **Scoped Save Isolation**: Every scoped save deep-clones `state.settings`, patches only the active scope, calls `PUT /api/settings`, and refreshes `state.settings` from the server response.
2. **Unsaved Edit Protection**: Tracks `state.drawerDirty` and `state.sectionDirty` independently; `Esc` / backdrop click confirms before discarding dirty drawer edits; `Ctrl/Cmd + S` saves the open drawer or active section.
3. **Zero Secret Persistence & Zero Inline `onclick`**: All credential checks remain read-only against `process.env`; all UI actions use `data-action` event delegation.
4. **Strict Fallback Precedence**: Explicit article frontmatter / per-publish override > platform default > `defaults.creator` / `defaults.commerce` global default > built-in fallback.

## 5. Evidence & Verification Plan

1. `node --check packages/studio/src/public/studio.js` → exit `0`
2. Regression tests in `test/studio-v22-hub-and-fixes.test.mjs`:
   - Scoped patch isolation (`PUT /api/settings` updating `defaults.creator` preserves all untouched keys)
   - New persistent defaults round-trip across `PublishService` restart
   - Read-only `.env` credential detection for YouTube / Creem / Gumroad / Leanpub with redaction & zero SQLite secret persistence
   - UI contract check (`settings-sec-channels`, `settings-sec-creator`, `settings-sec-sources`, `settings-sec-system`, `channel-drawer`, zero inline `onclick`)
3. `npm test` → 100% PASS, `npm run smoke` → exit `0`
