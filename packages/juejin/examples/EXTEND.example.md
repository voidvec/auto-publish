# EXTEND.md 示例（多账号与平台扩展规范）

本文件对齐 `zhihu-publish v1.1` / `csdn-publish v1.1` 的扩展配置约定，用于向 MCP 客户端与 Agent 说明本机多账号与安全发布边界。

## 账号隔离

- 默认账号：`default`（读取 `JUEJIN_COOKIE` 或 `~/.juejin-publish/accounts/default.json`）
- 自定义别名：如 `indie`（读取 `JUEJIN_COOKIE_INDIE` 或 `~/.juejin-publish/accounts/indie.json`）
- POSIX 凭据文件权限必须为 `0600`；严禁将 Cookie/Token 写入仓库或 MCP 配置 JSON。

## 发布安全红线

1. 默认 `dryRun=true` 与 `mode=draft`，公开发布必须经过人工双重确认。
2. 若使用 Playwright 辅助获取登录态，调试端口必须绑定 `127.0.0.1`。
3. 分类/标签缺失、未同步、超期（>7 天）或未命中白名单时一律 Fail-closed（Exit Code 3）。
4. 写操作强制串行（Semaphore permits=1），配合令牌桶（1~2 req/s, burst 2）、AIMD 降速与 60s 心跳。
5. 正文严禁微信号导流、二维码引导、短链/付费外链与夸大极限词。
