# auto-publish 海外平台自动化与半自动分发架构设计（v1.2 定稿版）

> **文档说明**：本版本为 `v1.1` 经双份独立对抗评审（核实 Forem API 源码、Liquid/Hexo 实测与 HN 现行规则）后的工程定稿版（保留 `v1.0`、`v1.1` 供对照）。已彻底修复 `v1.1` 中草稿状态查询 404、行内代码误套 `{% raw %}`、存量指纹漂移、分页对账与 HN 社区规则等全部阻断项，可直接作为 **海外 Phase A** 与 **Phase B** 的施工蓝图。

---

## 0. v1.1 → v1.2 核心修订总表（双份评审逐项闭环）

| 编号 | 级别 | v1.1 遗留缺陷 | v1.2 定稿修复 |
| --- | --- | --- | --- |
| P0-1 | P0 | `GET dev.to/api/articles/{id}` 只查已发布文章，查未发布草稿必返 404 | **更新时 `PUT` 请求体直接省略 `published` 字段**（Forem 原生保持远端状态不变）；状态核验改用分页 `GET dev.to/api/articles/me/all`，状态未知或查询失败时禁止写入 |
| P0-2 | P0 | 给行内反引号代码套 `{% raw %}` 会导致 Forem 报 `Unknown tag 'endraw'` 或出乱码、Hexo 露出反引号 | **行内代码与围栏代码块一律不动**，仅处理普通正文（`prose`）里的裸 `{{` / `}}`，放行作者有意编写的 `{% embed %}` 等合法 Forem 标签；按目标平台生成独立编译产物（Hexo 支持评估 Frontmatter `disableNunjucks: true`） |
| P0-3 | P0 | `canonicalizeArticle()` 无条件加入空海外字段会导致国内存量记录指纹全部变化 | **仅在海外字段非空时纳入 `canonicalizeArticle()`**，补回归测试确保掘金/知乎/CSDN 存量指纹 100% 不变；平台级 `previewHash` 对最终有效载荷（含 `tags`/`description`/`canonicalUrl`/`series`）做稳定序列化 |
| P0-4 | P0 | 对账仅拉第 1 页 30 条，且未区分多候选与无匹配分支；跨进程并发更新缺少约定 | `GET /me/unpublished` 与 `/me/all` **支持全量分页**；明确「精确单匹配 / 多候选人工勾选 / 无匹配解锁」三种分支；同 `(platform, source_key)` 串行 + SQLite 事务状态机防并发重复建稿 |
| P1-1 | P1 | HN 规则误把技术博客归入 Show HN，且提供可直接复制的 AI 评论违反 HN 规则 | 拆分为 **`Show HN`（仅限可上手试用的开源项目/工具，如 `drogon-skills`/`fulla`）** 与 **`HN Story`（技术博客文章，不加 `Show HN:`）**；`_hn.md` 改为只提供 **手写提纲要点**，不提供直接复制的 AI 完整评论 |
| P1-2 | P1 | Canonical 探针仅看 HTTP 200 易被首页跳转/软 404 欺骗；Hexo 默认链接含日期 | 探针同时校验 HTTP `2xx` + 最终 URL 路径或 `<title>`/`rel="canonical"` 匹配；Hexo 支持配置实际 `permalink` 模板；Dev.to 留空 Canonical 时在草稿卡片提示「公开发布前请先上线博客并补填 Canonical」 |
| P1-3 | P1 | 协议头、写盘原子性、中文残留误杀与日期小修 | 明确 `Accept: application/vnd.forem.api-v1+json`；中文残留检查仅扫 `prose` 段；Hexo 写盘用原子 `wx` 标志并同时查 `source/_posts/` 重名；Windows 目录重叠比对忽略大小写；更正 Hashnode Pro 收费时间为 2026-06（5 月 13 日公告） |

---

## 1. 海外平台官方 API 边界与接入裁决（截至 2026-12 核实）

| 平台 | 官方写/草稿 API 边界 | 接入形态 | 架构定位与硬边界 |
| --- | --- | --- | --- |
| **Dev.to**（Forem API v1） | **官方公开、免费、原生支持草稿**（`POST/PUT dev.to/api/articles`，`GET /api/articles/me/all` 与 `/me/unpublished` 分页查询） | **Phase A（P0）全自动草稿驱动（`packages/devto`）** | `DEVTO_API_KEY` 鉴权，零浏览器依赖；新建默认 `published: false`，更新省略 `published` 字段；`canonical_url` 选填。 |
| **Hexo 自有博客**（`voidvec.github.io` / `blog.c0ding.cc`） | 本地 Hexo 仓库（`source/_drafts/`） | **Phase B（P1）Canonical 源站导出器** | 以 `wx` 标志原子写入 `source/_drafts/<slug>.md`（同时查 `_posts/` 重名、绝不自动 `git push`），支持自定义 Hexo `permalink` 模板。 |
| **Medium** | **官方 API 已关闭新集成**（2023-03 归档，停发新 Token） | **Phase B（P1）半自动发布包（Story Importer）** | 校验已上线 Hexo `canonical_url` → 一键打开 `medium.com/p/import` 导入，不做浏览器逆向。 |
| **Reddit**（`r/cpp` / `r/programming`） | 无原生草稿 API，强反推广自动化 | **Phase B（P1）半自动合规发布包（CopyPack）** | 标题 `<= 300`、零营销/短链预检、一键复制 Markdown + 打开目标 Subreddit 发帖页，人工提交并登记链接。 |
| **Hacker News**（Show HN / HN Story） | **无公开写 API**，禁止粘贴 AI 生成/编辑评论 | **Phase B（P1）半自动合规发布包（CopyPack）** | 区分开源项目（`Show HN:` `<= 80` 字符）与博客分享（普通标题）；仅输出 **手写评论提纲要点**，由作者本人手写回复。 |
| **Hashnode** | GraphQL API 自 **2026 年 6 月起**（5 月 13 日公告）转为 Pro 付费门槛 | **Phase C（P2）按需可选** | 仅在开通 Pro 且有明确需求时按 `DraftDriver` 契约接入。 |
| **Substack** | **无官方公开发文/草稿 API** | **暂不自动化** | 仅支持公开资料查询，不做逆向。 |

---

## 2. 整体架构与并发状态机（复用现有 `v1.1` 底座）

- **存储与并发**：继续复用 `~/.auto-publish/auto-publish.db`（`node:sqlite` WAL + `busy_timeout=5000`），主键保持 `(platform, source_key)`。
- **同实体串行防重（P0-4）**：
  - 单进程内按 `platform` 级 `Semaphore(1)` + `(platform, source_key)` 活跃锁去重，禁止同一文章在同一平台并发发起两次 `POST`；
  - 跨进程（`pub studio` 与 `pub mcp`）通过 SQLite `publish_jobs` 活跃状态检查（若同一 `(platform, source_key)` 存在未结束的 `PUSHING` 任务，直接拒绝并发提交）；
  - **落库顺序约定**：发起远端创建前先将 `publish_jobs` 置为 `PUSHING`；远端返回 `2xx` 后先原子写入 `publish_records`（落盘 `draft_id` 与 `draft_url`），再将 `publish_jobs` 置为 `DONE`；若超时或 `5xx`，立刻写入 `publish_records.state = PENDING_RECONCILE`，未人工核验解锁前严禁重新创建。

---

## 3. 核心底座增量契约（向后兼容 + 严格只读原稿）

### 3.1 `MetadataResolver` 与向后兼容指纹（P0-3）
- 新增只读解析字段（`运行时覆盖 > YAML Frontmatter > 顶部 <!-- --> 注释头`）：`canonicalUrl`、`series`、`slug`、`subreddit`、`submitUrl`、`hnType`（`show_hn` / `story`）。
- **存量指纹零漂移保证**：`canonicalizeArticle()` 仅在 `canonicalUrl` / `series` / `slug` **非空**时才写入序列化 JSON 对象，确保国内存量文章（`juejin`/`zhihu`/`csdn`）的 SHA-256 指纹与历史记录 100% 一致；
- **平台最终载荷指纹**：`PublishService.compileForPlatform()` 对目标平台最终有效载荷（`platform`, `sourceKey`, `title`, `category`, `tags`, `briefContent`, `canonicalUrl`, `series`, `body`）做稳定键序序列化生成 `previewHash`，确保仅改标签、摘要或 Canonical URL 时精准触发 `update_draft`。

### 3.2 平台绑定规则集与 `prose`-only 检查
- 合规规则集严格由**目标平台**决定（国内平台永跑中文规则，海外平台永跑英文规则），绝不用语言推断绕过安全门禁；
- 海外英文稿的「中文残留」检查仅扫描 `splitMarkdownSegments()` 抽离出的 `prose` 段落，绝不误杀代码块内的中文注释或测试字符串。

### 3.3 模板花括号防护（P0-2 定稿）
- 按目标平台独立编译产物，**行内反引号代码（`` `...` ``）与围栏代码块（` ```...``` `）一律原样保留、绝不包裹 `{% raw %}`**；
- 仅扫描普通正文（`prose`）中出现的裸 `{{` / `}}`（放行作者有意编写的 `{% embed %}` / `{% liquid %}` 等合法 Forem 标签），在编译产物中安全隔离并输出 `WARN`；
- Hexo 导出产物可按配置在 Frontmatter 中支持 `disableNunjucks: true` 作为更干净的替代方案。

---

## 4. 海外 Phase A：`packages/devto` 详细设计（P0，独立先行）

### 4.1 Forem API v1 协议与零误下线契约（P0-1）
- **必需请求头**：
  - `api-key: <DEVTO_API_KEY>`
  - `Accept: application/vnd.forem.api-v1+json`
  - `Content-Type: application/json`
- **4 个核心操作**：
  1. **健康探针 (`probeHealth`)**：`GET dev.to/api/users/me`（超时 `5,000 ms`）。
  2. **新建草稿 (`create_draft`)**：`POST dev.to/api/articles`（超时 `15,000 ms`），Payload 显式传 `published: false`，发送前剥离 `body_markdown` 顶部 YAML Frontmatter 与 `<!-- ... -->` 注释头。
  3. **远端状态核验 + 幂等更新 (`update_draft`)**：
     - 更新已有 `draft_id` 前，先通过分页 `GET dev.to/api/articles/me/all` 查找目标 `id` 的远端状态：
       - 查询超时/失败或找不到记录（状态未知）→ **禁止更新**，转 `PENDING_RECONCILE`；
       - 远端 `published === true` 且未显式授权更新已发布文章 → 以 `POLICY_BLOCKED`（`DEVTO_ALREADY_PUBLISHED`）阻断；
       - 远端 `published === false`（或显式授权更新已发布文章）→ 调用 `PUT dev.to/api/articles/{draft_id}`，且 **Payload 中严禁传入 `published` 字段**（无论是否已发布，都不改变其发布状态）。
  4. **分页自动对账 (`reconcileDevtoDraft`)**：
     - 当超时/`5xx` 触发 `PENDING_RECONCILE` 时，翻页遍历 `GET dev.to/api/articles/me/all?page=N&per_page=30`（设合理页数上限防死循环），按 `canonical_url`（精确）或 `title`（候选）匹配：
       - **精确 1 条匹配**（`canonical_url` 命中）：展示候选供确认绑定 `draft_id`（若远端 `published === true` 标为 `PUBLISHED`，否则标为 `DRAFT`）；
       - **多条候选 / 仅标题匹配**：列出候选列表（`id`、`title`、`published`、`url`、`created_at`），**强制人工勾选**，绝不自动乱绑；
       - **0 条匹配**：展示「已扫描全部 N 页未发现远端草稿」，由人工点击「确认未生成（解锁重推）」。

### 4.2 `policies/devto.json` 校验规则
- **本地图片 Fail-closed**：检测到任何未托管的本地相对图片路径直接阻断（`DEVTO_LOCAL_IMAGE_UNSUPPORTED`），仅放行远程 `https:` 图床链接。
- **Canonical 选填 + 强活性探针**：
  - 允许留空（推草稿后在 WebUI 草稿卡片醒目提示「公开发布前请先上线博客并补填 Canonical URL」）；
  - 若填写，须为合法 `https:` URL，且探针（`5s` 超时）需同时满足：① HTTP `2xx`；② 最终重定向 URL 路径包含预期 `slug` 或响应 HTML `<title>`/`rel="canonical"` 与当前文章匹配（防止首页跳转或软 404 误放行）。
- **标签规范化**：映射 `C++`/`C++17`/`C++20` → `cpp`、`Node.js` → `nodejs`、`CI/CD` → `cicd`、`OAuth2` → `oauth2`，去重后强校验 `<= 4` 个且每个匹配 `^[a-z0-9]{1,30}$`。

### 4.3 超时与错误映射（统一入 `ActionableDiagnosis`）
- `401`/`403` → 写 `platform_locks = LOCKED`（`DEVTO_AUTH_FAILED`）；
- `429` → 遵守 `Retry-After` 最多退避重试 3 次，不锁平台；
- `5xx` 或超时（`> 15,000 ms`）→ **严禁重试**，写 `PENDING_RECONCILE`（`DEVTO_5XX_RECONCILE`），卡片直接提供 **「一键分页对账」** 与 **「打开 Dev.to Dashboard」**。

---

## 5. 海外 Phase B：Hexo 导出器与半自动发布包（P1，解耦推进）

### 5.1 Hexo 博客导出器（`voidvec.github.io` / `blog.c0ding.cc`）
- 配置项：`hexoRepoDir`、`blogCanonicalBaseUrl`、`hexoPermalinkPattern`（默认 `:year/:month/:day/:title/`，可按站点 `_config.yml` 配置如 `posts/:title/`）。
- 安全硬约束：
  1. `realpath(hexoRepoDir)` 与任意已注册 `sources` 目录比对重叠时（Windows/macOS 忽略大小写），严禁包含或重叠；
  2. `slug` 强制匹配 `^[a-z0-9]+(?:-[a-z0-9]+)*$`；
  3. 导出前同时检查 `source/_drafts/<slug>.md` 与 `source/_posts/<slug>.md` 是否已存在，写入使用 `fs.writeFile(..., { flag: 'wx' })` 原子防覆盖（不自动 `git push`）；
  4. 预览指引明确使用 `hexo server --draft`。

### 5.2 半自动发布包（CopyPack：Medium / Reddit / Hacker News）
- **手工登记外链安全校验**：用户填入的已提交 URL 强制校验 `protocol === 'https:'` 且主机名在对应平台白名单内（`medium.com`、`reddit.com`、`news.ycombinator.com`），防 `javascript:` XSS。
- **状态区分**：CopyPack 输出明确区分 `ready_to_submit`（字段齐全）与 `needs_input`（缺关键字段，仍保留复制功能并高亮待补项）。
- **Medium**：校验已通过活性探针的 `canonical_url` → 一键打开 `medium.com/p/import` 并复制 URL。
- **Reddit (`r/cpp`)**：标题 `<= 300`、零短链/裸付费/营销词预检 → 一键复制标题与 Markdown 正文 + 打开目标 Subreddit 发帖页。
- **Hacker News（双模式合规）**：
  - `Show HN` 模式：仅适用于可上手试用的开源项目/工具（如 `drogon-skills` / `fulla`），校验 `Show HN: ` 前缀与 `<= 80` 字符标题；
  - `HN Story` 模式：适用于技术博客文章分享，禁止加 `Show HN:` 前缀；
  - **评论合规红线**：严禁生成可直接复制粘贴的 AI 完整评论，`_hn.md` 与 CopyPack 仅展示 **3~5 条人工手写提纲要点**，明确提醒由作者用自己的话手写回复。

---

## 6. Phase A 验收与必测清单（含实盘冒烟）

1. **真实 API Key 冒烟先行**：在 Phase A 编码完成后，先用真实 `DEVTO_API_KEY` 跑通 1 次最小闭环：新建草稿（`published: false`）→ 不带 `published` 更新草稿 → 分页 `/me/all` 对账 → 验证 `Json::Value({{"status", "ok"}})` 行内代码与代码块在 Dev.to 预览原样显示。
2. **自动化单测必覆盖项**：
   - 国内存量文章指纹回归测试（新增海外字段后，空字段文章 SHA-256 100% 不变）；
   - 已创建成功但响应超时，重启进程后通过 SQLite `PENDING_RECONCILE` 恢复并完成分页对账；
   - 草稿超过 30 条且目标位于第 2 页时分页对账命中；
   - 同标题多篇草稿不自动绑定，返回多候选列表交人工选择；
   - 同一文章并发提交两次，仅产生一条远端草稿记录；
   - 远端状态未知或查询失败时拒绝执行 `PUT`；远端已发布时拒绝降级且 `PUT` 永不带 `published` 字段；
   - 仅修改 `tags`、`description` 或 `canonicalUrl` 时指纹变化并正确触发 `update_draft`；
   - 围栏代码、行内代码（含 `Json::Value({{"status", "ok"}})`）、普通正文裸 `{{`、`{% embed %}` 四类模板场景分别断言正确渲染。
