# auto-publish 海外平台自动化与半自动分发架构设计（v1.1 修订版）

> **文档说明**：本版本为 `overseas-publish-architecture-v1.0.md` 的对抗审查修订版（保留 `v1.0` 原稿供对照），已完整合入全部 **6 项 P0 阻断缺陷修复**、**4 项 P1 补强项**、**Hexo 博客（`voidvec.github.io` / `blog.c0ding.cc`）精确契约**，以及 **Phase A（Dev.to）与 Phase B（Hexo 导出 + CopyPack）解耦决策**。
> **核心策略**：**「Hexo 自有博客 Canonical 确权 + Dev.to 官方 API 全自动草稿 + Medium / Reddit / Show HN 半自动合规发布包」**。

---

## 0. v1.0 → v1.1 对抗审查修订总表

| 编号 | 级别 | v1.0 缺陷 | v1.1 修复定稿 |
| --- | --- | --- | --- |
| P0-1 | P0 | Dev.to 幂等 `PUT` 固定传 `published: false`，会误将已公开发布的文章撤回下线 | `PUT` 前强制先 `GET dev.to/api/articles/{id}` 检查远端 `published` 状态；若远端已公开，严禁降级为草稿并阻断提示 |
| P0-2 | P0 | Forem（Liquid）与 Hexo（Nunjucks）均会在 Markdown 前解析 `{{`/`{%`，撞死 C++ `Json::Value({{"status", "ok"}})` | 编译器新增模板语法冲突扫描：对非围栏/行内代码中的 `{{` / `}}` / `{%` 自动用 `{% raw %}...{% endraw %}` 隔离（不改原稿）并输出 `WARN` |
| P0-3 | P0 | Dev.to 官方 API 无图床上传接口，原稿本地图片会全部碎图 | `policies/devto.json` 强制对未托管的相对路径本地图 Fail-closed 阻断，仅放行远程 HTTPS 图床链接 |
| P0-4 | P0 | 全文 ASCII/CJK 占比推断语言会把中文 C++ 文误判为 `en`，绕过国内合规门禁 | **合规规则集严格由目标平台决定**（国内平台永跑中文规则，海外平台永跑英文规则）；语言推断仅用于 UI 分组且仅统计 `prose` 段落 |
| P0-5 | P0 | Hexo 本地导出后立即回填 `canonical_url`，未部署上线前推 Dev.to / Medium 会产生 404 死链 | 推送 Dev.to 或生成 Medium 导入包前，对非空 `canonical_url` 执行 `5s` `HEAD`（回退 `GET`）2xx 活性探针，非 2xx 直接阻断提示 |
| P0-6 | P0 | 博客导出器写盘存在目录重叠自循环、`slug` 路径穿越/覆盖已有稿及手工登记 `draft_url` XSS 风险 | 强校验 `blogRepoDir` 不与任何 `sources` 重叠；`slug` 强制 `^[a-z0-9]+(?:-[a-z0-9]+)*$`；默认写 Hexo `source/_drafts/` 且存在同名文件拒绝静默覆盖；手工登记外链强校验 `https:` 协议 |
| P1-1 | P1 | 未利用 Dev.to `GET /api/articles/me/unpublished` 自动对账，`422 Canonical url taken` 错归策略拦截 | 新增 Dev.to 官方草稿列表对账动作：遇 `5xx`/超时或 `422 canonical taken` 可一键查回远端 `draft_id` 自动绑定 |
| P1-2 | P1 | `previewHash` 与 `canonicalizeArticle` 漏掉海外字段 | 扩展指纹与 `previewHash` 纳入 `canonicalUrl`、`series`、`slug`，修改 Canonical 不会误判跳过更新 |
| P1-3 | P1 | 博客 SSG Frontmatter 与 `_hn.md` 解析契约未定死 | 锁定 **Hexo Frontmatter 规范**（`source/_drafts/<slug>.md`）；定死 `_hn.md` 双段提取正则与降级兜底 |
| P1-4 | P1 | Phase A 与 Phase B 耦合 | **明确解耦**：Phase A（`packages/devto`）允许 `canonical_url` 选填（填了做 200 探针，不填也可直接推草稿），先跑通 Dev.to |

---

## 1. 海外平台官方 API 边界与接入裁决（截至 2026-12 实查）

| 平台 | 官方写/草稿 API 边界 | 接入形态 | 架构定位与硬边界 |
| --- | --- | --- | --- |
| **Dev.to**（Forem API v1） | **官方公开、免费、原生支持草稿**（`POST/PUT dev.to/api/articles`，`GET /api/articles/me/unpublished`） | **Phase A（P0）全自动草稿驱动（`packages/devto`）** | `DEVTO_API_KEY` 鉴权，零浏览器依赖；默认仅存草稿；支持 `canonical_url`（选填）、`series` 与最多 4 标签。 |
| **Hexo 自有博客**（`voidvec.github.io` / `blog.c0ding.cc`） | 本地 Hexo 仓库（`source/_drafts/`） | **Phase B（P1）Canonical 源站导出器** | 默认导出到 `source/_drafts/<slug>.md`（绝不静默覆盖既有文件、绝不自动 `git push`），上线后通过 200 探针确权再回填 Dev.to / Medium。 |
| **Medium** | **官方 API 已关闭新集成**（2023-03 归档，停止发放新 Token） | **Phase B（P1）半自动发布包（Story Importer）** | 校验已上线的 Hexo `canonical_url`（200 活性通过）→ 一键打开 `medium.com/p/import` 导入并自动保留 Canonical，不做浏览器逆向。 |
| **Reddit**（`r/cpp` / `r/programming`） | 无原生草稿 API，强反推广自动化 | **Phase B（P1）半自动合规发布包（CopyPack）** | 标题 `<= 300`、零营销/短链预检、一键复制 Markdown + 打开目标 Subreddit 发帖页，人工提交并登记链接。 |
| **Hacker News**（Show HN） | **无公开写 API**，强反机器人 | **Phase B（P1）半自动合规发布包（CopyPack）** | 强制校验 `Show HN: ` 前缀与 `<= 80` 字符标题、公开仓库/演示 URL、拆出首条作者评论一键复制，人工提交并登记。 |
| **Hashnode** | GraphQL API 自 **2026-09 起部分核心能力引入 Pro 付费门槛** | **Phase C（P2）按需可选** | 仅在开通 Pro 且有需求时接入。 |
| **Substack** | **无官方公开发文/草稿 API** | **暂不自动化** | 仅支持公开资料查询，不做逆向。 |

---

## 2. 整体架构（零重构复用现有 `v1.1` 底座）

```mermaid
flowchart TB
  subgraph Upstream["上游内容源（只读沙箱挂载）"]
    U1["国内中文目录 (zh)"]
    U2["海外英文目录 (en)\n(*_devto.md / *_blog.md / *_medium.md / *_reddit.md / *_hn.md)"]
  end

  subgraph Core["现有共享核心（增量扩展）"]
    META["MetadataResolver\n+ canonicalUrl / series / slug / subreddit / submitUrl"]
    LIQ["TemplateGuard\nLiquid / Nunjucks {{ }} {% %} 防护"]
    POL["PolicyGate（按目标平台强制绑定规则集）\n+ policies/devto.json\n+ policies/overseas-community.json"]
    SVC["PublishService (packages/studio)"]
    DB[("node:sqlite (WAL)\n同一份 6 表：records / overrides / locks / jobs / audit / settings")]
  end

  subgraph PhaseA["海外 Phase A（P0 独立先行）"]
    DEVTO["packages/devto\nGET 状态防降级 + POST/PUT + /me/unpublished 对账"]
  end

  subgraph PhaseB["海外 Phase B（P1 解耦补齐）"]
    HEXO["Hexo Exporter\n写 source/_drafts/<slug>.md (禁重叠/禁静默覆盖)"]
    PROBE["Canonical 200 活性探针 (5s)"]
    PACK["CopyPack 生成器\nMedium / Reddit / Show HN"]
  end

  U1 & U2 -->|realpath 只读扫描| SVC
  SVC --> META --> LIQ --> POL
  SVC <--> DB
  SVC --> DEVTO
  SVC --> HEXO -.人工部署上线.-> PROBE
  PROBE -.已确权 200.-> DEVTO & PACK
  SVC --> PACK
```

---

## 3. 核心底座增量契约（严格只读原稿）

### 3.1 `MetadataResolver` 增量字段
在 `packages/publisher-core/src/utils/content.mjs` 向后兼容新增以下字段（支持 `运行时覆盖 > YAML Frontmatter > 顶部 <!-- --> 注释头`）：
- `canonicalUrl`（`canonical_url` / `canonical` / `原文链接`）
- `series`（`series` / `系列`）
- `slug`（`slug` / `url_slug`）
- `subreddit`（`subreddit`，仅 Reddit 使用）
- `submitUrl`（`submit_url`，仅 Show HN 使用）

**指纹同步升级（P1-2 修复）**：`canonicalizeArticle()` 与 `PublishService.compileForPlatform()` 的 `previewHash` 同步纳入 `canonicalUrl`、`series`、`slug`，确保仅补填 Canonical URL 或修改系列名时仍会正确触发 `update_draft`。

### 3.2 平台绑定规则集（P0-4 修复）
- **严禁使用自动猜测的语言来决定是否跳过国内合规检查**：
  - 推 `juejin` / `zhihu` / `csdn` 时，**永远执行中文合规规则**；
  - 推 `devto` / `medium` / `reddit` / `hn` 时，**执行海外英文合规规则**（拦截中文残留、短链、裸付费链接、禁用营销词）。
- 如需在 UI 展示语言徽章，仅对 `splitMarkdownSegments()` 抽离出的 `prose` 段落统计 CJK 字符占比，彻底排除代码块干扰。

### 3.3 Liquid / Nunjucks 模板语法防护（P0-2 修复）
在 `publisher-core` 新增共享工具 `escapeTemplateBracesForMarkdown(body)`（仅作用于内存编译产物，绝不改原稿）：
- 跳过围栏代码块（` ```cpp ... ``` `），扫描所有正文与行内反引号代码（如 `` `Json::Value({{"status", "ok"}})` ``）；
- 命中未包裹的 `{{`、`}}`、`{%`、`%}` 时，在编译产物中自动用 `{% raw %}...{% endraw %}` 隔离受影响的行内片段，并向预检结果附加一条 `WARN`（`TEMPLATE_BRACES_WRAPPED`），彻底防止 Forem Liquid 与 Hexo Nunjucks 报模板解析错误。

---

## 4. 海外 Phase A：`packages/devto` 详细设计（P0，独立先行）

### 4.1 Forem API v1 协议与安全防线
- **凭据**：`.env` 配置 `DEVTO_API_KEY`；设置页仅展示脱敏状态（`ab***yz`），绝不回显明文。
- **防误下线门禁（P0-1 修复）**：
  1. 新建草稿：`POST dev.to/api/articles`，固定 `published: false`；
  2. 幂等更新已有 `draft_id` 前，**先执行 `GET dev.to/api/articles/{draft_id}`（5s 超时）**：
     - 若远端 `published === true` 且本次未显式传入 `allowUpdatePublished: true`，**立即以 `POLICY_BLOCKED`（`DEVTO_ALREADY_PUBLISHED`）阻断**，绝不发送 `published: false` 误把线上文章撤回；
     - 若远端仍为草稿（`published === false`），安全执行 `PUT dev.to/api/articles/{draft_id}`。
- **剥离冲突 Frontmatter**：发送 `body_markdown` 前强制剥离顶部 YAML Frontmatter 与 `<!-- ... -->` 注释，防止 Forem API 优先读取正文 Frontmatter 导致 Payload 失效。
- **自动对账能力（P1-1 修复）**：提供 `reconcileDevtoDraft(sourceKey, title, canonicalUrl)`，调用官方 `GET dev.to/api/articles/me/unpublished?per_page=30`，按 `canonical_url` 或 `title` 精确匹配远端草稿；当 `5xx`/超时触发 `PENDING_RECONCILE` 或 `422` 报 `Canonical url has already been taken` 时，WebUI 直接提供 **「一键自动对账」** 按钮找回并绑定 `draft_id`。

### 4.2 `policies/devto.json` 校验规则
- **本地图片 Fail-closed（P0-3 修复）**：检测到任何 `isLocal === true` 的图片引用，预检直接阻断（`DEVTO_LOCAL_IMAGE_UNSUPPORTED`），提示先上传至 GitHub / 博客图床改为 HTTPS 链接。
- **Canonical 200 活性探针（P0-5 修复）**：`canonical_url` 为选填；若已填写，必须为合法 `https:` URL 且 `HEAD`（405 时回退 `GET`，超时 `5s`）返回 `2xx`，否则预检阻断并提示「博客尚未部署上线，请先上线或临时清空 Canonical URL」。
- **标签规范化**：内置映射表（`C++`/`C++17`/`C++20` → `cpp`、`Node.js` → `nodejs`、`CI/CD` → `cicd`、`OAuth2` → `oauth2`），自动去重并校验 `<= 4` 个且每个满足 `^[a-z0-9]{1,30}$`。

### 4.3 超时与错误映射（统一入 `ActionableDiagnosis`）
- 健康探针 `GET dev.to/api/users/me`：`5,000 ms`；
- 写草稿 `POST`/`PUT`：`15,000 ms`；
- `401`/`403` → 写 `platform_locks = LOCKED`（`DEVTO_AUTH_FAILED`），提示去 Dev.to Settings → Extensions 重建 Key；
- `429` → 遵守 `Retry-After` 最多退避重试 3 次，不锁平台；
- `5xx` 或超时 → **严禁重试**，写 `PENDING_RECONCILE`（`DEVTO_5XX_RECONCILE`），卡片直接提供 **「一键自动对账」** + **「打开 Dev.to Dashboard」**。

---

## 5. 海外 Phase B：Hexo 导出器与半自动发布包（P1，解耦推进）

### 5.1 Hexo 自有博客导出器（`voidvec.github.io` / `blog.c0ding.cc`）
- **安全约束（P0-6 修复）**：
  1. 配置项 `hexoRepoDir`（Hexo 根目录，如 `D:/work/development/Repos/blog`）与 `blogCanonicalBaseUrl`（如 `blog.c0ding.cc/posts/` 对应的 HTTPS 前缀）；
  2. 保存配置及导出前校验 `realpath(hexoRepoDir)` **严禁与任何 `sources` 只读根目录存在包含或重叠关系**，彻底杜绝自循环；
  3. `slug` 强制匹配 `^[a-z0-9]+(?:-[a-z0-9]+)*$`（拒绝 `..`、斜杠、Windows 保留设备名）；
  4. 默认写入 `source/_drafts/<slug>.md`（安全草稿态，绝不自动 `git push`）；若目标文件已存在，默认返回 `FILE_EXISTS_CONFLICT` 拒绝覆盖，除非用户勾选「允许覆盖同名草稿」。
- **Hexo Frontmatter 标准输出模板**：
  ```yaml
  ---
  title: "<escaped title>"
  date: 2026-12-26 09:00:00
  categories:
    - Backend
  tags:
    - C++20
    - Drogon
  description: "<escaped description>"
  ---
  ```
  正文同步经过 `TemplateGuard`（`{% raw %}` 防护 Nunjucks `{{` 报错），导出后界面展示预览命令（`hexo server --draft`）与发版指引；**仅当博客实际部署上线并通过 200 活性探针后**，才将该 `canonical_url` 标记为「已确权」并用于 Dev.to / Medium。

### 5.2 半自动合规发布包（CopyPack：Medium / Reddit / Show HN）
- **手工登记外链安全红线（P0-6 修复）**：用户在 WebUI 点击「标记已提交 / 已导入」并填入外部 URL 时，后端强校验 `new URL(u).protocol === 'https:'` 且主机名匹配对应平台白名单（`medium.com`、`reddit.com`、`news.ycombinator.com`），彻底封死 `javascript:` XSS。
- **Medium Story Importer 包**：强校验 `canonical_url` 已通过 200 活性探针 → 一键复制 `canonical_url` + 一键打开 `medium.com/p/import` + 备选复制干净 Markdown。
- **Reddit (`r/cpp`) 包**：校验标题 `<= 300` 字符、零短链/裸付费链接/营销感叹词 → 一键复制标题与 Markdown 正文 + 一键打开目标 Subreddit 发帖页。
- **Hacker News (Show HN) 包（P1-3 确定性解析契约）**：
  - 优先按正则 `^##\s+Submit\s+Metadata\b` 与 `^##\s+Author\s+Top\s+Comment\b`（大小写不敏感）拆分两段；
  - 校验最终标题以 `Show HN: ` 开头且精确长度 `<= 80` 字符、`submit_url` 为合法 HTTPS 公开链接；
  - 若上游文件未按两段格式编写，自动降级为「标题 + URL + 全文兜底复制」并给出提示，绝不崩溃。

---

## 6. 分阶段实施路线与验收门禁

1. **海外 Phase A（P0，立刻可落地）**：
   - `publisher-core`：扩展 `MetadataResolver` + `canonicalizeArticle()` + `escapeTemplateBracesForMarkdown()` + `ActionableDiagnosis` 海外错误码；
   - `policies/devto.json` + `packages/devto`（Forem API v1、`GET` 防误下线、`POST`/`PUT`、`/me/unpublished` 自动对账、本地图 Fail-closed、Canonical 200 探针）；
   - 接入 `PublishService`、`pub devto`、WebUI 勾选区与设置页（`DEVTO_API_KEY` 脱敏状态、默认 Series/Tags）。
   - **验收门禁**：单测全覆盖 6 项 P0（含 `Json::Value({{"status", "ok"}})` Liquid 防护、已发布文章拒降级、本地图拦截、404 Canonical 拦截、502 转 `PENDING_RECONCILE` + 自动对账）。
2. **海外 Phase B（P1，紧随其后）**：
   - Hexo `source/_drafts/` 导出器（防目录重叠/防覆盖/Nunjucks 防护）+ Medium/Reddit/Show HN CopyPack 卡片 + HTTPS 白名单手工登记。
3. **海外 Phase C（P2，按需）**：Hashnode Pro 适配器。
