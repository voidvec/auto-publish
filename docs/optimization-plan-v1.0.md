# auto-publish 全面优化方案与执行计划（v1.1 — 经多 Agent 对抗性评审定稿）

> **背景**：截至 `2297c00`（2026-12-27），`auto-publish` 已完成国内 4 平台（掘金/知乎/CSDN/公众号）、海外 Phase A（Dev.to 全自动草稿）与 Phase B（Hexo 导出 + Medium/Reddit/HN CopyPack + Canonical 回填）、Studio WebUI 重构及 stdio MCP Server，全量 66 项自动化单测全绿。
> 本文档在 v1.0 草案基础上，完整吸纳 **3 个独立评审 Agent（架构与安全 / 用户体验与感官 / 可靠性与测试）** 的对抗性审查意见，形成最终施工蓝图。

---

## 1. 多 Agent 对抗性评审汇总与修订决议

### 1.1 架构与安全对抗评审结论

| 编号 | 级别 | 发现问题 | 精准定位 | 修订决议（已纳入施工） |
| --- | --- | --- | --- | --- |
| **SEC-1** | 阻断 | `generateCopyPack` + `verifyLive: true` 未校验 `canonicalUrl` 域名归属，且 `probeCanonicalUrl` 使用 `redirect: 'follow'` + 无上限 `res.text()`，存在任意 HTTPS SSRF、302 降级内网探测与 OOM 风险 | `publish-service.mjs:1872-1882`, `packages/devto/src/policy.mjs:98-116` | 1. MCP `studio_generate_copypack` **强制写死 `verifyLive: false`**（不暴露该参数）；<br>2. WebUI 路径调用探针前先用 `validateManualRegisteredUrl('hexo', ...)` 校验同源；<br>3. `probeCanonicalUrl` 改用 `redirect: 'manual'`（拒绝跨源/降级重定向）并限制响应体读取上限 ≤ 256 KB |
| **SEC-2** | 阻断 | `packages/hexo/src/index.mjs:529` 写的是 `if (lastHash && onDiskHash !== lastHash && !force)`，当 `existingRecord` 无 `content_hash`（如来自外链登记）时完全绕过覆盖保护 | `packages/hexo/src/index.mjs:514-534` | 立即修复为 `if ((!lastHash || onDiskHash !== lastHash) && !force)`；MCP `studio_export_hexo_draft` 严格默认 `dryRun: true` 且硬编码 `force: false`，不暴露 `force`/`hexoRepoDir` |
| **SEC-3** | 阻断 | CLI（`cli:/abs/path`）与 Studio（`<sourceId>:<relPath>`）的 `sourceKey` 生成规则不一致，导致台账分裂、去重与对账失效 | `cli/src/index.mjs:189, 315`, `studio/src/sources.mjs:88` | CLI 增加 `resolveCliSourceKey()`：未传 `--source-key` 时优先匹配已配置 `sources` 目录推导同款 `sourceKey`，否则回退 `cli:` |
| **SEC-4** | 阻断 | `zhihu`/`csdn` 超时预算 45s，但 `publish-service.mjs:1412` 租约 `leaseMs` 仅 30s 且无续租，活任务会被误回收为僵尸 | `publish-service.mjs:101, 1412` | Studio 与 CLI 对 `zhihu`/`csdn` 统一设置 `leaseMs = Math.max(timeoutMs + 30_000, 75_000)`，并接入 `exclusivePlatformGroup: ['zhihu', 'csdn']` |
| **SEC-5** | 重要 | 静态资源路由若做前缀拼接有路径穿越风险；且 `ui.html` 含内联事件处理器，不可用 `<script type="module">` | `server.mjs:93-139`, `ui.html:207+` | 静态路由采用硬编码精确匹配 `Map`（仅 `/assets/studio.css`、`/assets/studio.js`，仅 `GET`，需 Host+Token 鉴权、禁 `?token=`），补 `Cross-Origin-Resource-Policy: same-origin` 与 `X-Frame-Options: DENY`；使用 classic `<script src="/assets/studio.js" defer>` |
| **SEC-6** | 重要 | `pruneCompiledCache` 若异步 fire-and-forget，会误删在途推送文件并在 Windows 单测引发 `EBUSY`；需防符号链接 | `wechatsync-bridge.mjs:219-266` | 在 `finally` 中 `await pruneCompiledCache(...).catch(() => {})`；传入 `excludeFileName` + `minKeepAgeMs = 10 * 60_000` 保护在途任务；用 `lstat` 校验 `isFile() && !isSymbolicLink()` |

### 1.2 用户体验与感官人体工学评审结论

| 编号 | 级别 | 发现问题 | 精准定位 | 修订决议（已纳入施工） |
| --- | --- | --- | --- | --- |
| **UX-1** | 高优 | 诊断卡片仅处理 `probe_and_retry` 与 `open_reconcile`，**完全忽略 `edit_overrides` 与 `retry`**（导致 P0-2 新卡片无操作按钮），且可修复拦截误用刺眼红底 | `ui.html:753-779` | 扩展 `renderDiagnosisCard()` 支持 `edit_overrides`（展开元信息并聚焦高亮 `#ov-title`）与 `retry`；新增冷静琥珀色 `.diag-card.fixable` |
| **UX-2** | 高优 | 覆写表单缺少实时字数/CSDN 加权字节计数器；且编辑 `#ov-title`/`#ov-tags`/`#ov-brief` 后未清空 `state.lastPreview`（导致提交陈旧哈希） | `ui.html:846-850, 938-941, 1050-1066` | 统一绑定覆写 `input` 监听：立即失效 `state.lastPreview = null`，并实时显示 CSDN 加权长度（`Y/100`）、掘金标签（`N/3`）/摘要（`N/100`）、Dev.to 摘要（`N/160`）/标签（`N/4`）、HN 标题（`N/80`）徽章 |
| **UX-3** | 高优 | 切换「设置」Tab 无条件 `loadSettings()` 静默丢失未保存修改；切换文章未清 `pollTimer` 导致跨文章结果串台且缺少 `try/catch` | `ui.html:527-540, 615-635, 1074-1100` | `settingsDirty` 时跳过覆盖并增加「放弃修改」按钮；切换文章/模式时隔离并清理 `pollTimer`；`pollBatch` 补 `try/catch` 与完成汇总 Toast |
| **UX-4** | 高优 | 关键按钮缺少 Loading/防连点状态；`PUSHING` 状态静止无呼吸反馈 | `ui.html:862-865, 1017-1086` | 抽取 `withButtonBusy()` 防连点与进度文案；为 `.pill.info.pulsing` 加柔和呼吸点动画 |
| **UX-5** | 中优 | 国内与海外视觉无区分；侧边栏未 Sticky 且单条卡片过高；平台卡片点击热区偏小 | `ui.html:8-14, 57, 591-612, 826-836` | 海外模式启用青绿色系（`--overseas: #0f766e`）+ 顶部色条；侧边栏 Sticky + 紧凑 2 行截断卡片；平台卡片整块 `<label>` 可点 |
| **UX-6** | 中优 | 缺键盘快捷键与 `:focus-visible` 焦点环；窄屏 Header/表格/设置网格溢出；缺 `tabular-nums` | `ui.html:21-25, 120-135, 176-179` | 增加 `⌘K`/`/` 搜索、`Esc` 清空、`⌘S` 保存设置；统一 `:focus-visible`；Header 折行 + `.table-wrap` 横向滚动 + `tabular-nums` |
| **UX-7** | 中优 | CLI 报错未附带 `diagnosis`；诊断标题拼接英文 slug（如 `juejin鉴权失败`）；死 CSS `.stepper` 残留；复制/封面图/Toast 细节 | `cli/src/index.mjs:488-492`, `diagnosis.mjs:149, 252`, `ui.html:89-101, 1599` | `diagnosis.mjs` 增加中文平台名映射；CLI 错误 JSON 附加 `diagnosis`；移除死 CSS；优化复制 `已复制 ✓`、封面图 `onerror` 与 Toast 无障碍/错误延长停留 |

### 1.3 可靠性、跨平台与测试对抗评审结论

| 编号 | 级别 | 发现问题 | 精准定位 | 修订决议（已纳入施工） |
| --- | --- | --- | --- | --- |
| **REL-1** | 阻断 | `PolicyBlockedError` 硬编码 `this.code = 'POLICY_BLOCKED'`，若 `diagnosis.mjs` 仅判 `err.code === 'WECHATSYNC_CONTENT_REJECTED'` 将成为死代码 | `errors.mjs:34-43`, `wechatsync-bridge.mjs:302-307` | `diagnosis.mjs` 同时检查 `code === 'WECHATSYNC_CONTENT_REJECTED' \|\| issues.some(i => i.code === 'WECHATSYNC_CONTENT_REJECTED')`，单测端到端传入真实抛出异常验证 |
| **REL-2** | 阻断 | 新增 MCP 工具会击穿 `test/phase3-mcp.test.mjs:72-80, 364` 的 6 工具硬编码断言 | `test/phase3-mcp.test.mjs:61-80, 364` | 同步更新预期为 8 个安全工具（并扩展 `studio_list_records` 枚举含 Phase B），补充 Phase B 权限红线测试 |
| **REL-3** | 阻断 | 拆分 `ui.html` 会击穿 `test/adversarial-fixes.test.mjs:149-154` 并导致 XSS 静态检查失效 | `test/adversarial-fixes.test.mjs:149-154` | 同步更新测试同时扫描 `ui.html` 与 `public/studio.js`，并在 `phase2-studio.test.mjs` 补静态资源鉴权/路径穿越单测 |
| **REL-4** | 阻断 | 修改 workspace `package.json` 必须同步 `package-lock.json`，否则 CI `npm ci` 失败 | `package-lock.json` | 修改依赖后立即 `npm install` 同步锁文件并提交；CI 使用 `npm ci` |
| **REL-5** | 重要 | `pub csdn --dry-run --enable-toc`（无 `--markdown`）不能触发空标题阻断，否则击穿 `test/contracts.test.mjs:107` | `test/contracts.test.mjs:107` | 仅在 `article` 非空（传入 `--markdown`）时执行 `validateCsdnTitle` |
| **REL-6** | 重要 | H1 替换缺少 BOM 剥离、缩进 `@[toc]` 兼容；加权长度应使用 `codePointAt(0) > 127` + 统一单行 trim | `wechatsync-bridge.mjs:243-255`, `publish-service.mjs:1124` | 剥离 `\uFEFF`、放宽 `@[toc]` 后 `#` 前导空白；`computeWeightedTitleLength` 改用 `codePointAt(0) > 127` 并覆盖 Emoji/全角/BOM/`## H2` 单测 |
| **REL-7** | 重要 | Windows CI 缺少 `.gitattributes`，且 `phase2-studio`/`phase1.5-foundation` `fs.rm` 无重试易 `EBUSY`；`juejin` 子路径无 `exports` 勿盲目改包名 | `test/phase2-studio.test.mjs:272`, `packages/juejin/package.json` | 新增 `.gitattributes`（LF）；给 SQLite 测试 `fs.rm` 补 `maxRetries: 5`；P2-2 仅替换已导出根入口的 `@auto-publish/{devto,studio,hexo,copypack}` |

---

## 2. 最终执行计划与验收清单

### 阶段 1（P0 + 安全阻断修复 + CI）
1. 修复 `packages/publisher-core/src/transport/wechatsync-bridge.mjs`：BOM 剥离、回调替换防 `$` 转义、`@[toc]` 缩进兼容、安全 `pruneCompiledCache`（`lstat` + 10 分钟保护窗口 + `excludeFileName` + `finally await`）。
2. 增强 `packages/publisher-core/src/utils/diagnosis.mjs`：新增 `WECHATSYNC_CONTENT_REJECTED`（含 `issues` 匹配）与 `WECHATSYNC_SYNC_FAILED` 诊断卡片、中文平台名映射、对齐按钮文案。
3. 修复安全阻断项：`packages/hexo/src/index.mjs` 空 `lastHash` 覆盖保护、`packages/devto/src/policy.mjs` `probeCanonicalUrl` 防 SSRF/OOM。
4. 在 `packages/csdn/src/index.mjs` 导出共享 `computeWeightedTitleLength` 与 `validateCsdnTitle`。
5. 新增 `test/wechatsync-csdn-hardening.test.mjs`，加固现有测试的 Windows `fs.rm` 重试。
6. 新增 `.gitattributes` 与 `.github/workflows/ci.yml`（Ubuntu + Windows Node 22 矩阵）。

### 阶段 2（P1 架构解耦 + CLI/Studio 一致性 + MCP Phase B + 文档）
7. 拆分 `PublishService`（严格单向 DAG，100% 保留原有导出与实例方法签名）：
   - `packages/studio/src/service/constants.mjs`
   - `packages/studio/src/service/preflight.mjs`
   - `packages/studio/src/service/phase-b.mjs`（含 `generateCopyPack` 同源校验）
   - `packages/studio/src/publish-service.mjs`（修复 `zhihu`/`csdn` `leaseMs >= 75s`）
8. 拆分 `ui.html` 为 `ui.html` + `public/studio.css` + `public/studio.js`，更新 `server.mjs` 硬编码白名单静态路由与安全响应头；一并落地 **全部高优与中优 UX/感官改造**（UX-1 ~ UX-7）。
9. 统一 `packages/cli/src/index.mjs`：补全 `PLATFORMS`/`HELP`、`pub csdn` 接入共享标题校验、`pub zhihu`/`pub csdn` 迁至 `SqliteStore`（同款 `sourceKey` + `claimPushJob` 租约/互斥 + `--ledger` 兼容）、错误 JSON 附带 `diagnosis`。
10. 扩展 `packages/studio/src/mcp-server.mjs`：新增 `studio_export_hexo_draft`（默认 `dryRun: true`、剥离 `force`）与 `studio_generate_copypack`（强制 `verifyLive: false`），扩展 `studio_list_records` 枚举，更新 `test/phase3-mcp.test.mjs`。

### 阶段 3（P2 工程规范与文档同步）
11. 在 `packages/cli/package.json` 与 `packages/studio/package.json` 补全 `@auto-publish/hexo`、`@auto-publish/copypack` 依赖，消除跨包相对路径导入并执行 `npm install` 同步 `package-lock.json`。
12. 更新 `README.md`、根 `package.json` 描述与 `skills/auto-publish/SKILL.md`（去除硬编码本机路径、同步 Phase B 与 8 个 MCP 工具）。

### 阶段 4（全量自测与发起 PR）
13. 运行 `node --check packages/studio/src/public/studio.js`、`npm test`、`npm run smoke`，确认全部 0 失败。
14. 提交清晰分层的 commits，推送分支 `feat/optimization-p0-p2-hardening` 并通过 `gh pr create` 创建 Pull Request。
