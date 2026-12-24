# EXTEND.md 示例（多账号与平台扩展规范）

- 凭据统一通过环境变量或 POSIX `0600` 凭据文件隔离托管（Windows 使用 NTFS ACL 保护）。
- 所有平台默认 `dryRun=true` 与 `mode=draft`，公开发布必须经人工双重确认。
- Chrome 136+ 隔离 Profile 调试端口必须锁定 `127.0.0.1`，禁止绑定 `0.0.0.0` 或局域网地址。
- `policies/` 目录下集中维护公共与平台合规策略：`common.json`、`juejin.json`、`zhihu.json`、`csdn.json`。
