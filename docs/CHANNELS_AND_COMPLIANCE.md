# Channels & Compliance Matrix

`presskit-publish` enforces channel-specific delivery modes and compliance guardrails declaratively in [`policies/channels.json`](../policies/channels.json) and in runtime validators under `packages/listing-kit/` and `packages/publisher-core/`.

## 1. Channel Delivery Matrix

| Channel | Track | Delivery Mode | Default Safety Behavior | Key Compliance Guardrails |
| --- | --- | --- | --- | --- |
| **Juejin** | Article | Live Draft API | Draft only (`--dry-run` default) | Taxonomy whitelist preflight; 5-step ImageX SigV4 upload; diversion CTA block |
| **Dev.to** | Article | Live Draft API | Draft only (omits `published`) | Liquid/Forem template guard; max 4 tags; paginated `/me/all` reconcile; canonical backfill gate |
| **Hexo** | Article | Local File Export | `--dry-run` default, atomic `wx` | Rejects UNC paths, reserved names, directory overlap, YAML injection; `disableNunjucks: true` |
| **WeChat Official Account** | Article | `inline_html_paste` (default) / External Wrapper | Draft only; external CLI optional | Zero bundled upstream source; magic-byte cover validation |
| **Zhihu** | Article | External Bridge Contract | `--dry-run` default | Two-hop link allowlist; AI disclosure ledger; cross-process SQLite mutex |
| **CSDN** | Article | External Bridge Contract | `--dry-run` default | Weighted title length <= 100; leading HTML comment stripping; optional `@[toc]` |
| **Medium / Reddit** | Article | Offline CopyPack | Read-only offline | Owned-domain canonical guidance; Reddit 4-space code blocks |
| **Hacker News** | Article | `manual_only` | Read-only outline (no copy button) | Explicit `delivery_mode: "manual_only"` required; universal 80-char title check; rejects `api_draft` |
| **Mianbaoduo / Afdian** | Storefront | `listing_kit_manual` | `--dry-run` default | Offline ZIP/PDF cashier workflow; preview PDF size check (`under_10mb`) |
| **Xiaobot** | Column | `listing_kit_manual` | `--dry-run` default | `column_distribution_only`; rejects `offline_zip_cashier` and `api_draft` |
| **Bilibili / Douyin / WeChat Channels** | Video | `listing_kit_manual` | `--dry-run` default | Manual creator-studio upload guides and checklists |
| **Xiaohongshu** | Social | `listing_kit_manual` | Strictly manual-only | Blocks `api_draft` (AI auto-posting restricted); blocks external URLs, bare domains, and NFKC/zero-width/spaced diversion CTAs |
| **X (`x_twitter`)** | Social | `listing_kit_manual` | Strictly manual-only | Blocks `api_draft`; permits manual Listing Kit or `disabled` |
| **ZSXQ (`zsxq`)** | Community | `disabled` | Blocked | Rejects any `delivery_mode !== "disabled"` and `offline_zip_cashier` |
| **YouTube Data API v3** | Video | Fail-Safe API Skeleton | `--dry-run` / `private` | Forces `status.privacyStatus = "private"` and `paidProductPlacementDetails.hasPaidProductPlacement = false` |
| **Creem** | Storefront | Fail-Safe API Skeleton | `--dry-run` / `draft` | `/v1/products` + `/v1/files`; mandatory 64-hex SHA-256 verification; forbids `product_type = "manual_service"` |
| **Gumroad** | Storefront | Fail-Safe API Skeleton | `--dry-run` / `published: false` | 4-step S3 upload; guards `PUT /v2/products/:id` `files[]` full overwrite; non-idempotent `/v2/files/complete` fails safe to `PENDING_RECONCILE` |
| **Leanpub** | Ebook | Fail-Safe API Skeleton | `--dry-run` / `preview` | Requires explicit `hasPaidAuthorPlan: true`; `publish` requires `confirmPublish: true`; `3/min` sliding-window rate limiter |

## 2. Customizing Listing Kit Templates

By default, `@presskit/listing-kit` renders a clean, self-contained Markdown guide so offline usage and CI require zero external files. To supply custom per-platform templates:

1. Pass `--templates-dir <dir>` to `pub listing-kit`, or set the `PRESSKIT_SKILLS_DIR` environment variable (templates are loaded from `<PRESSKIT_SKILLS_DIR>/templates/listing-kit/<platform>.md`).
2. Supported single-pass placeholders (never double-expanded): `{{title}}`, `{{platform}}`, `{{region}}`, `{{delivery_mode}}`, `{{dashboard_url}}`, `{{summary}}`, `{{compliance_note}}`, `{{checklist}}`, `{{files_list}}`.
3. Template paths are strictly confined inside the resolved `templatesDir` via `fs.realpathSync.native`.

## 3. Fail-Safe Official API Skeleton Policy

All four official API adapters in `packages/listing-kit/src/official-adapters.mjs` are protocol skeletons:

- Calling them via CLI defaults to `--dry-run` and outputs a redacted request plan without touching the network.
- Passing `--no-dry-run` without an injected unit-test `mockTransport` fails closed with `LIVE_PUBLISH_BLOCKED_IN_SKELETON` (`exitCode: 3`).
- Real credentials are never echoed in request descriptors (`<REDACTED_*>` placeholders only).
