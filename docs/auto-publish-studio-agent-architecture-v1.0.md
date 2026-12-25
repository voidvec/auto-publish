# auto-publish Studio & Agent 对话式自动化发布架构设计（v1.0）

> 适用范围：`voidvec/auto-publish` Monorepo 第二步（极简本地 WebUI 控制台 `packages/studio`）与第三步（对话式 Agent / MCP / Skill 闭环）的整体工程设计。
> 基线前提：第一步已完成无侵入 `MetadataResolver`（只读原稿）、`packages/juejin` 实盘草稿写入、`packages/zhihu` 与 `packages/csdn` Wechatsync 外部桥接驱动及 `draftUrl` 落账本。

---

## 1. 设计目标与核心约束

1. **原始文档严格只读（Immutable Source Contract）**：所有扫描、元数据提取、注释剥离、摘要/标签适配仅在内存或 `.cache/compiled/` 临时编译目录执行，**绝不修改原始 `.md` 文件**（除非用户显式下达修正原稿指令）。
2. **双入口同源（WebUI + Agent 共享同一套 Service 与账本）**：
   - 用户在 WebUI 里点选文章、勾选平台、一键推草稿箱；
   - 或在对话式 Agent（Claude Code / Cursor / Gemini 等）中用自然语言触发；
   - 两者调用同一个 `PublishService`，写入同一份 `ledger.json` 与审计日志，发版记录 100% 同步。
3. **默认只进草稿箱 + 人工终审闭环**：每条发版记录保存可直达平台草稿编辑页的 `draftUrl`，点击一键在浏览器打开终审与发布；严禁无二次确认的自动公开发布。
4. **安全与零重依赖**：延续 Node 20+ 原生 ESM 架构，Local Server 严格绑定 `127.0.0.1`，不打包任何 GPL-3.0 上游源码，不将 Cookie/Token 暴露给 LLM 上下文或前端页面。

---

## 2. 整体三层架构设计

```mermaid
flowchart TB
  subgraph Upstream["上游内容源（只读挂载）"]
    U1["Google Drive 本地同步目录\n(05-国内宣发与首周文章/)"]
    U2["本地仓库 / 课程章节目录"]
    U3["外部 Skill 产出物\n(tech-course-creator 等)"]
  end

  subgraph Entry["交互层（双入口同源）"]
    UI["packages/studio\n极简本地 WebUI (127.0.0.1:4318)"]
    AG["对话式 Agent\n(SKILL.md + MCP Client)"]
  end

  subgraph Core["编排与服务层 (packages/studio / publisher-core)"]
    SVC["PublishService\n(任务编排 / 状态机 / 超时控制)"]
    META["MetadataResolver\n(只读 3 级解析 + 临时编译)"]
    POL["PolicyGate\n(Fail-closed 合规 + 白名单)"]
    CB["CircuitBreaker\n(平台级熔断器)"]
    LED["PublishLedger + AuditLog\n(ledger.json + audit.jsonl)"]
  end

  subgraph Drivers["下游平台执行层（草稿优先）"]
    D1["packages/juejin\n(掘金草稿 API)"]
    D2["packages/zhihu\n(Wechatsync 桥接)"]
    D3["packages/csdn\n(Wechatsync 桥接)"]
    D4["packages/wechat-adapter\n(baoyu-post-to-wechat)"]
  end

  U1 & U2 & U3 -->|只读扫描| SVC
  UI -->|REST + SSE| SVC
  AG -->|MCP stdio / local| SVC
  SVC --> META --> POL --> CB
  CB --> D1 & D2 & D3 & D4
  SVC <--> LED
```

### Monorepo 包边界规划

| 包名 | 职责 | 依赖关系 |
| --- | --- | --- |
| `packages/publisher-core` | 只读 `MetadataResolver`、`PublishLedger`、Exit Code `0~5`、`CircuitBreaker`、`TimeoutBudget`、脱敏 `AuditLogger`、Wechatsync 桥接执行器 | 零外部重依赖（Node 原生模块） |
| `packages/juejin` / `zhihu` / `csdn` / `wechat-adapter` | 各平台独立适配器，统一实现 `DraftDriver` 接口（`probeHealth()` / `precheck()` / `pushDraft()`） | 仅依赖 `publisher-core` |
| `packages/studio`（第二步新增） | 本地 HTTP/SSE Server（绑定 `127.0.0.1:4318`）+ 极简单页 WebUI + `PublishService` 编排内核 | 依赖 `publisher-core` 与各平台包 |
| `packages/cli` | 统一入口 `pub <platform>`、`pub studio`、`pub mcp` | 依赖 `studio` 与各平台包 |
| `skills/auto-publish/SKILL.md`（第三步升级） | 给 Agent 用的轻量工作流指令：如何发现稿件、预览确认、调用 MCP 推草稿与处理异常 | 无代码依赖，纯指令契约 |

---

## 3. 上下游如何连通

### 3.1 上游连通：只读内容源注册（Content Source Registry）

通过本地配置文件 `~/.auto-publish/sources.json`（不入 git）声明 1 个或多个只读目录：

```json
{
  "sources": [
    {
      "id": "drogon-week1",
      "name": "第一册首周宣发稿",
      "root": "D:/GoogleDrive/数字产品轻量化变现计划/现代 C++ 后端实战手册/05-国内宣发与首周文章",
      "include": ["**/*.md"],
      "exclude": ["**/node_modules/**", "**/.cache/**"]
    }
  ]
}
```

- **自动发现**：WebUI 打开时或 Agent 调用 `studio_list_articles` 时，实时扫描注册目录，按文件修改时间排序，自动识别文件名后缀建议平台（如 `*_掘金.md` 默认预选掘金、`*_知乎.md` 预选知乎、`*_CSDN.md` 预选 CSDN），同时允许用户自由勾选任意平台组合。
- **元数据零侵入补齐**：对每篇选中的 `.md`，`MetadataResolver` 按 `运行时覆盖 > YAML Frontmatter > 顶部 <!-- --> 注释头 > 首行 # H1` 顺序在内存中解析出 `title / category / tags / briefContent / coverImage`。用户在 WebUI 表单或 Agent 对话中的临时微调仅存入 `.cache/overrides/<rawFingerprint>.json`，**原始 `.md` 保持逐字节不变**。

### 3.2 下游连通：统一 `DraftDriver` 协议与草稿直达链接

所有平台适配器统一实现同一接口契约：

- `probeHealth({ signal, timeoutMs })`：返回 `{ platform, healthy, detail, checkedAt }`（例如：掘金探测登录态；知乎/CSDN 探测 `WECHATSYNC_TOKEN` 与桥接连通性）。WebUI 顶部和平台勾选框旁展示绿/黄/红状态灯。
- `precheck(compiledArticle, options)`：执行 Fail-closed 合规校验（短链、导流词、极限词、两跳白名单、分类/标签白名单）并生成 `previewHash = sha256(platform + compiledArticle)`。
- `pushDraft(compiledArticle, { previewHash, dryRun, signal, timeoutMs })`：仅写入草稿箱，返回标准结构 `{ draftId, draftUrl, platform, driver, warnings }`。

### 3.3 WebUI 与 Agent 的同源连通

- **共享账本与文件锁**：`PublishService` 通过原子写 + 本地锁文件（`.lock`）读写同一份 `~/.auto-publish/ledger.json` 与 `~/.auto-publish/audit.jsonl`。
- **双协议暴露**：
  - WebUI 通过本地 `127.0.0.1:4318` 的 `/api/*` 与 `/api/events`（SSE）实时订阅任务进度；
  - Agent 通过 `pub mcp --transport stdio`（或本地 `/mcp` 端点）调用同一批 Service 方法；
  - 无论谁触发推送，WebUI 的「发版记录」列表都会立即同步该条记录及「打开草稿箱」直达按钮。

---

## 4. 如何确保各环节功能正确流转

### 4.1 确定性单任务状态机（Per-Platform Job State Machine）

单次批量推送（1 篇文章 × N 个平台）拆分为 N 个独立的 `PublishJob`，每个 Job 严格按单向状态机流转：

```mermaid
stateDiagram-v2
  [*] --> QUEUED
  QUEUED --> RESOLVING: 只读读取原稿
  RESOLVING --> PRECHECKING: 生成 CompiledPayload + previewHash
  PRECHECKING --> BLOCKED_POLICY: 合规/白名单不通过 (Exit 3)
  PRECHECKING --> PUSHING: 预检通过 + 熔断器放行
  PUSHING --> DRAFT_CREATED: 远端返回 draftId / draftUrl (Exit 0)
  PUSHING --> FAILED_AUTH: 401 / Token 缺失 (Exit 2)
  PUSHING --> FAILED_RATE_LIMIT: 429 重试耗尽 (Exit 4)
  PUSHING --> PENDING_RECONCILE: 超时 / 验证码 / 30003 / 未知响应 (Exit 5)
  PENDING_RECONCILE --> DRAFT_CREATED: 人工核验 reconcile -> draft
  PENDING_RECONCILE --> QUEUED: 人工核验 reconcile -> reset
```

### 4.2 四重正确性防线

1. **双层 SHA-256 幂等键**：
   - `rawFingerprint = sha256(原始文件字节)`：用于判断原稿是否被作者修改；
   - `compiledFingerprint = sha256(platform + title + category + tags + brief + body)`：作为账本主键（`<platform>:<compiledFingerprint>`），同一份内容重复点击「推送」只会复用已有 `draftId` 走更新，绝不产生重复草稿。
2. **`previewHash` 确认绑定**：执行 `pushDraft` 前必须比对 `precheck` 生成的 `previewHash`，确保实际写出去的内容与用户在 WebUI/对话中看到并确认的预检结果逐字节一致。
3. **跨平台隔离 + 平台内串行**：勾选多个平台（如掘金 + 知乎 + CSDN）时，**平台间故障完全隔离**——例如知乎触发验证码熔断，不会影响掘金和 CSDN 已完成或待执行的草稿推送；同一平台内部严格走 `Semaphore(1)` 串行排队，避免并发抢占浏览器扩展或触发风控。
4. **`PENDING_RECONCILE` 硬门禁**：一旦某平台推送超时或返回不确定结果，账本立即锁定为 `PENDING_RECONCILE`，系统拒绝再次自动推送，必须在 WebUI 或 CLI 里人工打开草稿箱确认后点「标记已落草稿」或「解锁重置」。

---

## 5. 异常、熔断与可观测性设计

### 5.1 统一错误分类与处理策略（Exit Code `0~5`）

| Exit Code | 错误类别 | 典型触发场景 | 重试策略 | 熔断动作 | 用户指引 |
| --- | --- | --- | --- | --- | --- |
| `0` | `OK` | 预检或草稿写入成功 | — | 复位失败计数 | 显示「打开草稿箱」直达按钮 |
| `1` | `ERROR` | 参数缺失、文件不存在、外部 CLI 未安装 | 不重试 | 不熔断 | 提示修复本地路径或环境 |
| `2` | `AUTH_FAILED` | Cookie 过期、HTTP 401、`WECHATSYNC_TOKEN` 缺失 | **严禁重试** | **立即开启该平台熔断器** | 提示更新 `.env` 或重新登录独立 Chrome |
| `3` | `POLICY_BLOCKED` | 导流词、短链、非白名单外链、标签不在白名单 | 不重试 | 不熔断 | 高亮具体违规行号与修复建议 |
| `4` | `RATE_LIMITED` | HTTP 429 频率受限 | 按 `Retry-After` + AIMD 最多退避重试 3 次 | 耗尽后开启短期冷却熔断（120s） | 提示稍后再试 |
| `5` | `RECONCILE_REQUIRED` | 网络/桥接超时、滑块验证码、HTTP 403、`30003` 风控 | **严禁自动重试** | **立即开启该平台熔断器 + 写 `PENDING_RECONCILE`** | 提示人工打开独立浏览器接管并核验草稿箱 |

### 5.2 平台级熔断器（Per-Platform Circuit Breaker）

每个平台独立维护一个轻量状态机（`CLOSED` / `OPEN` / `HALF_OPEN`）：

- **立即熔断（Immediate Trip）**：命中 `AUTH_FAILED (2)` 或 `AUTH_OR_CAPTCHA_REQUIRED (5)`，瞬间切为 `OPEN`，阻断该平台队列中所有后续待发任务，避免高频试探加重账号风控。
- **计数熔断**：连续出现 `3` 次非策略类失败（如 `429` 或桥接断连），切为 `OPEN`，冷却窗口默认 `120s`。
- **恢复机制**：冷却到期后进入 `HALF_OPEN`，仅允许 `1` 次 `probeHealth()` 探针通过后恢复 `CLOSED`；人工在 WebUI 点击「我已重新登录 / 过完验证码，恢复该平台」时，先执行 `probeHealth()` 校验通过再手动复位。

### 5.3 可观测性三件套

1. **结构化脱敏审计日志（`~/.auto-publish/audit.jsonl`）**：
   - 每步状态变更追加一行 JSON：`{ ts, traceId, jobId, platform, stage, status, durationMs, exitCode, errorCode, draftUrl, message }`；
   - 所有写入强制经过 `redactSecrets()`，任何 Cookie、Token、Header 密钥绝不落盘。
2. **实时流式进度（WebUI SSE `/api/events`）**：
   - 前端点击推送后，实时看到每个平台的阶段灯与耗时（`解析 12ms -> 合规预检 8ms -> 推送草稿 3.2s -> 成功`），失败时直接展开脱敏诊断摘要与一键操作按钮（如「去草稿箱核验」「手动解锁」）。
3. **发版记录视图（基于 `ledger.json`）**：
   - 展示字段：时间、文章标题、原稿路径、平台徽章、状态标签（`草稿已创建` / `待人工核验` / `失败`）、`draftId`、**「打开草稿箱」直达按钮**、**「查看日志」**。

---

## 6. 整体超时机制与级联取消

为防止网络挂死、Wechatsync 扩展失联或子进程僵尸导致任务无限阻塞，系统采用 **「分层预算 + `AbortController` 级联取消 + 超时绝不盲目重试」** 机制：

### 6.1 分层超时预算表（可按配置覆写）

| 环节 | 默认超时 | 超时后行为 | 是否允许重试 |
| --- | --- | --- | --- |
| 平台健康探针 (`probeHealth`) | `5,000 ms` | 返回不健康状态，阻断进入写入阶段 | 仅手动重试 |
| 分类/标签白名单拉取 (`syncTaxonomy`) | `10,000 ms` | 回退至 `last-good` 本地快照（7 天宽限期） | 1 次退避 |
| 单张本地图片上传 (`uploadImage`) | `20,000 ms` | 标记该图失败，Fail-closed 阻断正文推送 | 幂等最多 2 次 |
| 掘金单次草稿 HTTP 写入 | `15,000 ms` | 强制 `AbortController.abort()` → 写 `PENDING_RECONCILE` (Exit 5) | **禁止自动重试** |
| Wechatsync 外部 CLI 推送（知乎 / CSDN） | `45,000 ms` | 杀子进程（`SIGTERM` → 3s 后 `SIGKILL`）→ 写 `PENDING_RECONCILE` (Exit 5) | **禁止自动重试** |
| 公众号外部工具调用 (`wechat-adapter`) | `60,000 ms` | 终止子进程 → 写 `PENDING_RECONCILE` (Exit 5) | **禁止自动重试** |
| 批量任务总截止时间（Batch Deadline） | `180,000 ms`（3 分钟） | 触发顶层 `AbortController`，取消所有尚未开始的排队任务，已开始的遵循单步超时收尾 | 不重试 |

### 6.2 关键防坑设计

- **心跳联动中止**：沿用 `publisher-core` 现有的 `HeartbeatMonitor`，长链路任务运行期间若鉴权心跳失效，立即触发 `heartbeat.signal.abort()` 级联中止后续请求。
- **超时 = 远端状态未知**：写草稿请求一旦超时，可能远端其实已经建好了草稿只是响应丢包。因此**严禁对写草稿超时做自动重试**，必须落 `PENDING_RECONCILE` 交给人眼在草稿箱核对一次，彻底杜绝重复草稿。
- **Windows 子进程树清理**：在 Windows 下通过 `spawn` 启动 `npx @wechatsync/cli` 时，超时清理需同时终止子进程树（辅以 `taskkill /T /F /PID` 兜底），防止孤儿 Node 进程残留占用 `9527` 端口。

---

## 7. 极简 WebUI 交互与 MCP 契约清单

### 7.1 WebUI 极简两页布局（零学习成本）

1. **主工作台（「发布草稿」）**：
   - **左栏**：只读文章列表（支持按目录筛选、关键词搜索、显示每篇最近推送过的平台小圆点）；
   - **右栏**：
     - 顶部展示自动解析出的标题、摘要、分类、标签（可展开临时微调，带醒目提示「仅本次生效，不修改原稿」）；
     - 中部勾选目标平台（掘金 / 知乎 / CSDN / 公众号），每项旁带实时健康灯；
     - 底部两个按钮：**「预检（Dry-Run）」** 和 **「一键推送到草稿箱」**，点击后下方直接滚动展示各平台实时进度与「打开草稿箱」按钮。
2. **「发版记录」Tab**：
   - 按时间倒序的干净表格，支持按平台/状态筛选；
   - 每条记录提供：**「打开草稿箱编辑」**（新标签打开 `draftUrl`）、**「重新推送（幂等更新）」**、**「人工核验解锁」**（仅 `PENDING_RECONCILE` 记录显示）。

### 7.2 第三步 Agent MCP Tool 契约（与 WebUI 完全同源）

| MCP Tool 名称 | 用途 | 关键入参 | 关键返回 |
| --- | --- | --- | --- |
| `studio_list_articles` | 列出上游已注册目录中的 `.md` 文章 | `sourceId?`, `query?` | 文章路径、解析标题、建议平台、历史推送摘要 |
| `studio_probe_platforms` | 检查各平台鉴权与桥接健康状态 | `platforms?` | 各平台健康灯、熔断器状态、缺失配置提示 |
| `studio_preview_draft` | 只读解析原稿并执行合规预检（不写远端） | `markdownPath`, `platforms[]`, `overrides?` | 编译后元信息、合规告警/阻断、`previewHash` |
| `studio_push_draft` | 推送草稿至指定平台（必须带 `previewHash`） | `markdownPath`, `platforms[]`, `previewHash`, `overrides?` | 每平台 `status`、`draftId`、`draftUrl`、`exitCode` |
| `studio_list_records` | 查询发版记录（含可点击草稿链接） | `platform?`, `state?`, `limit?` | 账本记录列表（含 `draftUrl`） |
| `studio_reconcile_record` | 人工核验后解锁 `PENDING_RECONCILE` 记录 | `recordKey`, `resolution` (`draft`/`published`/`reset`), `remoteId?` | 解锁后的账本状态 |

---

## 8. 实施与验收门禁

- **第二步（`packages/studio`）验收标准**：
  1. `npm run studio` 仅监听 `127.0.0.1:4318`，打开页面即可浏览上游目录中的 `.md` 文件；
  2. 选中无 YAML Frontmatter 的 `01-首周第1篇_Drogon_C++20异步4大隐蔽坑_掘金.md`，不改原稿一键推送到掘金草稿箱；
  3. 勾选知乎 + CSDN，一键推送到草稿箱，原稿字节哈希 100% 不变；
  4. 「发版记录」中每条记录均可一键打开对应平台的草稿编辑页；
  5. 模拟超时/401/验证码，验证平台熔断器立即生效、`PENDING_RECONCILE` 阻断盲目重试、日志无密钥泄露。
- **第三步（Agent + MCP + Skill）验收标准**：
  1. 在对话式 Agent 中输入自然语言指令，能自动完成「查稿件 → 预检 → 推草稿 → 返回可点击 `draftUrl`」闭环；
  2. Agent 推送生成的记录实时出现在 WebUI 的「发版记录」中，支持双向管理。
