# auto-publish Studio & Agent 对话式自动化发布架构设计（v1.1 修订版）

> **文档说明**：本版本为 `v1.0` 的工程与安全修订版（保留 `v1.0` 供对照），已合入对抗评审确认的全部 **真 P0 安全与一致性修复**、**Node 22 原生 `node:sqlite`（WAL）统一存储** 以及 **YAGNI 架构瘦身**，并明确界定暂缓项以保障主线快速交付。
> **运行基线**：`engines.node >= 22.13.0`（Windows / macOS / Linux 原生全兼容，零第三方数据库或 C++ 扩展编译依赖）。

---

## 0. v1.0 → v1.1 核心变更与评审裁决表

| 维度 | v1.0 原设计 | v1.1 修订决策 | 裁决理由 |
| --- | --- | --- | --- |
| 持久化与多进程并发 | 手写 `ledger.json` + `.lock` 文件锁 | **升级为 Node 22 原生 `node:sqlite`（WAL + `busy_timeout=5000`）** | 零外部依赖，跨 Windows/macOS/Linux 原生支持 ACID 与多进程并发，彻底消灭 `studio` 与 `mcp` 脑裂及文件覆盖 |
| 账本主键与覆盖绑定 | 以内容 `fingerprint` 做主键、`overrides` 绑 `rawFingerprint` | **实体主键改为 `(platform, source_key)`**；`content_hash` 降级为属性；`overrides` 绑定 `source_key` | 彻底解决“改 1 个错别字即重复建草稿、绕过 `PENDING_RECONCILE` 锁、临时配置全丢”的根因 |
| `wechatsync-bridge` 安全性 | Windows 下 `shell: true` + `-t title` | **彻底禁用 `shell: true`**，标题写入临时编译 `.md` 首行 H1，通过 `process.execPath` 直启 JS 入口 | 根除 Windows `cmd.exe` 命令注入与 C++ 标题中 `&`/`|`/`<`/`>` 导致的命令行截断 |
| 本地 WebUI 防护 | 仅绑定 `127.0.0.1:4318` | **新增 `Host` 白名单 + `Origin` 同源校验 + 启动一次性随机 Token** | 30 行代码防住恶意网页 CSRF 与 DNS Rebinding |
| 路径与图片沙箱 | 未约束 `markdownPath` 与图片魔数 | **`sources.json` 目录 `realpath` 沙箱校验 + 图片扩展名/魔数校验** | 防止越权读取并外泄本机任意敏感文件 |
| 熔断机制（YAGNI） | 内存三态熔断器 + 120s 自动 `HALF_OPEN` | **简化为 SQLite 持久化 `platform_locks` + 人工点击「重新检测并解锁」** | 单人创作者工具不需要后台自动试探，持久化锁定跨重启有效且更防风控 |
| 进度推送与 MCP 协议（YAGNI） | SSE 事件流 + HTTP `/mcp` + `stdio` MCP | **砍掉 SSE（改 1s 普通 HTTP 轮询）与 HTTP `/mcp`（仅保留 `stdio` MCP）** | 减半复杂度、缩小本地攻击面，刷新页面不丢任务进度 |
| 多平台 `previewHash` 与 `5xx` | 单平台定义与多平台参数不一致；`5xx` 可重试 | **返回 `previewHashes: Record<platform, hash>` + `batchPreviewHash`**；掘金创建草稿 `5xx` 直接转 `PENDING_RECONCILE` | 契约完全对齐，杜绝 `5xx` 盲目重试产生重复草稿 |
| **明确暂缓（不阻塞主线）** | — | **掘金 ImageX 实盘图片上传**、**`wechat-adapter` 实盘封装** | 首周宣发稿无本地图且已有 Fail-closed 兜底；公众号已有 `baoyu-post-to-wechat` 独立工作流 |

---

## 1. 整体三层架构（瘦身定稿版）

```mermaid
flowchart TB
  subgraph Upstream["上游内容源（只读沙箱挂载）"]
    U1["Google Drive 本地同步目录\n(05-国内宣发与首周文章/)"]
    U2["本地项目 / 课程目录"]
  end

  subgraph Entry["双入口同源（零重叠协议）"]
    UI["packages/studio WebUI\n127.0.0.1:4318 (REST + 1s 轮询)\nHost/Origin/Token 校验"]
    AG["对话式 Agent\npub mcp (仅 stdio JSON-RPC 2.0)\n+ skills/auto-publish/SKILL.md"]
  end

  subgraph Core["共享编排与存储层"]
    SVC["PublishService\n(状态机 / 沙箱 / 超时 / 平台内串行)"]
    META["MetadataResolver\n(只读 3 级解析 + 临时编译)"]
    POL["PolicyGate\n(Fail-closed 合规 + 白名单)"]
    DB[("node:sqlite (WAL)\n~/.auto-publish/auto-publish.db\nrecords / overrides / locks / jobs / audit")]
  end

  subgraph Drivers["下游平台执行层（默认草稿箱）"]
    D1["packages/juejin\n(掘金草稿 API)"]
    D2["packages/zhihu\n(Wechatsync shell:false 桥接)"]
    D3["packages/csdn\n(Wechatsync shell:false 桥接)"]
    D4["packages/wechat-adapter\n(外部工具入口，暂缓实盘)"]
  end

  U1 & U2 -->|realpath 只读扫描| SVC
  UI --> SVC
  AG --> SVC
  SVC --> META --> POL
  SVC <--> DB
  SVC --> D1 & D2 & D3 & D4
```

### 跨平台兼容性说明（Windows / macOS / Linux）

- **`node:sqlite` 原生跨平台**：Node.js `>= 22.13.0` 已在 Windows、macOS（arm64/x64）、Linux（glibc/musl）官方发行版中默认内置 `node:sqlite`（无需 `--experimental-sqlite` 参数，无需 `node-gyp` 或 Python 编译环境）。
- **数据库路径红线**：SQLite 文件必须放在本机本地文件系统（默认 `~/.auto-publish/auto-publish.db`，对应 Windows `%USERPROFILE%\.auto-publish\auto-publish.db`、macOS/Linux `$HOME/.auto-publish/auto-publish.db`），**严禁放入 Google Drive / OneDrive / NFS / SMB 同步或网络盘**，确保 WAL 共享内存文件（`-wal` / `-shm`）在所有系统下稳定可靠。
- **跨平台 `source_key` 规范化**：将已注册 `sourceId` 与文件相对路径（统一转为 POSIX `/` 分隔符）拼成逻辑主键 `source_key = "${sourceId}:${posixRelPath}"`（例如 `drogon-week1:01-首周第1篇_Drogon_C++20异步4大隐蔽坑_掘金.md`），彻底屏蔽 Windows `D:\` 与 macOS `/Users/...` 绝对路径差异。

---

## 2. 统一 SQLite 数据模型（`~/.auto-publish/auto-publish.db`）

启动时自动执行 `PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;`。

### 2.1 `publish_records`（发版记录与实体幂等主表）

- **主键**：`PRIMARY KEY (platform, source_key)`（实体验证，改原稿 1 个字不会丢 `draft_id` 或绕过核验锁）
- **核心字段**：
  - `platform TEXT NOT NULL`（`juejin` / `zhihu` / `csdn` / `wechat`）
  - `source_key TEXT NOT NULL`（逻辑路径键）
  - `source_path TEXT NOT NULL`（当前本机绝对路径，供展示与只读打开）
  - `title TEXT NOT NULL`
  - `raw_hash TEXT NOT NULL`（原稿字节 SHA-256）
  - `content_hash TEXT NOT NULL`（最近一次成功编译推送的内容 SHA-256）
  - `state TEXT NOT NULL`（`DRAFT` / `PUBLISHED` / `PENDING_RECONCILE` / `FAILED`）
  - `draft_id TEXT`（始终为字符串，保护 64 位雪花 ID）
  - `draft_url TEXT`（WebUI 一键打开草稿箱编辑页直达链接）
  - `article_id TEXT`
  - `last_error TEXT`（脱敏后的错误摘要）
  - `created_at TEXT NOT NULL`、`updated_at TEXT NOT NULL`、`reconciled_at TEXT`

### 2.2 `article_overrides`（非侵入临时覆写表）

- **主键**：`PRIMARY KEY (platform, source_key)`（绑定文章实体而非内容哈希，修改原稿后临时标题/分类/标签/摘要不丢失）
- **核心字段**：`overrides_json TEXT NOT NULL`（`{ title?, category?, tags?, briefContent?, coverImage?, enableToc?, aiDisclosure? }`）、`updated_at TEXT NOT NULL`。

### 2.3 `platform_locks`（持久化平台锁，替代三态熔断器）

- **主键**：`PRIMARY KEY (platform)`
- **核心字段**：
  - `status TEXT NOT NULL`（`ACTIVE` / `LOCKED`）
  - `reason_code TEXT`（`AUTH_FAILED` / `AUTH_OR_CAPTCHA_REQUIRED` / `RATE_LIMITED`）
  - `reason_message TEXT`（脱敏提示，如“知乎触发验证码，请在独立 Chrome 过完验证后点击解锁”）
  - `locked_at TEXT`、`unlocked_at TEXT`

### 2.4 `publish_jobs`（异步任务进度表，支撑 1s 轮询）

- **主键**：`job_id TEXT PRIMARY KEY`
- **核心字段**：`batch_id TEXT`、`platform TEXT`、`source_key TEXT`、`stage TEXT`（`QUEUED` / `RESOLVING` / `PRECHECKING` / `PUSHING` / `DONE` / `FAILED` / `PENDING_RECONCILE`）、`exit_code INTEGER`、`preview_hash TEXT`、`draft_url TEXT`、`warnings_json TEXT`、`error_message TEXT`、`started_at TEXT`、`finished_at TEXT`。

### 2.5 `audit_logs`（脱敏审计日志表）

- **核心字段**：`id INTEGER PRIMARY KEY AUTOINCREMENT`、`ts TEXT`、`trace_id TEXT`、`job_id TEXT`、`platform TEXT`、`stage TEXT`、`exit_code INTEGER`、`duration_ms INTEGER`、`message TEXT`（写入前强制经 `redactSecrets()` 脱敏）。

---

## 3. 上下游连通与「一题多稿 / 一稿多投」双模式兼容

### 3.1 上游只读沙箱接入（`~/.auto-publish/sources.json`）

- 仅允许读取在 `sources.json` 显式登记的根目录内的 `.md` 文件；
- 每次读取前执行 `fs.realpath()`，校验真实路径严格位于某个已注册 `root` 的 `realpath` 之下，彻底拦截 `../` 路径穿越与符号链接逃逸；
- 本地图片引用同步执行目录沙箱校验 + 扩展名白名单（`.png/.jpg/.jpeg/.webp/.gif`）+ 文件头魔数校验，防止利用 Markdown 图片语法外泄非图片本地文件。

### 3.2 「一题多稿」与「一稿多投」自然兼容

- 扫描目录列表时，根据文件名后缀（`*_掘金.md`、`*_知乎.md`、`*_CSDN.md`）或顶部注释 `平台：...` 自动标记**推荐平台**并默认勾选；
- 用户仍可在 WebUI 自由勾选/取消任意平台（兼容一稿多投），也可以按默认推荐逐篇一键推草稿（兼容一题多稿）。

### 3.3 下游 `DraftDriver` 统一接口与 `Wechatsync` 安全调用

- **`wechatsync-bridge.mjs` 安全改造**：
  1. 彻底移除 `shell: true` 与 `-t title` 命令行拼接；
  2. 将最终标题直接写入 `.cache/compiled/<platform>-<hash>.md` 首行 `# <title>`（若正文尚未含 H1）；
  3. 在 Windows/macOS/Linux 统一优先解析本地已安装的 `@wechatsync/cli` JS 入口路径，直接通过 `spawn(process.execPath, [cliJsPath, 'sync', compiledPath, '-p', platform], { shell: false })` 执行（零 `cmd.exe` 介入，彻底根除注入与特殊字符截断）。
- **掘金写接口安全边界**：
  - 保留 `429` 退避重试；
  - 对创建草稿（`article_draft/create`）遇到的 **HTTP `5xx` 或网络超时**，一律不自动重试，直接写入 `PENDING_RECONCILE`（Exit Code `5`）。

---

## 4. 状态流转、安全防护与正确性保障

### 4.1 确定性状态机与 `previewHashes` 契约对齐

1. **预检阶段（`previewDraft`）**：
   - 对用户选中的 `platforms[]` 逐一执行只读解析 + 合规门禁，为每个平台生成独立的 `previewHashes[platform] = sha256(platform + source_key + canonicalCompiledPayload)`，并生成聚合 `batchPreviewHash = sha256(sortedEntries)`；
   - 若某平台命中 `platform_locks.status === 'LOCKED'` 或 `publish_records.state === 'PENDING_RECONCILE'`，预检阶段直接清晰标出阻断原因与解锁按钮。
2. **推送阶段（`pushDraft`）**：
   - 必须传入 `previewHashes`（或 `batchPreviewHash`）核验，确保推出去的内容与用户确认的预检结果逐字节一致；
   - 跨平台隔离执行（一个平台失败/锁定不影响其它已勾选平台），同平台内通过 `Semaphore(1)` 串行排队；
   - 命中 `content_hash` 未变化且已有 `draft_id` 时，默认跳过或按需走 `update_draft`，不新建重复草稿。

### 4.2 本地 WebUI 安全基线（`127.0.0.1:4318`）

- **仅绑定回环网卡**：`server.listen(4318, '127.0.0.1')`；
- **启动一次性随机 Token**：每次 `npm run studio` 生成 32 字节随机 `STUDIO_TOKEN`，终端打印带 Token 的本地启动入口，首次访问校验后写入 `HttpOnly; SameSite=Strict` 同源 Cookie；
- **`Host` 与 `Origin` 强校验**：所有 `/api/*` 请求必须满足 `Host` 为 `127.0.0.1:4318` 或 `localhost:4318`，且写请求（`POST`/`PUT`/`DELETE`）必须携带同源 `Origin` 与有效 Token，彻底防死 DNS Rebinding 与跨站 CSRF。

---

## 5. 异常锁定、可观测性与分层超时机制

### 5.1 统一 Exit Code `0~5` 与持久化平台锁

| Exit Code | 类别 | 自动重试 | 平台锁动作 | 账本状态 |
| --- | --- | --- | --- | --- |
| `0` | `OK` | — | 保持 `ACTIVE` | `DRAFT` |
| `1` | `ERROR` | 不重试 | 不锁定 | `FAILED` |
| `2` | `AUTH_FAILED` | **禁止** | **写 `platform_locks = LOCKED`** | 不覆盖旧草稿状态 |
| `3` | `POLICY_BLOCKED` | 不重试 | 不锁定 | 不写入草稿记录 |
| `4` | `RATE_LIMITED` | 按 `Retry-After` 最多 3 次 | 耗尽后提示冷却 | `FAILED` |
| `5` | `RECONCILE_REQUIRED` | **禁止** | 验证码/`403`/`30003` 时**写 `LOCKED`** | **写 `PENDING_RECONCILE`** |

- **人工解锁与一键合并恢复**：在 WebUI 中，当平台处于 `LOCKED` 时直接展示合并按钮 **「我已处理，重测并继续」**（点击后先跑 1 次 `probeHealth()`，通过即自动解锁并顺手继续推草稿，消除“先解锁再重推”的两步摩擦）；MCP 端对应 `studio_unlock_platform`。

### 5.1.1 友好诊断与用户操作指引契约（`ActionableDiagnosis`）

所有失败（CLI / WebUI / MCP）均由 `publisher-core` 统一映射为结构化诊断对象（绝不把原始堆栈或生硬英文报错直接甩给用户），WebUI 渲染为带步骤清单和快捷按钮的诊断卡片，Agent 直接据此一步步引导用户处理：

```json
{
  "errorCode": "WECHATSYNC_BRIDGE_UNREACHABLE",
  "title": "未检测到 Wechatsync 本地桥接",
  "cause": "独立 Chrome（publish-pilot）窗口未启动，或 Wechatsync 扩展未开启本地桥接",
  "steps": [
    "运行启动命令打开独立 Chrome（publish-pilot）窗口",
    "确认 Wechatsync 扩展已启用且本地桥接开关已打开",
    "核对 .env 中的 WECHATSYNC_TOKEN 与扩展内一致"
  ],
  "quickAction": { "type": "probe_and_retry", "label": "我已打开，重测并继续" },
  "copyCommand": "Start-Process chrome.exe -ArgumentList '--user-data-dir=D:\\work\\chrome-profiles\\publish-pilot'"
}
```

| 故障场景 | 错误码 | 友好标题与清晰指引 | WebUI / Agent 快捷操作 |
| --- | --- | --- | --- |
| 忘了开独立 Chrome / Wechatsync 未连上 | `WECHATSYNC_BRIDGE_UNREACHABLE` / `MISSING_WECHATSYNC_TOKEN` | **独立浏览器或 Wechatsync 桥接未就绪**：提示启动 `publish-pilot` 窗口并检查桥接开关与 `.env` Token | 「一键复制 Chrome 启动命令」+「我已打开，重测并继续」 |
| 掘金 Cookie 过期 / `401` | `JUEJIN_AUTH_FAILED` | **掘金登录态已失效**：提示在浏览器重新登录掘金并更新 `.env` 中的 `JUEJIN_COOKIE`（不改原稿） | 「打开掘金创作者中心」+「我已更新，重测并继续」 |
| 触发验证码 / 滑块 / `403` / `30003` | `AUTH_OR_CAPTCHA_REQUIRED` | **平台触发风控/滑块验证，已自动暂停防加重风控**：提示去独立 Chrome 打开对应创作者中心完成一次人工验证 | 「打开平台创作者中心」+「已过验证，重测并继续」 |
| 推送超时 / 掘金 `5xx` | `LEDGER_PENDING_RECONCILE` | **远端响应超时，草稿可能已生成**：为防重复建稿已临时锁定，请先点开草稿箱看一眼 | 「打开草稿箱核对」+「确认已生成（标记草稿）」/「未生成（解锁重推）」 |
| 合规或白名单拦截（Exit 3） | `POLICY_BLOCKED` | **直接指出违规行号 / 词条 / 非白名单标签**（如“标签 `Drogon` 不在白名单，建议替换为 `C++`、`人工智能`、`后端`”） | WebUI 一键填入建议值临时覆写（不改原稿）并重新预检 |

### 5.2 分层超时预算与级联取消

| 环节 | 默认超时 | 超时处理 | 是否允许自动重试 |
| --- | --- | --- | --- |
| 平台健康探针 (`probeHealth`) | `5,000 ms` | 返回不健康，阻断进入写入 | 仅人工点击重测 |
| 分类/标签白名单拉取 | `10,000 ms` | 回退至 `last-good` 快照（7 天宽限） | 1 次退避 |
| 掘金单次草稿 HTTP 写入 | `15,000 ms` | `AbortController.abort()` → `PENDING_RECONCILE` | **禁止** |
| Wechatsync 外部推送（知乎 / CSDN） | `45,000 ms` | 终止子进程（Windows 辅以进程树清理）→ `PENDING_RECONCILE` | **禁止** |
| 批量任务总截止时间（Batch Deadline） | `180,000 ms` | 取消尚未开始的排队 Job，进行中的按单步超时收尾 | 不重试 |

### 5.3 轻量可观测性

- **前端 1s 轮询**：点击推送后立即返回 `batchId` 与 `jobIds[]`，前端每 `1000ms` 轮询 `GET /api/batches/:batchId`，展示每个平台的阶段灯、耗时、脱敏错误与「打开草稿箱」直达按钮；刷新浏览器不丢进度。
- **审计查询**：WebUI「发版记录」每条记录可展开查看对应的 `audit_logs` 脱敏轨迹。

---

## 6. 极简 WebUI 与 `stdio` MCP 契约

### 6.1 WebUI 两页极简体验

1. **「发布草稿」页**：
   - 左栏：只读文章列表（按目录筛选、搜索、文件名自动识别推荐平台徽章）；
   - 右栏：自动解析出的标题/摘要/分类/标签（支持临时微调，醒目标注「仅本次生效，不改原稿」）+ 平台勾选与健康/锁定状态灯 + 「预检」/「一键推送到草稿箱」按钮 + 实时轮询进度条与「打开草稿箱」直达按钮。
2. **「发版记录」页**：
   - 直接查询 SQLite `publish_records`，按时间倒序展示文章名、平台、状态、草稿 ID，提供 **「打开草稿箱编辑」**、**「重新推送（幂等更新）」**、**「人工核验解锁」**（仅 `PENDING_RECONCILE` 显示）及 **「查看脱敏日志」**。

### 6.2 `stdio` MCP Tool 清单（与 WebUI 共用 `PublishService` + SQLite）

> **权限边界修订说明**：本节原列出的 `studio_reconcile_record` 与 `studio_unlock_platform` 已在 `docs/overseas-publish-architecture-v1.3.md` §6 中正式收回，MCP 仅开放 6 个只读/预检/推草稿/查状态工具，所有高危恢复动作仅限 Studio WebUI 人工点击。

| Tool 名称 | 入参 | 核心返回 |
| --- | --- | --- |
| `studio_list_articles` | `sourceId?`, `query?` | `sourceKey`、解析标题、推荐平台、最近推送状态 |
| `studio_probe_platforms` | `platforms?` | 各平台健康灯、`platform_locks` 状态 |
| `studio_preview_draft` | `sourceKey`, `platforms[]`, `overrides?` | 每平台编译结果、合规校验、`previewHashes`、`batchPreviewHash` |
| `studio_push_draft` | `sourceKey`, `platforms[]`, `previewHashes`, `overrides?` | `batchId`、各平台 `state`/`draftId`/`draftUrl`/`exitCode` |
| `studio_list_records` | `platform?`, `state?`, `limit?` | `publish_records` 列表（含可点击 `draftUrl`） |
| `studio_reconcile_record` | `platform`, `sourceKey`, `resolution`, `remoteId?` | 解锁后的记录状态 |
| `studio_unlock_platform` | `platform` | 探针复检结果与平台锁状态 |

---

## 7. 三阶段落地路线与验收门禁

1. **轻量 Phase 1.5（仅清真 P0，不碰 ImageX/公众号实盘）**：
   - `package.json` 升级 `engines.node >= 22.13.0`；
   - 在 `publisher-core` 落地 `SqliteStore`（`node:sqlite` WAL + 5 张表）统一掘金/知乎/CSDN 账本与实体主键 `(platform, source_key)`；
   - 修复 `wechatsync-bridge.mjs`（移除 `shell: true` 与 `-t` 拼接）+ 掘金创建草稿 `5xx` 转 `PENDING_RECONCILE` + `sources.json` `realpath` 沙箱与图片魔数校验。
2. **Phase 2（`PublishService` + 极简本地 WebUI `packages/studio`）**：
   - 实现 `PublishService`、平台锁、分层超时、`127.0.0.1:4318`（Host/Origin/Token 校验）REST API 与两页极简 WebUI（1s 轮询 + 发版记录一键直达草稿箱）。
3. **Phase 3（`stdio` MCP + `skills/auto-publish/SKILL.md`）**：
   - 将 `PublishService` 暴露为标准 `stdio` MCP Server（`pub mcp`），升级 `SKILL.md`，实现「对话式 Agent 触发发布 + WebUI 实时看到发版记录并一键打开草稿箱」完整闭环。
