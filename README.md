# auto-publish Monorepo (v0.1.0)

零重依赖 ESM 多平台自动化草稿发布 Monorepo（要求 **Node.js `>=22.13.0`**，使用内置 `node:sqlite`）。围绕“**只读原稿 + 先预检后推草稿 + 人工终审**”设计，提供统一 `pub` CLI、本地 Studio WebUI、stdio MCP Server 与集中式 `policies/` 合规规则。

> **合规声明**：本仓库**不包含**任何 `JimLiu/baoyu-skills` 或 `Wechatsync`（GPL-3.0）上游源码；`wechat-adapter`、`zhihu`、`csdn` 仅提供外部调用封装、桥接与契约实现。CLI 默认 `--dry-run`，所有实盘通道仅写入草稿箱，禁止自动公开发布。

## 目录结构

```text
auto-publish/
├── package.json                  # npm workspaces: ["packages/*"], engines: node >=22.13.0
├── .gitignore                    # 忽略 config/、.env、ledger.json、.cache/、chrome-profile/、node_modules/
├── README.md
├── docs/                         # Studio/Agent 与海外发布架构演进文档
├── packages/
│   ├── publisher-core/           # 通用底座（错误码、脱敏、沙箱、Frontmatter 解析、SQLite WAL 台账、租约/熔断锁、Wechatsync 桥、诊断）
│   ├── juejin/                   # 掘金实盘适配器（分类/标签白名单、草稿写入、ImageX 5 步 SigV4 图床上传）
│   ├── devto/                    # Dev.to 海外实盘适配器（canonical/series/tags/AI 声明校验、模板保护、分页对账）
│   ├── hexo/                     # Hexo 自有博客安全草稿导出器（原子 wx 写入、防路径穿越/保留名、disableNunjucks）
│   ├── copypack/                 # Medium / Reddit / Hacker News 半自动发布包与外链白名单校验
│   ├── wechat-adapter/           # 微信公众号薄壳实盘封装（自动探测本机 baoyu-post-to-wechat skill，api/browser 模式）
│   ├── zhihu/                    # 知乎适配器 + 两跳外链白名单 + Wechatsync 桥接契约
│   ├── csdn/                     # CSDN 适配器 + 加权标题长度校验 + 顶部 <!-- --> 注释剥离 + --enable-toc + Wechatsync 桥接
│   ├── studio/                   # 本地 WebUI 控制台（127.0.0.1 + Token + 独立静态资源）+ PublishService 编排 + stdio MCP Server
│   └── cli/                      # 统一总入口 `pub <platform|hexo|copypack|studio|mcp> ...`
├── policies/                     # common / juejin / zhihu / csdn / wechat / devto / copypack 合规规则
├── skills/auto-publish/SKILL.md  # Agent MCP 操作手册与权限红线
├── examples/                     # 脱敏配置模板（EXTEND / MCP client）
└── test/                         # 跨平台契约、Phase 1~3 / Phase A~B、ImageX、WeChat、Wechatsync 与对抗修复测试
```

## 统一 Exit Code 约定（0 ~ 5）

| Exit Code | 名称 | 含义 |
| --- | --- | --- |
| `0` | `OK` | 执行/预检成功 |
| `1` | `ERROR` | 未预期错误或参数错误 |
| `2` | `AUTH_FAILED` | 鉴权失败（启动探针 5s 超时、401/403、凭据权限过宽，触发平台熔断锁） |
| `3` | `POLICY_BLOCKED` | Fail-closed 合规/白名单/CDP 安全红线阻断 |
| `4` | `RATE_LIMITED` | 重试耗尽后的限流错误（HTTP 429） |
| `5` | `RECONCILE_REQUIRED` | 账本 `PENDING_RECONCILE`、僵尸任务回收或平台锁定时需人工核验解锁 |

## 常用命令

```bash
# 1. 链接本地 workspace（零外网依赖）
npm install

# 2. 运行全部测试（跨平台 + juejin）
npm test

# 3. 统一 CLI 离线冒烟测试
npm run smoke

# 4. 启动本地 Studio WebUI（仅监听 127.0.0.1:4318，自动读取 .env）
npm run studio

# 5. 启动 stdio MCP Server（仅暴露 8 个安全工具，高危操作限 WebUI 人工执行）
npm run mcp
```

## 安全与权限边界（MCP vs WebUI）

- **MCP（Agent 可调用）**：`studio_list_articles`、`studio_probe_platforms`、`studio_preview_draft`、`studio_push_draft`（强制携带 `previewHashes`、单次批量上限 5 篇且串行、强制草稿模式）、`studio_get_batch_status`、`studio_list_records`、`studio_export_hexo_draft`（默认 `dryRun: true`、禁止 `force` 覆盖）、`studio_generate_copypack`（严格离线只读）。
- **仅限 WebUI 人工操作**：解锁平台熔断锁（`LOCKED`）、处理 `PENDING_RECONCILE` 分页对账、解绑已失效 `draft_id`、覆盖已公开发布文章、人工登记外链、Dev.to Canonical 强制回填、修改源目录沙箱路径与默认设置。

## Windows Git Bash 注意事项

- 在 Git Bash 中传入以 `/` 开头的参数时，MSYS 可能自动将其转换为 Windows 路径；可前置 `MSYS_NO_PATHCONV=1`。
- Windows 下 POSIX `0600` 位不具备完整隔离语义，`publisher-core` 会输出警告而非硬阻断；请使用 NTFS ACL 保护本地凭据文件。
- 如启用 Chrome 136+ 隔离 Profile，务必显式指定独立 `--user-data-dir` 并锁定 `--remote-debugging-address=127.0.0.1`。
