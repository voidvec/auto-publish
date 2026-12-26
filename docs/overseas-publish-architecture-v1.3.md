# auto-publish 海外平台自动化与半自动分发架构设计（v1.3 最终施工蓝图）

> **文档说明**：本版本为 `v1.2` 经终轮复核后的**独立完整施工蓝图**（保留 `v1.0`–`v1.2` 供对照）。已彻底闭环更新查态防重复建稿、僵尸回收先落库再拒绝与租约续期、`{%` / 缩进代码 / 已有 `raw` 幂等跳过、Dev.to AI 披露与商业链接拦截、`stdio` MCP 权限边界、`previewHash` 国内存量零漂移，以及明确的后续迭代 Backlog，可直接开工 **海外 Phase A**。

---

## 0. v1.2 → v1.3 复核修订总表

| 编号 | 级别 | 遗留问题 | v1.3 最终定稿 |
| --- | --- | --- | --- |
| B-1 | 阻断 | 更新前查状态失败转 `PENDING_RECONCILE`，且对账 0 匹配允许“解锁重推”可能对已有 `draft_id` 再次 `POST` | 查询阶段尚未写远端，失败直接报**可重试错误**、不改账本状态；更新失败一律按已有 `draft_id` 对账且不清除 `draft_id`；「解锁重推（新建）」仅允许用于无 `draft_id` 的新建失败；新增仅限人工触发的「解绑远端 `draft_id`」处理远端已删 404 |
| B-2 | 阻断 | 进程崩溃会永久卡死 `PUSHING`；僵尸回收后若不拦截会立刻重推；30s 租约易误杀活任务；旧库缺新字段 | `publish_jobs` 增加 `owner_pid`/`lease_expires_at`（通过 `PRAGMA table_info` 幂等 `ALTER TABLE` 迁移旧库）+ 部分唯一索引；`BEGIN IMMEDIATE` 事务内回收僵尸后**先 `COMMIT` 保存再拒绝本次推送**；每次发网络请求前续租 `30s`；`ECONNRESET`/`EPIPE` 按超时同等处理 |
| B-3 | 阻断 | 漏掉正文 `{%`；4 空格缩进代码里的 `{{` 在 Forem 报错；重复包 `raw` 报错 | 正文 `prose` 幂等跳过已有 `{% raw %}...{% endraw %}`，对其余裸 `{{`/`}}`/`{%`/`%}`（白名单含 `{% embed %}`、`{% details %}`/`{% enddetails %}`）用 `{% raw %}` 隔离；Dev.to 编译期将 4 空格缩进代码转为围栏代码块 |
| B-4 | 业务 | Dev.to AI 辅助与商业推广红线、以及 Phase 3 MCP 权限边界未定死 | `policies/devto.json` 默认拦截商业成交页链接并支持选填 `ai_disclosure_level`；MCP 仅开放列文章/预检/推草稿/查状态且单次串行上限 5 篇，高危解锁/绑定/解绑/改设置仅限 WebUI 人工操作 |
| S-1 | 重要 | Canonical 探针软 404 漏洞与草稿期过严 | 探针严格校验 HTTP `2xx` **且**（`rel="canonical"` 一致 **或** `<title>` 包含文章标题）；草稿阶段改为 `WARN` 提醒（人工终审发布前确认） |
| S-2 | 重要 | `previewHash` 新增字段可能引发国内存量漂移；分页 30 条易撞读限流 | `canonicalizeArticle()` 与 `previewHash` **均仅在海外字段非空时纳入序列化**（补双回归测试）；`/me/all` 分页改用 `per_page=1000` |
| S-3 | 完善 | 后续非 MVP 项需显式建档防遗忘 | 新增第 8 节「后续迭代路线图（Backlog）」集中登记 5 项非 MVP 迭代项；更正 Hashnode 日期为 2026-05-13 起需 Pro |

---

## 1. 海外平台官方 API 边界与接入裁决（截至 2026-12 核实）

| 平台 | 官方写/草稿 API 边界 | 接入形态 | 架构定位与硬边界 |
| --- | --- | --- | --- |
| **Dev.to**（Forem API v1） | **官方公开、免费、原生支持草稿**（`POST/PUT dev.to/api/articles`，`GET /api/articles/me/all?per_page=1000`） | **Phase A（P0）全自动草稿驱动（`packages/devto`）** | `DEVTO_API_KEY` 鉴权，零浏览器依赖；新建默认 `published: false`，更新省略 `published` 字段；`canonical_url` 选填。 |
| **Hexo 自有博客**（`voidvec.github.io` / `blog.c0ding.cc`） | 本地 Hexo 仓库（`source/_drafts/`） | **Phase B（P1，Backlog）Canonical 源站导出器** | 以 `wx` 标志原子写入 `source/_drafts/<slug>.md`（同时查 `_posts/` 重名、绝不自动 `git push`），默认开 `disableNunjucks: true`。 |
| **Medium** | **官方 API 已关闭新集成**（2023-03 归档，停发新 Token） | **Phase B（P1，Backlog）半自动发布包** | 校验已上线 Hexo `canonical_url` → 一键打开 `medium.com/p/import` 导入，不做浏览器逆向。 |
| **Reddit**（`r/cpp` / `r/programming`） | 无原生草稿 API，强反推广自动化 | **Phase B（P1，Backlog）半自动发布包** | 标题 `<= 300`、零营销/短链预检、一键复制 Markdown + 打开目标 Subreddit 发帖页，人工提交并登记链接。 |
| **Hacker News**（Show HN / HN Story） | **无公开写 API**，禁止粘贴 AI 生成/编辑评论 | **Phase B（P1，Backlog）半自动发布包** | 区分开源项目（`Show HN:` `<= 80` 字符）与博客分享（普通标题）；仅输出 **手写评论提纲要点**，由作者本人手写回复。 |
| **Hashnode** | GraphQL API 自 **2026 年 5 月 13 日起**需要 Pro 计划（6 月 11 日发布 Pro 方案） | **Phase C（P2，Backlog）按需可选** | 仅在开通 Pro 且有明确需求时按 `DraftDriver` 契约接入。 |
| **Substack** | **无官方公开发文/草稿 API** | **长期观察项（Backlog）** | 仅支持公开资料查询，不做逆向。 |

---

## 2. 并发防重、崩溃恢复与 SQLite 租约状态机（B-2 定稿）

继续复用 `~/.auto-publish/auto-publish.db`（`node:sqlite` WAL + `busy_timeout=5000`），对 `publish_jobs` 做轻量增量升级：

1. **新增租约字段、旧库迁移与部分唯一索引**：
   - `publish_jobs` 增加 `owner_pid TEXT`、`lease_expires_at TEXT`；`SqliteStore` 初始化时通过 `PRAGMA table_info(publish_jobs)` 幂等执行 `ALTER TABLE` 兼容已有旧库（且国内通道同步回归）；
   - 新增部分唯一索引：`CREATE UNIQUE INDEX IF NOT EXISTS idx_active_push_job ON publish_jobs(platform, source_key) WHERE stage = 'PUSHING';`
2. **原子抢占、僵尸回收先落库再拒绝与租约续期（`BEGIN IMMEDIATE` 事务）**：
   - 每次提交推送任务前，在 `BEGIN IMMEDIATE` 事务内执行：
     1. 扫描同一 `(platform, source_key)` 下 `stage = 'PUSHING'` 且 `lease_expires_at < now` 的过期僵尸任务（进程崩溃残留），将其置为 `PENDING_RECONCILE`，并同步将 `publish_records.state` 标为 `PENDING_RECONCILE`；
     2. **检查 `publish_records.state === 'PENDING_RECONCILE'`**：若命中（包括第 1 步刚刚回收变更为 `PENDING_RECONCILE` 的记录），**必须先 `COMMIT` 保存回收结果，再拒绝本次推送（仅允许对账，绝不直接插入新任务重推）**；
     3. 若仍存在未过期的 `PUSHING` 任务，直接拒绝并发提交（返回 `JOB_ALREADY_RUNNING`）；
     4. 否则原子插入新任务（初始租约 `30s`，写入 `owner_pid = String(process.pid)`）并 `COMMIT`。
   - **活跃任务续租**：执行分页查询、429 退避重试或 `POST`/`PUT` 每次发起网络请求前，主动刷新 `lease_expires_at = now + 30s`，防止长时间正常运行的活任务被误判为僵尸。
3. **落库顺序与网络异常等价规则**：
   - 远端写接口返回 `2xx` 后，先原子更新 `publish_records`（持久化 `draft_id`、`draft_url`、`content_hash`），再将 `publish_jobs` 置为 `DONE`；
   - 写请求遇到超时、HTTP `5xx` 或连接中断（`ECONNRESET` / `EPIPE` / `UND_ERR_SOCKET`），一律转 `PENDING_RECONCILE` 禁止盲目重试。

---

## 3. 核心底座增量契约（向后兼容 + 模板规则定稿）

### 3.1 `MetadataResolver` 与双指纹零漂移（S-2 定稿）
- Phase A 只读解析新增字段（`运行时覆盖 > YAML Frontmatter > 顶部 <!-- --> 注释头`）：`canonicalUrl`、`series`、`slug`、`aiDisclosureLevel`（`subreddit`/`submitUrl`/`hnType` 延后至 Phase B）。
- **明确分工与零漂移保证**：
  - `canonicalizeArticle()`（用于 CLI 独立指纹）与 `PublishService.compileForPlatform()` 生成的 `previewHash`（存入 `publish_records.content_hash`，是 Studio 判定 `skip_unchanged_draft` vs `update_draft` 的唯一依据），**均仅在 `canonicalUrl` / `series` / `slug` 非空时才写入序列化对象**；
  - 对掘金/知乎/CSDN 等存量国内记录，空海外字段不参与哈希，确保存量指纹与 `previewHash` **100% 字节不变**（纳入回归单测）；
  - 海外平台修改 `tags`、`description`、`canonicalUrl` 或 `series` 均会改变 `previewHash` 并精准触发 `update_draft`。

### 3.2 平台绑定规则集与 `prose`-only 扫描
- 合规规则集严格由目标平台决定（国内平台永跑中文规则，海外平台永跑英文规则）；
- 海外英文稿的「中文残留」检查仅扫 `splitMarkdownSegments()` 的 `prose` 段，绝不误杀代码块注释。

### 3.3 分平台模板编译规则（B-3 定稿）
按目标平台生成独立编译产物，互不污染：
- **Dev.to 编译产物（Phase A）**：
  1. 围栏代码块（` ``` `）、行内反引号代码（`` `...` ``）以及**作者已写好的 `{% raw %}...{% endraw %}` 块一律整段跳过不动**（幂等，防止嵌套报错）；
  2. 先将 4 空格缩进代码块规整转换为围栏代码块（` ``` `），防止其中的 `{{1,2},{3,4}}` 触发 Forem Liquid 报错；
  3. 仅扫描普通正文（`prose`）中的裸 `{{`、`}}` 与非白名单 `{%`、`%}`（白名单包含成对起止标签，如 `{% embed ... %}`、`{% liquid %}`、`{% details ... %}`/`{% enddetails %}`），用 `{% raw %}...{% endraw %}` 隔离受影响片段并输出 `WARN`。
- **Hexo 导出产物（归属 Phase B）**：
  1. **默认在 Frontmatter 开启 `disableNunjucks: true`**（彻底免疫 C++ `{{`/`{%` 冲突；若某篇原稿显式依赖 Hexo 标签插件，可在单篇覆写关闭）；
  2. 自动将 `{% embed <URL> %}` 降级转换为普通 Markdown 链接 `[<URL>](<URL>)`，避免 Hexo 报 `unknown block tag: embed`。

---

## 4. 海外 Phase A：`packages/devto` 施工规范（P0，独立先行）

### 4.1 Forem API v1 协议、更新、分页对账与人工解绑（B-1 定稿）
- **必需请求头**：`api-key: <DEVTO_API_KEY>`、`Accept: application/vnd.forem.api-v1+json`、`Content-Type: application/json`。
- **操作契约**：
  1. **健康探针 (`probeHealth`)**：`GET dev.to/api/users/me`（`5,000 ms`）。
  2. **新建草稿 (`create_draft`，本地无 `draft_id`)**：`POST dev.to/api/articles`（`15,000 ms`），传 `published: false`，发送前剥离 `body_markdown` 顶部 YAML Frontmatter 与 `<!-- ... -->` 注释。
  3. **更新草稿 (`update_draft`，本地已有 `draft_id`)**：
     - 先通过分页 `GET dev.to/api/articles/me/all?per_page=1000` 按 `draft_id` 核验远端状态：
       - **查询超时 / 网络失败**（此时尚未发送任何写请求）→ **直接返回可重试错误（Exit Code `1`，`DEVTO_STATUS_CHECK_FAILED`），不改 `publish_records.state`，不清除 `draft_id`**；
       - **查遍全部分页未找到该 `draft_id`**（远端可能被手动删稿）→ 返回 `PENDING_RECONCILE`（`DEVTO_REMOTE_NOT_FOUND`），仅允许在 WebUI 人工点击 **「解绑远端 `draft_id`」** 后再重推新建；
       - **远端 `published === true`** 且未显式授权更新已发布文章 → 以 `POLICY_BLOCKED`（`DEVTO_ALREADY_PUBLISHED`）阻断；
       - **远端 `published === false`**（或显式授权更新已发布文章）→ 调用 `PUT dev.to/api/articles/{draft_id}`，**请求体严禁传入 `published` 字段**。
  4. **分页对账（`per_page=1000`）**：
     - 翻页遍历 `GET dev.to/api/articles/me/all?page=N&per_page=1000`（使用 Forem 默认上限 `1000` 大幅降低读限流风险）；
     - **更新失败（本地已有 `draft_id`）**：只按 `draft_id` 查回状态恢复为 `DRAFT` 或 `PUBLISHED`，**绝不自动清除 `draft_id`**；
     - **新建失败（本地无 `draft_id`）**：按 `canonical_url`（精确）或 `title`（候选）匹配，区分「精确 1 条确认绑定 / 多候选强制人工勾选 / 0 条允许人工解锁重推」。

### 4.2 `policies/devto.json` 合规规则（含 AI 披露与商业链接拦截）
- **商业成交页默认拦截**：默认拦截电子书/课程成交页链接（`lemonsqueezy.com`、`gumroad.com`、`leanpub.com`、`mbd.pub`、`afdian.com` 等），电子书推广仅放自有 Hexo 博客，Dev.to 正文保持可独立成立的纯技术干货与开源仓库引用。
- **AI 辅助披露级别**：推草稿支持选填 `ai_disclosure_level`（`no_ai` / `some_ai` / `fully_autonomous`，视 Forem 站点开关透传），并在草稿卡片提醒发布前按 Dev.to 最新 AI 指南完成人工事实核查。
- **本地图片 Fail-closed**：检测到相对路径本地图直接阻断（`DEVTO_LOCAL_IMAGE_UNSUPPORTED`），仅放行远程 `https:` 图床。
- **Canonical 选填 + 草稿阶段软 404 告警**：
  - 允许留空（WebUI 草稿卡片醒目提示「公开发布前请先上线 Hexo 并补填 Canonical URL」）；
  - 若填写，须为合法 `https:` URL；草稿阶段执行 `5s` `GET` 活性探针（校验 HTTP `2xx` 且 `<link rel="canonical">` 一致或 `<title>` 含文章标题），**未通过时在草稿阶段输出醒目 `WARN` 提醒（不硬阻断存草稿，人工终审发布前确认）**。
- **标签规范化**：映射 `C++`/`C++17`/`C++20` → `cpp`、`Node.js` → `nodejs`、`CI/CD` → `cicd`、`OAuth2` → `oauth2`，去重后校验 `<= 4` 个且每个匹配 `^[a-z0-9]{1,30}$`。

### 4.3 完整错误映射表（含 422 / 404）
| 触发条件 | Exit Code | 错误码 | 平台锁 / 账本动作 |
| --- | --- | --- | --- |
| 更新前查状态网络/超时失败 | `1` | `DEVTO_STATUS_CHECK_FAILED` | 不锁平台、不改账本、不丢 `draft_id`，提示重试 |
| `401` / `403` | `2` | `DEVTO_AUTH_FAILED` | 写 `platform_locks = LOCKED` |
| `422` 或标签/本地图/商业链接/已发布拦截 | `3` | `POLICY_BLOCKED` / `DEVTO_UNPROCESSABLE` | 不锁平台，返回具体字段提示 |
| `429` | `4` | `RATE_LIMITED` | 按 `Retry-After` 最多退避重试 3 次，不锁平台 |
| `PUT` 返回 `404` | `5` | `DEVTO_REMOTE_NOT_FOUND` | 写 `PENDING_RECONCILE`，提示远端草稿已删，WebUI 人工解绑 |
| `POST`/`PUT` 遇 `5xx`、超时或 `ECONNRESET` | `5` | `DEVTO_5XX_RECONCILE` | **严禁重试**，写 `PENDING_RECONCILE` + 卡片提供「一键分页对账」 |

### 4.4 Phase A 仓库接入清单（自包含）
1. `packages/publisher-core`：`content.mjs`（只读海外字段 + 存量零漂移指纹）、新增 `template-guard.mjs`（幂等 Liquid 防护 + 缩进代码转围栏）、`diagnosis.mjs`（Dev.to 错误诊断卡片）、`sqlite-store.mjs`（`publish_jobs` 租约字段 + 旧库 `ALTER TABLE` 迁移 + 部分唯一索引 + `BEGIN IMMEDIATE` 抢占与续租 + 人工解绑方法）。
2. `policies/devto.json` + `packages/devto`（`ForemDraftWriter`、标签映射、商业链接拦截、AI 披露级别、Canonical 软 404 告警探针、`per_page=1000` 分页对账）。
3. `packages/studio`：`PublishService` 接入 `devto`、`sources.mjs` 识别 `*_devto.md`/`*_en.md`、`ui.html` 增加「海外平台」勾选区与 `Canonical URL`/`Series`/`AI 披露` 微调、设置页增加 `DEVTO_API_KEY` 脱敏状态与默认 `series`/`tags`。
4. `packages/cli`：新增 `pub devto` 子命令。

---

## 5. 海外 Phase B：Hexo 导出器与半自动发布包（P1，归属 Backlog）

### 5.1 Hexo 博客导出器（`voidvec.github.io` / `blog.c0ding.cc`）
- 配置项：`hexoRepoDir`、`blogCanonicalBaseUrl`、`hexoPermalinkPattern`（默认 `:year/:month/:day/:title/`）。
- 安全约束：`realpath(hexoRepoDir)` 忽略大小写校验不与任何 `sources` 重叠；`slug` 强制 `^[a-z0-9]+(?:-[a-z0-9]+)*$` 且拒绝 Windows 保留设备名（`con`/`prn`/`aux`/`nul`/`com1`–`com9`/`lpt1`–`lpt9`）；同时查 `source/_drafts/` 与 `source/_posts/` 重名并以 `wx` 原子写入；预览命令 `hexo server --draft`。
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
- 手工登记外链强校验 `protocol === 'https:'` 且主机名在平台白名单内（`medium.com`、`reddit.com`、`news.ycombinator.com`）；输出区分 `ready_to_submit` 与 `needs_input`。
- Medium：校验通过活性探针的 `canonical_url` → 一键打开 `medium.com/p/import`。
- Reddit (`r/cpp`)：标题 `<= 300`、零短链/裸付费/营销词预检 → 一键复制与打开 Subreddit。
- Hacker News：`show_hn`（开源项目 `Show HN: ` `<= 80` 字符）vs `story`（技术博客，不加前缀）；按 `^##\s+Submit\s+Metadata\b` 与 `^##\s+Author\s+Comment\s+Outline\b` 拆分，仅输出 3~5 条人工手写提纲要点。

---

## 6. Phase 3 MCP 权限边界（与 MVP 强绑定）

为确保「对话式 Agent 自动推送 + 人工终审安全底线」两不误，Phase 3 暴露给 Agent 的 `stdio` MCP 工具严格限定权限边界：

- **允许 Agent 调用的 MCP Tools**：`studio_list_articles`（列文章）、`studio_probe_platforms`（查平台状态）、`studio_preview_draft`（合规预检）、`studio_push_draft`（仅推草稿箱，强制带 `previewHashes`）、`studio_get_batch_status`（查推送进度）、`studio_list_records`（查发版记录与 `draftUrl`）。
- **严禁暴露给 MCP 的高危动作（仅限 WebUI 人工点击）**：「解锁重推」「确认绑定对账候选」「解绑远端 `draft_id`」「允许更新已发布文章」「解锁平台锁」「修改设置与目录沙箱」。
- **批量限流护栏**：Agent 触发批量推草稿时严格走串行队列，并设置单次批量上限（默认单次最多 5 篇）。

---

## 7. Phase A 验收与必测清单

1. **真实 API Key 冒烟先行**：新建草稿（`published: false`）→ 不带 `published` 更新草稿 → `/me/all`（`per_page=1000`）分页对账 → Dev.to 预览核验 `Json::Value({{"status", "ok"}})` 行内代码与围栏代码原样显示。
2. **Phase A 自动化单测必覆盖 9 项（含国内通道旧库迁移回归）**：
   - 国内存量文章 `canonicalizeArticle()` 与 Studio `previewHash` 双回归测试（100% 字节不变）+ 旧 SQLite 库 `ALTER TABLE` 自动迁移后国内通道全绿；
   - 更新前查状态超时报可重试错误，不改账本状态且不丢 `draft_id`；
   - 新建草稿超时重启后恢复 `PENDING_RECONCILE` 并分页对账（跨页命中）；
   - 同标题多篇草稿不自动绑定，返回多候选列表交人工勾选；
   - 同一文章并发提交 + 过期 `PUSHING` 僵尸回收后先 `COMMIT` 落库 `PENDING_RECONCILE` 并拒绝本次重推，确保只产生一条远端草稿；
   - 远端已发布时拒绝覆盖且 `PUT` 永不带 `published` 字段；`PUT` 遇 `404` 转 `PENDING_RECONCILE` 且支持 WebUI 人工解绑 `draft_id`；
   - 仅修改 `tags`、`description` 或 `canonicalUrl` 时 `previewHash` 变化并触发 `update_draft`；
   - 模板幂等与 5 场景全测：围栏代码、行内代码 `Json::Value({{"status", "ok"}})`、4 空格缩进代码 `{{1,2},{3,4}}`、正文裸 `printf("{%s}")`、已有 `{% raw %}...{% endraw %}` 块跳过与 `{% embed %}`/`{% enddetails %}` 白名单；
   - 商业成交页链接被 `policies/devto.json` 默认拦截 + 软 404 假 200 页面被 Canonical 探针识别告警。

---

## 8. 后续迭代路线图（Backlog — 明确排除在最小 MVP 外但不遗漏）

以下 5 项为明确延后至最小 MVP 之后的既定迭代项，按触发条件依次落地：

1. **海外 Phase B（Hexo 导出 + 半自动 CopyPack）**：实现 Hexo `source/_drafts/` 原子导出器（含 `disableNunjucks: true`、Windows 保留名 `con`/`nul` 与目录重叠校验测试）、`subreddit`/`submitUrl`/`hnType` 解析，以及 Medium（Story Importer）/ Reddit（`r/cpp`）/ Hacker News（`Show HN` vs `HN Story` + 手写提纲）WebUI CopyPack 卡片。
2. **掘金 ImageX 实盘图片上传**：当有包含本地相对路径图片的文章需要推掘金时专项补齐（当前遇到本地图继续 Fail-closed 阻断提示）。
3. **微信公众号实盘封装（`wechat-adapter`）**：将本地 `baoyu-post-to-wechat` 接入 Studio 一键草稿流与发版记录。
4. **海外 Phase C（Hashnode Pro 适配器）**：若后续开通 Hashnode Pro 计划，按同一 `DraftDriver` 契约接入 `packages/hashnode`（GraphQL `createDraft`/`updateDraft` + `presignedPut` 图床）。
5. **Substack（长期观察项）**：待官方开放公开发文/草稿 API 后再评估接入。
