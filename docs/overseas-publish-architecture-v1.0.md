# auto-publish 海外平台自动化与半自动分发架构设计（v1.0）

> **文档说明**：本方案基于 `auto-publish` 现有 `v1.1` 底座（`node:sqlite` WAL 统一存储、实体主键 `(platform, source_key)`、只读 `MetadataResolver`、`PublishService`、Studio WebUI 设置页与 `ActionableDiagnosis`），规划海外技术内容分发通道的接入架构。
> **核心策略**：**「自有博客 Canonical 确权 + Dev.to 官方 API 全自动草稿 + Medium / Reddit / Show HN 半自动合规发布包」**，零架构重构、严守各平台反自动化与合规红线。

---

## 1. 海外平台官方 API 边界与接入裁决（截至 2026-12 实查）

| 平台 | 官方写/草稿 API 边界 | 接入形态 | 架构定位与硬边界 |
| --- | --- | --- | --- |
| **自有技术博客**（`voidvec.github.io` / `blog.c0ding.cc`） | 本地静态站仓库（Git / SSG） | **Canonical 源站导出器** | 海外 SEO 权重回收基石：先导出至本地博客仓库并生成永久 `canonical_url`；**默认只写本地目标文件，不自动 `git push`**，由作者确认后推送上线。 |
| **Dev.to**（Forem API v1） | **官方公开、免费、原生支持草稿**（`POST/PUT dev.to/api/articles`，`published: false`） | **P0 全自动草稿驱动（`packages/devto`）** | 使用官方 `api-key` Header（`DEVTO_API_KEY`），零浏览器依赖、零逆向；支持 `canonical_url`、`series` 与最多 4 个标签；默认强制仅存草稿。 |
| **Medium** | **官方 API 已关闭新集成**（仓库已于 2023-03 归档，停止发放新 Integration Token） | **P1 半自动发布包（Story Importer）** | 严禁做浏览器逆向写草稿。合规最优路径：携带自有博客已上线的 `canonical_url`，通过 Medium 官方 Story Importer（`medium.com/p/import`）一键导入并自动绑定 Canonical。 |
| **Reddit**（`r/cpp` / `r/programming`） | 无原生草稿 API，社区强反推广自动化 | **P1 半自动合规发布包（CopyPack）** | 严禁脚本自动发帖。在 Studio 内完成标题/正文合规预检、一键复制 Markdown 与一键打开目标 Subreddit 发帖页，人工提交。 |
| **Hacker News**（Show HN） | **无公开写 API**，强反机器人风控 | **P1 半自动合规发布包（CopyPack）** | 强制校验标题 `<= 80` 字符（`Show HN: ` 前缀）、校验开源仓库/演示链接、自动生成首条作者评论（Author Top Comment）草稿供人工提交。 |
| **Hashnode** | GraphQL API 存在，但 **2026-09 起部分核心能力引入 Pro 付费门槛**，旧 `presignedPost` 图床已下线 | **P2 按需可选（`packages/hashnode`）** | 仅在账号具备 Pro 计划且有明确需求时，按同一 `DraftDriver` 契约接入 `createDraft`/`updateDraft`（`presignedPut` 新图床）。 |
| **Substack** | **无官方公开发文/草稿 API** | **暂不自动化** | 2026 年公开 Developer API 仅覆盖资料查询，不做逆向。 |

---

## 2. 整体架构：零重构融入现有 `auto-publish` 体系

```mermaid
flowchart TB
  subgraph Upstream["上游内容源（只读挂载）"]
    U1["国内宣发目录 (zh)"]
    U2["海外英文宣发目录 (en)\n(*_devto.md / *_en.md / *_reddit.md / *_hn.md)"]
  end

  subgraph Core["现有共享核心（增量扩展，零破坏性变更）"]
    META["MetadataResolver\n+ canonicalUrl / series / language / slug"]
    POL["PolicyGate\n+ policies/devto.json\n+ policies/overseas-community.json"]
    SVC["PublishService (packages/studio)"]
    DB[("node:sqlite (WAL)\n同一份 publish_records / overrides / locks / settings")]
  end

  subgraph OverseasAuto["海外自动草稿通道"]
    BLOG["Blog Canonical Exporter\n(导出到本地博客目录，生成 canonical_url)"]
    DEVTO["packages/devto\n(Forem REST API v1，默认 published:false)"]
  end

  subgraph OverseasSemi["海外半自动发布包 (CopyPack)"]
    MED["Medium Story Importer 包"]
    RED["Reddit r/cpp 合规发布包"]
    HN["Show HN 标题 + 首评包"]
  end

  U1 & U2 -->|realpath 只读扫描| SVC
  SVC --> META --> POL
  SVC <--> DB
  SVC --> BLOG
  BLOG -.回填 canonical_url.-> DEVTO & MED
  SVC --> DEVTO
  SVC --> MED & RED & HN
```

### 与现有底座的复用边界
- **存储 100% 复用**：无需建新库，继续复用 `~/.auto-publish/auto-publish.db` 的 6 张表（`publish_records` 主键 `(platform, source_key)` 天然支持 `devto` / `blog` / `medium` / `reddit` / `hn`）。
- **状态机与安全门禁 100% 复用**：`previewHashes` 二次确认、平台内 `Semaphore(1)` 串行、`platform_locks` 持久化锁定、`ActionableDiagnosis` 中文操作指引和脱敏 `audit_logs` 全部开箱即用。
- **双入口同源 100% 复用**：Phase 2 WebUI 与 Phase 3 `stdio` MCP 共享同一套 `PublishService`，海外记录与国内记录在同一张「发版记录」表中统一管理。

---

## 3. 核心机制一：`MetadataResolver` 海外增量字段（只读原稿）

继续坚持**绝不修改原始 `.md` 文件**原则，在 `packages/publisher-core/src/utils/content.mjs` 中向后兼容地新增 4 个可选解析字段（同样支持 `运行时覆盖 > YAML Frontmatter > 顶部 <!-- --> 注释头`）：

| 字段 | 支持的源键名 | 用途 |
| --- | --- | --- |
| `canonicalUrl` | `canonical_url` / `canonical` / `原文链接` | Dev.to API `canonical_url` 与 Medium Story Importer 源地址；若原稿未写且配置了博客 `canonicalBaseUrl` + `slug`，在编译期自动拼装 |
| `series` | `series` / `系列` | Dev.to 连载系列名（如 `Modern C++20 with Drogon`） |
| `language` | `language` / `lang` / `语言` | `en` 或 `zh`；未显式声明时根据正文 ASCII/CJK 字符占比自动推断，确保英文稿自动切换英文规则集、不误触中文导流/极限词正则 |
| `slug` | `slug` / `url_slug` | 生成自有博客目标文件名与标准 `canonical_url`（未提供时由英文标题安全转 kebab-case） |

---

## 4. 核心机制二：`packages/devto` 全自动草稿适配器（P0）

### 4.1 官方 REST API 契约（Forem API v1）

- **鉴权方式**：环境变量 `DEVTO_API_KEY`（写入 `.env`，`studio_settings` 仅返回脱敏预览 `ab***yz`，绝不回显明文），请求头携带 `api-key: <DEVTO_API_KEY>`、`Accept: application/vnd.forem.api-v1+json`、`Content-Type: application/json`。
- **核心端点**：
  1. **健康探针 (`probeHealth`)**：`GET dev.to/api/users/me`（超时 `5,000 ms`），返回当前登录用户名 `username`，用于拼装草稿编辑页直达链接。
  2. **创建草稿 (`create_draft`)**：`POST dev.to/api/articles`，Payload 示例：
     ```json
     {
       "article": {
         "title": "4 Subtle C++20 Async Pitfalls in Drogon",
         "published": false,
         "body_markdown": "...",
         "tags": ["cpp", "drogon", "backend", "coroutines"],
         "series": "Modern C++20 with Drogon",
         "canonical_url": "<blogCanonicalBaseUrl>/<slug>/",
         "description": "..."
       }
     }
     ```
  3. **幂等更新草稿 (`update_draft`)**：当 `publish_records` 已存在 `(platform='devto', source_key)` 且保存了 `draft_id` 时，改原稿后再推自动走 `PUT dev.to/api/articles/{draft_id}`，**绝不新建重复草稿**。
  4. **草稿直达链接 (`draft_url`)**：优先使用 API 返回的文章链接拼接 `/edit`（兜底 `dev.to/dashboard`），WebUI「发版记录」一键打开人工终审并手动点 Publish。
- **公开发布硬门禁**：适配器内默认写死 `published: false`，仅当显式传入 `mode: 'publish'` 且 `confirmPublish: true` 且已有 `draft_id` 时才允许切为 `true`。

### 4.2 `policies/devto.json` 专属合规与标签规范化

Dev.to 官方对标签有严格语法限制（**最多 4 个、仅允许小写英文字母与数字 `^[a-z0-9]+$`，不能含空格、短横线或 `+` 号**）。为避免 C++ 技术文章反复被拒，设计两步处理（仅作用于内存编译产物，不改原稿）：

1. **安全别名映射表（输出 `WARN` 告知用户）**：
   - `C++` / `C++17` / `C++20` → `cpp`
   - `Node.js` → `nodejs`
   - `CI/CD` → `cicd`
   - `OAuth2` / `OAuth 2.0` → `oauth2`
   - 其它标签自动转小写并去除空格/连字符（如 `Web Development` → `webdev`）。
2. **Fail-closed 校验（输出 `ERROR` 阻断）**：
   - 映射后若仍含非 `[a-z0-9]` 字符、或去重后标签数超过 `4` 个（注释头提取时可按上限临时截断并告警；显式 Frontmatter 超限则报错提醒）、或 `canonical_url` 非合法 HTTPS 链接，预检阶段直接阻断并给出 `ActionableDiagnosis` 修复建议。
3. **Frontmatter 冲突防护**：Forem API 规定“若 `body_markdown` 内含 YAML Frontmatter，会覆盖 JSON Payload 中的同名字段”。因此 `packages/devto` 发送前**强制剥离 `body_markdown` 顶部的 YAML Frontmatter 与 `<!-- ... -->` 注释头**，确保所有元信息唯一由经过预检的 Payload 控制。

### 4.3 超时、错误分类与熔断策略

| 场景 | 超时 / HTTP 状态 | Exit Code | 平台锁与账本动作 | `ActionableDiagnosis` 友好提示 |
| --- | --- | --- | --- | --- |
| 健康探针 | `5,000 ms` | `2` / `1` | 不写草稿记录 | 提示检查 `.env` 中 `DEVTO_API_KEY` 或网络连通性 |
| API Key 无效 / 撤销 | `401` / `403` | `2` (`DEVTO_AUTH_FAILED`) | **立即写 `platform_locks = LOCKED`** | 提示去 Dev.to Settings → Extensions 重新生成 API Key 并更新 `.env`，附「已更新，重测并继续」按钮 |
| 频率限制 | `429` | `4` (`RATE_LIMITED`) | 按 `Retry-After` 最多退避重试 3 次，不锁平台 | 提示稍等 1 分钟后重推 |
| 服务端错误或超时 | `5xx` 或 `> 15,000 ms` | `5` (`DEVTO_5XX_RECONCILE`) | **严禁自动重试**，写 `PENDING_RECONCILE` | 提示点击「打开 Dev.to Dashboard」核对是否已生成草稿，再点标草稿或解锁重推 |
| 标签/字段不合法 | `422` 或预检失败 | `3` (`POLICY_BLOCKED`) | 不锁平台 | 列出具体不合规标签与映射建议，WebUI 直接临时覆写 |

---

## 5. 核心机制三：自有博客 Canonical 闭环与半自动发布包（P1）

### 5.1 自有博客 Canonical 源站导出器（`blog-exporter`）

- **配置项（纳入 WebUI「设置」页）**：
  - `blogRepoPostsDir`：本地静态博客文章目录（如 `D:/work/development/Repos/blog/content/posts`，经过 `realpath` 沙箱校验）；
  - `blogCanonicalBaseUrl`：博客文章 URL 前缀（如 `blog.c0ding.cc/posts/` 对应的 HTTPS 地址）。
- **工作流（安全、可控、不自动强推 Git）**：
  1. 在 Studio 选中英文/中文定稿，点击「导出到博客目录」→ 按博客 SSG Frontmatter 模板在 `blogRepoPostsDir` 写入 `<slug>.md`（**不修改原始宣发稿**）；
  2. 自动算出目标 `canonical_url = "${blogCanonicalBaseUrl}/${slug}/"`，写入 SQLite `article_overrides`（绑定 `source_key`），后续推 Dev.to 或生成 Medium 导入包时自动带入；
  3. 界面提示 `git status` 检查命令，由作者确认预览无误后手动推送博客上线，再启动外部平台分发。

### 5.2 半自动合规发布包（CopyPack：Medium / Reddit / Show HN）

对于无官方写 API 或严禁自动化的 3 个高价值海外阵地，Studio 不做脆弱的浏览器自动化，而是提供标准化的 **「合规预检 + 一键复制发布包 + 人工提交登记」**：

| 平台 | 专属预检规则 | 生成物与一键操作 | 发版记录联动 |
| --- | --- | --- | --- |
| **Medium** | 校验 `canonical_url` 是否已填写且格式合法（缺失时给出友好提醒） | 1. 一键复制 `canonical_url`；2. 一键打开 `medium.com/p/import`（Story Importer）；3. 备选一键复制剥离注释后的干净 Markdown | 点击「标记已导入草稿」记录到 `publish_records`，支持填入 Medium 草稿链接 |
| **Reddit (`r/cpp`)** | 标题 `<= 300` 字符；拦截营销感叹/短链/裸付费链接；检查是否附带可复现代码或开源仓库链接 | 1. 一键复制合规标题；2. 一键复制 Reddit Markdown 正文；3. 一键打开目标 Subreddit 发帖页（附社区规范提醒卡） | 点击「标记已提交」登记到 `publish_records`，防重复发帖 |
| **Hacker News (Show HN)** | **强校验标题 `<= 80` 字符**、自动检查 `Show HN: ` 前缀；校验提交 URL 指向公开仓库/演示页；**自动生成首条作者评论草稿**（说明背景、架构取舍与对比，克制零硬广） | 1. 一键复制 Show HN 标题 + URL；2. 一键复制首条作者评论；3. 一键打开 `news.ycombinator.com/submit` | 点击「标记已提交」登记到 `publish_records` 并记录 HN 帖子链接 |

---

## 6. Studio WebUI 与设置页增量变更

1. **「发布草稿」页**：
   - 平台勾选区分两栏展示：**「国内平台（掘金 / 知乎 / CSDN / 公众号）」** 与 **「海外平台（Dev.to 草稿 / 自有博客导出 / Medium / Reddit / Show HN）」**；
   - 临时元信息微调区增加海外字段：`Canonical URL`、`Series`、`Slug`（依然严格标注「仅本次生效，绝不修改原稿」）；
   - 勾选 Dev.to 走自动推送 + 1s 轮询；勾选 Medium / Reddit / Show HN 时，在结果区直接渲染对应的 **CopyPack 卡片**（带预检结果、一键复制按钮、直达提交页按钮与「标记已登记」按钮）。
2. **「设置」页增量项（存入同一 `studio_settings` 表，即时生效）**：
   - 路径区：新增「自有博客文章目录（`blogRepoPostsDir`）」与「检测目录」按钮；
   - 平台默认区：新增「海外配置」卡片（`blogCanonicalBaseUrl`、`devtoDefaultSeries`、`devtoDefaultTags`、`redditDefaultSubreddit` 默认 `r/cpp`）；
   - 凭据脱敏状态区：新增 `DEVTO_API_KEY`（只显示 `已配置 (ab***yz)` / `未配置`，绝不回显明文）。

---

## 7. 分阶段落地路线与验收门禁

1. **海外 Phase A（P0，`packages/devto` 全自动草稿）**：
   - 扩展 `MetadataResolver`（`canonicalUrl` / `series` / `language` / `slug`）；
   - 新增 `policies/devto.json` 与 `packages/devto`（Forem API v1 探针/创建草稿/幂等更新/标签映射/401 锁平台/5xx 转 `PENDING_RECONCILE`）；
   - 接入 `PublishService`、`packages/cli`（`pub devto`）、WebUI 勾选框与设置页；
   - **验收门禁**：不改英文原稿一键推入 Dev.to 草稿箱（`published: false`），改原稿 1 个字重推验证走 `PUT` 幂等更新不重复建稿；验证 `C++` 自动映射 `cpp`、401 锁定、502 转 `PENDING_RECONCILE` 与全套单测通过。
2. **海外 Phase B（P1，Canonical 闭环 + CopyPack）**：
   - 实现自有博客导出器（只写本地目录 + 自动回填 `canonical_url` 到 `article_overrides`）；
   - 实现 Medium / Reddit / Show HN 合规预检与 CopyPack 生成器及 WebUI 卡片 + 人工登记回写 `publish_records`。
3. **海外 Phase C（P2，按需可选）**：
   - 若后续启用 Hashnode Pro，按同一 `DraftDriver` 契约新增 `packages/hashnode`。
