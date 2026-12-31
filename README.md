# PressKit Publish (`presskit-publish`)

**Local-first, fail-safe multi-platform publishing and storefront listing center for technical authors, open-source maintainers, and independent course creators.**

`presskit-publish` (formerly `auto-publish`) is the open-source distribution engine of the **PressKit** solo technical publishing suite. Built as a zero-heavy-dependency Node.js ESM monorepo (**Node.js >= 22.13.0** with built-in `node:sqlite`), it unifies article drafting, offline manual Listing Kits, and fail-safe official API skeletons under one strict safety principle:

> **Read-only source manuscripts · Preflight before write · Draft/Private by default · Human final approval.**

---

## Where `presskit-publish` Fits in PressKit

PressKit is organized as a modular 4-repository family connected exclusively by stable file contracts (no cross-repository source imports):

| Repository | Visibility | Role in PressKit |
| --- | --- | --- |
| `presskit-agent` | Private | Local-first DAG orchestration runtime, constrained role agents, HITL approval gates, and control-plane UI |
| `presskit-skills` | Private | Centralized skills, writing presets, JSON Schemas (SSOT), and plain-text Listing Kit templates |
| `presskit-video` | Private | Multi-platform (`16:9` / `9:16`) and multi-theme programmatic code-driven video engine |
| **`presskit-publish`** *(this repo)* | **Public (MIT)** | **Unified publishing & storefront listing center for articles, videos, and digital books/products** |

`presskit-publish` is completely usable standalone without the other repositories.

---

## Three Delivery Tracks

### 1. Article Distribution (Domestic & Overseas)
- **Juejin (`@auto-publish/juejin`)**: Live draft creation/update, taxonomy whitelist preflight, and 5-step ByteDance ImageX SigV4 image uploader with single-flight STS caching.
- **Dev.to (`@auto-publish/devto`)**: Forem API v1 draft writer (omits `published`), Liquid/Forem template protection, paginated `/me/all` reconciliation, and minimal canonical URL backfill.
- **Hexo (`@auto-publish/hexo`)**: Atomic `wx` draft exporter for owned static blogs (`posts/:abbrlink/`), path/reserved-name/overlap guards, and `disableNunjucks` protection.
- **CopyPack (`@auto-publish/copypack`)**: Offline semi-automated publishing packs and community-culture guardrails for Medium, Reddit, and Hacker News.
- **WeChat Official Account (`@auto-publish/wechat-adapter`)**: Defaults to safe `inline_html_paste`; optional external command wrapper for locally installed `baoyu-post-to-wechat` (no upstream source bundled).
- **Zhihu & CSDN (`@auto-publish/zhihu`, `@auto-publish/csdn`)**: Two-hop link allowlist, CSDN weighted title-length validation, leading `<!-- -->` stripping, optional `@[toc]`, and shell-free Wechatsync bridge contracts with cross-process SQLite mutex (no GPL-3.0 source bundled).

### 2. Offline Listing Kits (`@presskit/listing-kit`)
Zero-outbound-network manual listing bundles (`listing-guide.md` + `listing-manifest.json`) exposed via `pub listing-kit` and the Studio WebUI read-only preview tab:
- **Domestic (7 platforms)**: `mianbaoduo`, `afdian`, `xiaobot` (`column_distribution_only`), `bilibili`, `douyin`, `wechat_channels`, and `xiaohongshu` (strictly manual-only; blocks external redirects and NFKC/zero-width diversion CTAs).
- **Overseas (1 platform)**: `x_twitter` (strictly manual-only; blocks `api_draft`).

### 3. Fail-Safe Official API Skeletons (`@presskit/listing-kit/official-adapters`)
Protocol builders and `--dry-run` CLI entries with live outbound publishing blocked by default (`LIVE_PUBLISH_BLOCKED_IN_SKELETON`, exit code `3`) unless an explicit unit-test `mockTransport` is injected:
- **YouTube Data API v3 (`pub youtube`)**: Explicitly enforces `status.privacyStatus = "private"` and `paidProductPlacementDetails.hasPaidProductPlacement = false`.
- **Creem (`pub creem`)**: `/v1/products` (draft) + `/v1/files` with mandatory 64-hex SHA-256 verification and `manual_service` block.
- **Gumroad (`pub gumroad`)**: API v2 + 4-step S3 upload plan, `PUT /v2/products/:id` `files[]` full-overwrite guard, and non-idempotent `/v2/files/complete` ambiguous-error → `PENDING_RECONCILE` (`exitCode: 5`).
- **Leanpub (`pub leanpub`)**: Paid-author plan guard, explicit `confirmPublish` guard for publish jobs, and `3/min` sliding-window rate limiter (`exitCode: 4`).

---

## Quick Start

```bash
# 1. Install local workspace links (zero external runtime dependencies)
npm ci

# 2. Run the full offline test suite (cross-platform + juejin + v2.2 adapters)
npm test

# 3. Run the unified CLI offline smoke test
npm run smoke

# 4. Launch the local Studio WebUI (loopback only: 127.0.0.1:4318)
npm run studio

# 5. Launch the constrained stdio MCP server (8 safe tools only)
npm run mcp
```

### Common CLI Commands

```bash
# List all registered subcommands
node packages/cli/bin/pub.mjs list

# List all supported manual Listing Kit platforms
node packages/cli/bin/pub.mjs listing-kit --json

# Generate dry-run Listing Kits from a JSON payload or Markdown article
node packages/cli/bin/pub.mjs listing-kit --input ./listing.json --platform all --dry-run --json

# Write Listing Kits to disk explicitly (supports Unicode/Chinese paths)
node packages/cli/bin/pub.mjs listing-kit --input ./listing.json --platform domestic --out ./dist/listing-kit --no-dry-run --json

# Preview a fail-safe official API payload (--dry-run default; --no-dry-run is fail-closed)
node packages/cli/bin/pub.mjs youtube --input ./video-payload.json --dry-run
```

---

## Repository Layout

```text
presskit-publish/
├── package.json                  # npm workspaces: ["packages/*"], engines: node >=22.13.0
├── policies/                     # Centralized channel & compliance policies (JSON)
├── packages/
│   ├── publisher-core/           # Shared core: exit codes, redaction, SQLite WAL ledger, locks, circuit breaker, atomic report writer
│   ├── listing-kit/              # @presskit/listing-kit (offline Listing Kits + fail-safe official API skeletons)
│   ├── juejin/                   # Juejin live draft writer + 5-step ImageX SigV4 uploader
│   ├── devto/                    # Dev.to Forem API v1 adapter + template guard + reconcile
│   ├── hexo/                     # Hexo safe draft exporter
│   ├── copypack/                 # Medium / Reddit / Hacker News semi-automated CopyPacks
│   ├── wechat-adapter/           # WeChat default inline_html_paste + external baoyu-post-to-wechat wrapper
│   ├── zhihu/                    # Zhihu two-hop allowlist + Wechatsync bridge contract
│   ├── csdn/                     # CSDN weighted title check + Wechatsync bridge contract
│   ├── studio/                   # Local 127.0.0.1 WebUI + PublishService + 8-tool stdio MCP server
│   └── cli/                      # Unified CLI entry point (`pub`)
├── docs/                         # Public architecture & channel compliance guides
├── examples/                     # Sanitized configuration & MCP client templates
├── skills/auto-publish/SKILL.md  # Agent MCP operating manual (kept at legacy path for compatibility)
└── test/                         # Full offline test suite + public-repo hygiene scans
```

> **Compatibility note**: Internal npm workspace scopes (`@auto-publish/*` alongside `@presskit/listing-kit`) and the local user state directory (`~/.auto-publish/`) are intentionally preserved for backward compatibility with existing scripts and SQLite ledgers.

---

## Unified Exit Codes (`0` – `5`)

| Exit Code | Constant | Meaning |
| --- | --- | --- |
| `0` | `OK` | Dry-run preflight or execution succeeded |
| `1` | `ERROR` | Unexpected runtime or argument error |
| `2` | `AUTH_FAILED` | Authentication failure (401/403, probe timeout, insecure credential permissions) |
| `3` | `POLICY_BLOCKED` | Fail-closed compliance, allowlist, path-safety, or skeleton live-publish block |
| `4` | `RATE_LIMITED` | Rate limit exhausted (HTTP 429 or Leanpub `3/min` window) |
| `5` | `RECONCILE_REQUIRED` | Ambiguous non-idempotent outcome (`PENDING_RECONCILE`), zombie lease recovery, or locked platform requiring human verification |

---

## Security, Compliance & Permission Boundaries

- **MCP vs. WebUI**: The `stdio` MCP server exposes only **8 safe tools** (`studio_list_articles`, `studio_probe_platforms`, `studio_preview_draft`, `studio_push_draft`, `studio_get_batch_status`, `studio_list_records`, `studio_export_hexo_draft`, `studio_generate_copypack`). Destructive or high-risk actions (unlocking platforms, reconciling `PENDING_RECONCILE`, unbinding remote drafts, updating already-published posts, forcing overwrites, or modifying settings) are restricted to the local loopback WebUI (`127.0.0.1`, token + Host + Origin validated).
- **Zero Bundled GPL-3.0 / Upstream Code**: This repository does not bundle any `Wechatsync` (GPL-3.0) or `baoyu-skills` source code.
- **Credentials Out of Repo**: All API keys, tokens, cookies, and OAuth sessions must live outside the repository root (OS Keychain or gitignored local `.env`). Automated hygiene tests scan repository files for accidental secret, local-path, or license leaks.

---

## Windows Compatibility Notes

- All subprocess invocations use shell-free `spawnSync` / `spawn` (`shell: false`) and support Unicode / Chinese file paths.
- If you move or rename the local repository folder on Windows, re-run `npm ci` to rebuild NTFS workspace junctions under `node_modules/`.
- In Git Bash, prefix commands passing POSIX-like `/` arguments with `MSYS_NO_PATHCONV=1`.
- Protect local credential files using Windows NTFS ACLs (POSIX `0600` mode warnings are non-blocking on Windows).

---

## Documentation

- [Public Architecture Overview](./docs/ARCHITECTURE_PUBLIC.md) — cross-repo contracts, SQLite WAL state machine, circuit breaker, and security boundaries.
- [Channels & Compliance Matrix](./docs/CHANNELS_AND_COMPLIANCE.md) — per-platform delivery modes, hard guardrails, and custom Listing Kit template injection.
- [MCP Agent Operating Manual](./skills/auto-publish/SKILL.md) — tool contracts and human-in-the-loop boundaries for AI coding assistants.

## License

MIT
