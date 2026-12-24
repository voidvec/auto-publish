---
name: auto-publish
description: 多平台（掘金 / 知乎 / CSDN / 微信公众号）安全自动化发布薄入口。默认 dry-run 与草稿优先，公开发布需双重确认。
---
# auto-publish Agent 薄入口

1. **查看支持平台**：`node packages/cli/bin/pub.mjs list`
2. **掘金预检（默认 dry-run）**：`node packages/cli/bin/pub.mjs juejin --markdown <article.md> --taxonomy .cache/juejin-taxonomy.json --dry-run`
3. **知乎 / CSDN 契约检查**：`node packages/cli/bin/pub.mjs zhihu --dry-run` / `node packages/cli/bin/pub.mjs csdn --dry-run --enable-toc`
4. **微信公众号薄壳调用**：`node packages/cli/bin/pub.mjs wechat --markdown <article.md> --dry-run`（需本地另行安装 `baoyu-post-to-wechat`）

安全红线：公开发布必须经人工双重确认；Playwright/CDP 调试端口必须锁定 `127.0.0.1`；严禁提交任何 Cookie/Token 或账本文件。
