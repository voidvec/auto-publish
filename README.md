# auto-publish Monorepo (v0.1.0)

零重依赖 Node 20+（兼容 Node 18 LTS / Bun）多平台自动化发布 Monorepo。已将原 `juejin-publish` MVP 中的通用底座抽离至 `@auto-publish/publisher-core`，并提供统一 `pub <platform>` 总入口 CLI、集中式 `policies/` 合规规则以及 `wechat-adapter` / `zhihu` / `csdn` 契约适配器。

> **合规声明**：本仓库**不包含**任何 `JimLiu/baoyu-skills` 或 `Wechatsync`（GPL-3.0）上游源码；`wechat-adapter`、`zhihu`、`csdn` 仅提供薄壳调用描述符、接口契约与空壳实现。默认全部 `--dry-run`，不会向任何外部平台发送写请求。

## 目录结构

```text
auto-publish/
├── package.json                  # npm workspaces: ["packages/*"]
├── .gitignore                    # 忽略 config/、.env、ledger.json、.cache/、chrome-profile/、node_modules/
├── README.md
├── packages/
│   ├── publisher-core/           # 通用底座（无平台私有逻辑）
│   ├── wechat-adapter/           # 外部 baoyu-post-to-wechat 薄壳调用适配器
│   ├── juejin/                   # 迁入的 juejin-publish MVP（依赖 @auto-publish/publisher-core）
│   ├── zhihu/                    # 知乎空壳适配器 + 两跳外链白名单 + AI 声明台账契约
│   ├── csdn/                     # CSDN 空壳适配器 + 顶部 <!-- --> 注释剥离 + --enable-toc
│   └── cli/                      # 统一总入口 `pub <platform> ...`
├── policies/
│   ├── common.json               # 公共语境极限词/短链/微信号词边界黑名单
│   ├── juejin.json               # 掘金分类/标签白名单规则
│   ├── zhihu.json                # 两跳白名单 + AI 声明台账规则
│   └── csdn.json                 # 站内专栏白名单参数化 + 顶部注释剥离
├── skills/auto-publish/SKILL.md  # 精简 Agent 薄入口示例
├── examples/                     # 脱敏配置模板
└── test/                         # 跨平台契约测试
```

## 统一 Exit Code 约定（0 ~ 5）

| Exit Code | 名称 | 含义 |
| --- | --- | --- |
| `0` | `OK` | 执行/预检成功 |
| `1` | `ERROR` | 未预期错误或参数错误 |
| `2` | `AUTH_FAILED` | 鉴权失败（启动探针 5s 超时、401/403、凭据权限过宽） |
| `3` | `POLICY_BLOCKED` | Fail-closed 合规/白名单/CDP 安全红线阻断 |
| `4` | `RATE_LIMITED` | 重试耗尽后的限流错误（HTTP 429） |
| `5` | `RECONCILE_REQUIRED` | 账本 `PENDING_RECONCILE` 或远端未挂载驱动需人工核验解锁 |

## 快速验证

```bash
# 1. 链接本地 workspace（零外网依赖）
npm install

# 2. 运行全部跨平台契约测试 + juejin 迁移单测
npm test

# 3. 统一 CLI 离线冒烟测试
npm run smoke
```

## Windows Git Bash 注意事项

- 在 Git Bash 中传入以 `/` 开头的参数时，MSYS 可能自动将其转换为 Windows 路径；可前置 `MSYS_NO_PATHCONV=1`。
- Windows 下 POSIX `0600` 位不具备完整隔离语义，`publisher-core` 会输出警告而非硬阻断；请使用 NTFS ACL 保护本地凭据文件。
- 如启用 Chrome 136+ 隔离 Profile，务必显式指定独立 `--user-data-dir` 并锁定 `--remote-debugging-address=127.0.0.1`。

## 本地初始化私有 Git 仓库建议步骤

```bash
git init
git add .
git status   # 确认未暂存 .env / config/ / ledger.json / .cache/ / chrome-profile/
git commit -m "chore: bootstrap auto-publish monorepo with publisher-core and juejin MVP"
# 如需推送至 GitHub 私有仓库，由你在本地手动创建后绑定 remote：
# git remote add origin git@github.com:<your-user>/auto-publish.git
# git push -u origin main
```
