# PressKit Publish — Public Architecture Overview

`presskit-publish` is the public, standalone publishing and storefront listing engine of the PressKit 4-repository family (`presskit-agent`, `presskit-skills`, `presskit-video`, `presskit-publish`). It is designed around deterministic preflight checks, read-only source handling, and draft/private-first delivery.

## 1. Cross-Repository File Contracts

Repositories in the PressKit family never import source code across repo boundaries. `presskit-publish` interacts with upstream stages solely through stable, versioned file artifacts:

1. **Listing Input Contract (`listing.json` or Markdown with frontmatter)**: Consumed by `pub listing-kit` and Studio `POST /api/listing-kit/preview` to render per-platform manual guides (`listing-guide.md`) and structured manifests (`listing-manifest.json`).
2. **External Template Injection (`--templates-dir` or `PRESSKIT_SKILLS_DIR`)**: Optional plain-text Listing Kit templates can be injected from an external skills directory (validated with `fs.realpathSync.native` against directory traversal). A minimal built-in template keeps CI and standalone usage 100% offline.
3. **Atomic Publish Report (`dist/reports/publish.json`)**: Written via `writePublishReportAtomic` (`packages/publisher-core/src/report-writer.mjs`) using a unique `.tmp` sibling, `fsyncSync`, bounded exponential backoff retries on Windows `EPERM`/`EBUSY`/`EACCES`, and guaranteed `.tmp` cleanup on failure.

## 2. Idempotent SQLite Ledger & Reconciliation State Machine

All automated article draft flows share a single local SQLite database (`node:sqlite`, `WAL` mode, `busy_timeout = 5000`, enforced by `packages/publisher-core/src/sqlite-pragmas.mjs`):

- **Entity Keying**: Records are keyed by `(platform, source_key)` so editing an article updates its existing remote draft rather than creating duplicates.
- **Non-Idempotent Failure Handling**: Whenever an endpoint with unknown commit state fails ambiguously (for example, HTTP 502/504, socket hang-up, or timeout on draft creation or Gumroad `/v2/files/complete`), the system marks the item `PENDING_RECONCILE` (`exitCode: 5`) and refuses blind retries until a human verifies the remote state.
- **Lease & Exclusive Platform Groups**: Concurrent pushes acquire time-bounded leases; cross-process browser-bridge channels (`zhihu`, `csdn`) share an exclusive mutex group.

## 3. Circuit Breaker Separation (`401` vs. Risk Controls)

`CircuitBreaker` (`packages/publisher-core/src/circuit-breaker.mjs`) strictly separates authentication expiration from anti-bot/risk signals:

- **`401` / `auth_expired`**: Does **not** trip the 24-hour risk circuit breaker; surfaces `EXIT_CODES.AUTH_FAILED` (`2`) so the user can re-authenticate and resume.
- **`403` / `429` / `captcha` / `rate_limit`**: Trips a cooldown circuit breaker after consecutive risk failures (`threshold = 2`, default cooldown 24h) and automatically resets the risk counter once cooldown expires.

## 4. Security & Isolation Boundaries

- **Loopback Studio WebUI**: `packages/studio/src/server.mjs` binds exclusively to `127.0.0.1`, validates `Host` and `Origin` (including exact port), enforces a per-run random `studioToken` (`HttpOnly; SameSite=Strict` cookie or `x-studio-token` header), and strictly allowlists `overrides` on read-only preview routes.
- **Constrained `stdio` MCP Server**: Exposes exactly 8 read/preflight/draft tools (`packages/studio/src/mcp-server.mjs`). Unlocking platforms, reconciling `PENDING_RECONCILE`, unbinding remote drafts, forcing overwrites, and modifying settings remain WebUI human-only.
- **Filesystem & Path Hardening**: Listing Kit output writes verify `fs.realpathSync.native` and `fs.lstatSync` to reject symlink escapes, Windows reserved device names (`CON`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`), NTFS Alternate Data Streams (`:`), and control characters.
- **Zero Bundled Secrets or GPL-3.0 Source**: Credentials must reside outside the repository root. Automated unit tests run static hygiene scans across repository files and block `globalThis.fetch` to verify offline guarantees.
