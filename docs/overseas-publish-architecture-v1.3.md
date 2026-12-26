# auto-publish 海外平台自动化与半自动分发架构设计（v1.3 最终施工蓝图）

> **文档说明**：本版本为 `v1.2` 经第二轮红队复核后的**独立完整施工蓝图**（保留 `v1.0`–`v1.2` 供对照，无需翻回旧版查模板或清单）。已彻底闭环更新查态防重复建稿、进程崩溃租约与 `BEGIN IMMEDIATE` 抢占、`{%` / 缩进代码 / Hexo `disableNunjucks` 模板规则、`previewHash` 国内存量零漂移及软 404 防护，可直接按本文档开工 **海外 Phase A**。

---

## 0. v1.2 → v1.3 复核修订总表

| 编号 | 级别 | v1.2 遗留问题 | v1.3 最终定稿 |
| --- | --- | --- | --- |
| B-1 | 阻断 | 更新前查状态失败转 `PENDING_RECONCILE`，且对账 0 匹配允许“解锁重推”可能对已有 `draft_id` 再次 `POST` | 查询阶段尚未写远端，失败直接报**可重试错误**、不改账本状态；更新失败一律按已有 `draft_id` 对账且不清除 `draft_id`；「解锁重推（新建）」仅允许用于无 `draft_id` 的新建失败 |
| B-2 | 阻断 | 进程在 `PUSHING` 途中崩溃会永久卡死后续提交；跨进程先查再插有竞态 | `publish_jobs` 增加 `owner_pid` 与 `lease_expires_at` 租约；通过 SQLite **部分唯一索引 + `BEGIN IMMEDIATE` 事务**抢占，过期僵尸任务自动转 `PENDING_RECONCILE`；连接重置（`ECONNRESET`/`EPIPE`）按超时同等处理 |
| B-3 | 阻断 | 漏掉正文 `{%`；4 空格缩进代码里的 `{{` 在 Forem 报错；`{% embed %}` 在 Hexo 报错 | 正文 `prose` 同时用 `{% raw %}...{% endraw %}` 隔离非白名单的 `{{`/`}}`/`{%`/`%}`；Dev.to 编译期将 4 空格缩进代码转为围栏代码块；Hexo 导出**默认开启 `disableNunjucks: true`** 并将 `{% embed URL %}` 降级为普通链接 |
| S-1 | 重要 | Canonical 探针「路径含 slug 或标题匹配」挡不住不跳转的软 404 | 严格要求 HTTP `2xx` **且**（`<link rel="canonical">` 一致 **或** `<title>` 包含文章标题） |
| S-2 | 重要 | `previewHash` 新增字段可能引发国内存量 `publish_records.content_hash` 漂移 | 明确 Studio 触发 `update_draft` 的依据为 `previewHash`；`canonicalizeArticle()` 与 `previewHash` **均仅在海外字段非空时纳入序列化**，并补双回归测试 |
| S-3 | 完善 | 缺少自包含模板、接入清单、422/404 映射与 Windows 保留名校验 | 全文补齐 Hexo Frontmatter 模板、`_hn.md` 解析契约、Phase A 接入清单、`422`/`404` 映射、Windows 保留设备名黑名单，并更正 Hashnode 日期为 2026-05-13 起需 Pro |

---

## 1. 海外平台官方 API 边界与接入裁决（截至 2026-12 核实）

| 平台 | 官方写/草稿 API 边界 | 接入形态 | 架构定位与硬边界 |
| --- | --- | --- | --- |
| **Dev.to**（Forem API v1） | **官方公开、免费、原生支持草稿**（`POST/PUT dev.to/api/articles`，`GET /api/articles/me/all` 分页查询） | **Phase A（P0）全自动草稿驱动（`packages/devto`）** | `DEVTO_API_KEY` 鉴权，零浏览器依赖；新建默认 `published: false`，更新省略 `published` 字段；`canonical_url` 选填。 |
| **Hexo 自有博客**（`voidvec.github.io` / `blog.c0ding.cc`） | 本地 Hexo 仓库（`source/_drafts/`） | **Phase B（P1）Canonical 源站导出器** | 以 `wx` 标志原子写入 `source/_drafts/<slug>.md`（同时查 `_posts/` 重名、绝不自动 `git push`），默认开 `disableNunjucks: true`。 |
| **Medium** | **官方 API 已关闭新集成**（2023-03 归档，停发新 Token） | **Phase B（P1）半自动发布包（Story Importer）** | 校验已上线 Hexo `canonical_url` → 一键打开 `medium.com/p/import` 导入，不做浏览器逆向。 |
| **Reddit**（`r/cpp` / `r/programming`） | 无原生草稿 API，强反推广自动化 | **Phase B（P1）半自动合规发布包（CopyPack）** | 标题 `<= 300`、零营销/短链预检、一键复制 Markdown + 打开目标 Subreddit 发帖页，人工提交并登记链接。 |
| **Hacker News**（Show HN / HN Story） | **无公开写 API**，禁止粘贴 AI 生成/编辑评论 | **Phase B（P1）半自动合规发布包（CopyPack）** | 区分开源项目（`Show HN:` `<= 80` 字符）与博客分享（普通标题）；仅输出 **手写评论提纲要点**，由作者本人手写回复。 |
| **Hashnode** | GraphQL API 自 **2026 年 5 月 13 日起**需要 Pro 计划（6 月 11 日发布 Pro 方案） | **Phase C（P2）按需可选** | 仅在开通 Pro 且有明确需求时按 `DraftDriver` 契约接入。 |
| **Substack** | **无官方公开发文/草稿 API** | **暂不自动化** | 仅支持公开资料查询，不做逆向。 |

---

## 2. 并发防重、崩溃恢复与 SQLite 租约状态机（B-2 定稿）

继续复用 `~/.auto-publish/auto-publish.db`（`node:sqlite` WAL + `busy_timeout=5000`），对 `publish_jobs` 做 2 处轻量增量升级：

1. **新增租约字段与部分唯一索引**：
   - `publish_jobs` 增加 `owner_pid TEXT`、`lease_expires_at TEXT`；
   - 新增部分唯一索引：`CREATE UNIQUE INDEX IF NOT EXISTS idx_active_push_job ON publish_jobs(platform, source_key) WHERE stage = 'PUSHING';`
2. **原子抢占与僵尸回收（`BEGIN IMMEDIATE` 事务）**：
   - 每次提交推送任务前，在 `BEGIN IMMEDIATE` 事务内执行：
     1. 扫描同一 `(platform, source_key)` 下 `stage = 'PUSHING'` 且 `lease_expires_at < now` 的过期僵尸任务（进程崩溃残留），将其置为 `PENDING_RECONCILE`，并同步将 `publish_records.state` 标为 `PENDING_RECONCILE`（绝不盲目重推）；
     2. 若仍存在未过期的 `PUSHING` 任务，直接拒绝并发提交（返回 `JOB_ALREADY_RUNNING`）；
     3. 否则原子插入新任务（租约 = 平台写超时 + 15s 缓冲，并写入 `owner_pid = String(process.pid)`）。
3. **落库顺序与网络异常等价规则**：
   - 远端写接口返回 `2xx` 后，先原子更新 `publish_records`（持久化 `draft_id`、`draft_url`、`content_hash`），再将 `publish_jobs` 置为 `DONE`；
   - 写请求遇到超时、HTTP `5xx` 或连接中断（`ECONNRESET` / `EPIPE` / `UND_ERR_SOCKET`），一律转 `PENDING_RECONCILE` 禁止盲目重试。

---

## 3. 核心底座增量契约（向后兼容 + 模板规则定稿）

### 3.1 `MetadataResolver` 与双指纹零漂移（S-2 定稿）
- 只读解析新增字段（`运行时覆盖 > YAML Frontmatter > 顶部 <!-- --> 注释头`）：`canonicalUrl`、`series`、`slug`、`subreddit`、`submitUrl`、`hnType`（`show_hn` / `story`）。
- **明确分工与零漂移保证**：
  - `canonicalizeArticle()`（用于 CLI 独立指纹）与 `PublishService.compileForPlatform()` 生成的 `previewHash`（存入 `publish_records.content_hash`，是 Studio 判定 `skip_unchanged_draft` vs `update_draft` 的唯一依据），**均仅在 `canonicalUrl` / `series` / `slug` 非空时才写入序列化对象**；
  - 对掘金/知乎/CSDN 等存量国内记录，空海外字段不参与哈希，确保存量指纹与 `previewHash` **100% 字节不变**（纳入回归单测）；
  - 海外平台修改 `tags`、`description`、`canonicalUrl` 或 `series` 均会改变 `previewHash` 并精准触发 `update_draft`。

### 3.2 平台绑定规则集与 `prose`-only 扫描
- 合规规则集严格由目标平台决定（国内平台永跑中文规则，海外平台永跑英文规则）；
- 海外英文稿的「中文残留」检查仅扫 `splitMarkdownSegments()` 的 `prose` 段，绝不误杀代码块注释。

### 3.3 分平台模板编译规则（B-3 定稿）
按目标平台生成独立编译产物，互不污染：
- **Dev.to 编译产物**：
  1. 围栏代码块（` ``` `）与行内反引号代码（`` `...` ``）**一律不动**（Forem 自动保护，严禁外包或内包 `{% raw %}`）；
  2. 先将 4 空格缩进代码块规整转换为围栏代码块（` ``` `），防止其中的 `{{1,2},{3,4}}` 触发 Forem Liquid 报错；
  3. 仅扫描普通正文（`prose`）中的裸 `{{`、`}}` 与非白名单 `{%`、`%}`（放行明确白名单内的 Forem 标签如 `{% embed ... %}`、`{% liquid %}`），用 `{% raw %}...{% endraw %}` 隔离受影响片段并输出 `WARN`。
- **Hexo 导出产物**：
  1. **默认在 Frontmatter 开启 `disableNunjucks: true`**（彻底免疫 C++ `{{`/`{%` 冲突；若某篇原稿显式依赖 Hexo 标签插件，可在单篇覆写关闭）；
  2. 自动将 `{% embed <URL> %}` 降级转换为普通 Markdown 链接 `[<URL>](<URL>)`，避免 Hexo 报 `unknown block tag: embed`。

---

## 4. 海外 Phase A：`packages/devto` 施工规范（P0，独立先行）

### 4.1 Forem API v1 协议、更新与对账契约（B-1 定稿）
- **必需请求头**：`api-key: <DEVTO_API_KEY>`、`Accept: application/vnd.forem.api-v1+json`、`Content-Type: application/json`。
- **操作契约**：
  1. **健康探针 (`probeHealth`)**：`GET dev.to/api/users/me`（`5,000 ms`）。
  2. **新建草稿 (`create_draft`，本地无 `draft_id`)**：`POST dev.to/api/articles`（`15,000 ms`），传 `published: false`，发送前剥离 `body_markdown` 顶部 YAML Frontmatter 与 `<!-- ... -->` 注释。
  3. **更新草稿 (`update_draft`，本地已有 `draft_id`)**：
     - 先通过分页 `GET dev.to/api/articles/me/all` 按 `draft_id` 核验远端状态：
       - **查询超时 / 网络失败**（此时尚未发送任何写请求）→ **直接返回可重试错误（Exit Code `1`，`DEVTO_STATUS_CHECK_FAILED`），不改 `publish_records.state`，不清除 `draft_id`**；
       - **查遍全部分页未找到该 `draft_id`**（远端可能被手动删稿）→ 返回 `PENDING_RECONCILE`（`DEVTO_REMOTE_NOT_FOUND`），由人工确认是否重置后重新创建；
       - **远端 `published === true`** 且未显式授权更新已发布文章 → 以 `POLICY_BLOCKED`（`DEVTO_ALREADY_PUBLISHED`）阻断；
       - **远端 `published === false`**（或显式授权更新已发布文章）→ 调用 `PUT dev.to/api/articles/{draft_id}`，**请求体严禁传入 `published` 字段**。
  4. **分页对账 (`reconcileDevtoDraft`)**：
     - **更新失败（本地已有 `draft_id`）**：只按 `draft_id` 在 `/me/all` 全量分页查回状态并恢复为 `DRAFT` 或 `PUBLISHED`，**绝不清除 `draft_id`，不允许走「解锁重推新建」**；
     - **新建失败（本地无 `draft_id`）**：翻页扫描 `/me/all`（上限可配，默认最多 20 页 = 600 篇），按 `canonical_url`（精确）或 `title`（候选）匹配：
       - 精确 1 条匹配 → 展示确认绑定 `draft_id`；
       - 多条候选 / 仅标题匹配 → 列出候选列表（`id`/`title`/`published`/`url`/`created_at`），**强制人工勾选**；
       - 0 条匹配 → 允许人工点击「确认未生成（解锁重推）」重走 `POST`。

### 4.2 `policies/devto.json` 与强活性探针（S-1 定稿）
- **本地图片 Fail-closed**：检测到相对路径本地图直接阻断（`DEVTO_LOCAL_IMAGE_UNSUPPORTED`），仅放行远程 `https:` 图床。
- **Canonical 选填 + 防软 404 探针**：
  - 允许留空（WebUI 草稿卡片醒目提示「公开发布前请先上线 Hexo 并补填 Canonical URL」）；
  - 若填写，须为合法 `https:` URL，且 `5s` `GET`（读取前 32KB HTML）需同时满足：① HTTP `2xx`；② **页面 `<link rel="canonical">` 与目标 URL 一致，或 `<title>` 包含当前文章核心标题**（彻底挡住不跳转的软 404 与首页跳转）。
- **标签规范化**：映射 `C++`/`C++17`/`C++20` → `cpp`、`Node.js` → `nodejs`、`CI/CD` → `cicd`、`OAuth2` → `oauth2`，去重后校验 `<= 4` 个且每个匹配 `^[a-z0-9]{1,30}$`。

### 4.3 完整错误映射表（含 422 / 404）
| 触发条件 | Exit Code | 错误码 | 平台锁 / 账本动作 |
| --- | --- | --- | --- |
| 更新前查状态网络/超时失败 | `1` | `DEVTO_STATUS_CHECK_FAILED` | 不锁平台、不改账本、不丢 `draft_id`，提示重试 |
| `401` / `403` | `2` | `DEVTO_AUTH_FAILED` | 写 `platform_locks = LOCKED` |
| `422` 或标签/本地图/已发布拦截 | `3` | `POLICY_BLOCKED` / `DEVTO_UNPROCESSABLE` | 不锁平台，返回具体字段提示 |
| `429` | `4` | `RATE_LIMITED` | 按 `Retry-After` 最多退避重试 3 次，不锁平台 |
| `PUT` 返回 `404` | `5` | `DEVTO_REMOTE_NOT_FOUND` | 写 `PENDING_RECONCILE`，提示远端草稿已删，人工确认重置 |
| `POST`/`PUT` 遇 `5xx`、超时或 `ECONNRESET` | `5` | `DEVTO_5XX_RECONCILE` | **严禁重试**，写 `PENDING_RECONCILE` + 卡片提供「一键分页对账」 |

### 4.4 Phase A 仓库接入清单（自包含）
1. `packages/publisher-core`：`content.mjs`（只读海外字段 + 存量零漂移指纹）、新增 `template-guard.mjs`（Liquid/Nunjucks 防护）、`diagnosis.mjs`（Dev.to 错误诊断卡片）、`sqlite-store.mjs`（`publish_jobs` 租约字段 + 部分唯一索引 + `BEGIN IMMEDIATE` 抢占）。
2. `policies/devto.json` + `packages/devto`（`ForemDraftWriter`、标签映射、Canonical 探针、分页对账）。
3. `packages/studio`：`PublishService` 接入 `devto`、`sources.mjs` 识别 `*_devto.md`/`*_en.md`、`ui.html` 增加「海外平台」勾选区与 `Canonical URL`/`Series` 临时微调、设置页增加 `DEVTO_API_KEY` 脱敏状态与默认 `series`/`tags`。
4. `packages/cli`：新增 `pub devto` 子命令。

---

## 5. 海外 Phase B：Hexo 导出器与半自动发布包（P1，解耦推进）

### 5.1 Hexo 博客导出器（`voidvec.github.io` / `blog.c0ding.cc`）
- 配置项：`hexoRepoDir`、`blogCanonicalBaseUrl`、`hexoPermalinkPattern`（默认 `:year/:month/:day/:title/`，可按站点 `_config.yml` 配置）。
- **安全约束**：
  1. `realpath(hexoRepoDir)` 与所有 `sources` 目录比对重叠（Windows/macOS 忽略大小写），禁止包含或重叠；
  2. `slug` 强制匹配 `^[a-z0-9]+(?:-[a-z0-9]+)*$`，且拒绝 Windows 保留设备名（`con`/`prn`/`aux`/`nul`/`com1`–`com9`/`lpt1`–`lpt9`）；
  3. 导出前同时检查 `source/_drafts/<slug>.md` 与 `source/_posts/<slug>.md` 重名，使用 `fs.writeFile(..., { flag: 'wx' })` 原子写入（绝不自动 `git push`）；
  4. 预览命令：`hexo server --draft`。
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
  disableNunjucks: true
  ---
  ```

### 5.2 半自动发布包（CopyPack：Medium / Reddit / Hacker News）
- **手工登记外链 XSS 防护**：仅允许 `protocol === 'https:'` 且主机名命中对应平台白名单（`medium.com`、`reddit.com`、`news.ycombinator.com`）。
- **输出状态**：区分 `ready_to_submit` 与 `needs_input`（缺关键字段时仍保留复制并高亮待补项）。
- **Medium**：校验通过强活性探针的 `canonical_url` → 一键打开 `medium.com/p/import` 导入。
- **Reddit (`r/cpp`)**：标题 `<= 300`、零短链/裸付费/营销词预检 → 一键复制标题与 Markdown + 打开 Subreddit 发帖页。
- **Hacker News（双模式合规 + 确定性解析）**：
  - `show_hn`（开源项目/工具：`Show HN: ` 前缀 + `<= 80` 字符）vs `story`（技术文章：无 `Show HN:` 前缀）；
  - 按正则 `^##\s+Submit\s+Metadata\b` 与 `^##\s+Author\s+Comment\s+Outline\b`（大小写不敏感）拆分两段；解析失败时降级展示标题/URL/原文并标记 `needs_input`；
  - **严禁生成可直接粘贴的 AI 完整评论**，仅输出 3~5 条人工手写提纲要点。

---

## 6. Phase A 验收与必测清单

1. **真实 API Key 冒烟先行**：新建草稿（`published: false`）→ 不带 `published` 更新草稿 → `/me/all` 分页对账 → Dev.to 预览核验 `Json::Value({{"status", "ok"}})` 行内代码与围栏代码原样显示。
2. **自动化单测必覆盖 10 项**：
   - 国内存量文章 `canonicalizeArticle()` 与 Studio `previewHash` 双回归测试（100% 字节不变）；
   - 更新前查状态超时报可重试错误，不改账本状态且不丢 `draft_id`；
   - 新建草稿超时重启后恢复 `PENDING_RECONCILE` 并分页对账（草稿 > 30 条位于第 2 页）；
   - 同标题多篇草稿不自动绑定，返回多候选列表交人工勾选；
   - 同一文章并发提交两次（含过期 `PUSHING` 僵尸租约回收），只产生一条远端草稿；
   - 远端已发布时拒绝覆盖且 `PUT` 永不带 `published` 字段；`PUT` 遇 `404` 转 `PENDING_RECONCILE`；
   - 仅修改 `tags`、`description` 或 `canonicalUrl` 时 `previewHash` 变化并触发 `update_draft`；
   - 模板 5 场景全测：围栏代码、行内代码 `Json::Value({{"status", "ok"}})`、4 空格缩进代码 `{{1,2},{3,4}}`、正文裸 `printf("{%s}")`、`{% embed URL %}`；
   - 软 404 假 200 页面被 Canonical 探针拦截；
   - Windows 保留名 `con`/`nul` 与大小写重叠目录被 Hexo 导出器拦截。
