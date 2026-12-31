---
name: presskit-publish
description: 多平台（掘金 / 知乎 / CSDN / 微信公众号 / Dev.to）安全自动化草稿发布助手。通过 stdio MCP（pub mcp）与本地 Studio 共用 SQLite 台账，严格遵循只读原稿、先预检后推草稿、单次批量上限 5 篇及人工终审红线。
---
# presskit-publish Agent 操作手册（Phase 3 MCP）

## 1. 启动与 MCP 客户端挂载

通过 `stdio` 协议挂载到 Claude Code / Cursor / Codex 等支持 MCP 的客户端（`stdout` 严格纯净 JSON-RPC，所有日志走 `stderr`）：

```json
{
  "mcpServers": {
    "presskit-publish": {
      "command": "node",
      "args": [
        "--env-file-if-exists=.env",
        "<path-to-presskit-publish>/packages/cli/bin/pub.mjs",
        "mcp"
      ],
      "cwd": "<path-to-presskit-publish>"
    }
  }
}
```

也可以在仓库根目录直接运行 `npm run mcp`。

## 2. 开放给 Agent 的 8 个 MCP 工具

| 工具名 | 用途 | 关键约束 |
| --- | --- | --- |
| `studio_list_articles` | 扫描只读源目录，列出 `sourceKey`、解析标题、推荐平台与历史推送状态 | 绝不修改原始 `.md` 文件 |
| `studio_probe_platforms` | 检查 `juejin / zhihu / csdn / wechat / devto` 凭据与平台锁状态 | `liveNetwork: true` 可做实网探活 |
| `studio_preview_draft` | 对指定 `sourceKey` 执行合规预检与编译，返回 `previewHashes` 与告警/错误 | 推草稿前**必须先调用** |
| `studio_push_draft` | 将文章推送到目标平台草稿箱（支持单篇或 `items[]` 串行批量） | **强制传入 `previewHashes`**；单次批量上限 **5 篇**；强制草稿模式，剥离 `allowUpdatePublished` |
| `studio_get_batch_status` | 查询 `batchId` 下各平台进度、`draft_url` 与诊断信息 | 与 WebUI 实时共享 SQLite |
| `studio_list_records` | 查询发版记录台账（可按 `platform` / `state` 过滤，含 Phase B 平台） | 返回草稿直达链接供人工终审 |
| `studio_export_hexo_draft` | 将文章安全导出到本地 Hexo 仓库 `source/_drafts/` | **默认 `dryRun: true`**；服务端硬编码 `force: false`，禁止覆盖磁盘已修改草稿 |
| `studio_generate_copypack` | 生成 Medium / Reddit / Hacker News 半自动发布包与合规检查 | **严格离线只读**（禁止外网探活），不修改原稿 |

## 3. 标准对话式发布流程（严格两步走）

1. **找文章 & 查状态**：先调 `studio_list_articles` 找到目标 `sourceKey`，必要时调 `studio_probe_platforms` 确认平台未锁定。
2. **先预检（必填）**：调 `studio_preview_draft({ sourceKey, platforms, overridesByPlatform? })`。
   - 若存在 `ERROR` 或 `diagnosis`，向用户清晰转述中文诊断与修复步骤，**不要强推**。
   - 若仅有 `WARN`（如标签自动规范化或未填 `canonical_url`），向用户说明后继续。
3. **推草稿箱**：携带上一步返回的 `previewHashes` 调用 `studio_push_draft`。批量推送时使用 `items` 数组，**单次最多 5 篇**，系统严格串行执行并自动续租。
4. **交付草稿链接**：把返回的 `draft_url` 交给用户人工终审并点击发布。

## 4. 权限边界与红线（高危动作仅限 WebUI 人工点击）

以下动作**严禁**由 Agent 越权执行，MCP 不会暴露对应工具；遇到此类场景时，请引导用户打开本地 Studio WebUI（运行 `npm run studio` 后在浏览器打开本机 `127.0.0.1:4318`）人工操作：

- 解锁平台熔断锁（`LOCKED`）
- 处理 `PENDING_RECONCILE`（一键分页对账、勾选候选草稿绑定、或确认未生成后解锁重推）
- 解绑已失效（404）的远端 `draft_id`
- 覆盖远端已公开发布的文章（`allowUpdatePublished`）
- 强制覆盖磁盘已修改的 Hexo 草稿（`force: true`）、人工登记外链与 Dev.to Canonical 强制回填
- 修改源目录沙箱路径、超时预算或平台默认设置
- 任何形式的公开发布（`published: true`）
