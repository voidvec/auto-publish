# PressKit Publish — Public Architecture Overview

This public repository provides generic, dry-run-first publishing guards, offline Listing Kit generation (`listing-guide.md` + `listing-manifest.json`), fail-safe official API adapter skeletons, and circuit-breaker primitives.

- Credentials and sessions MUST reside outside the repository root (OS Keychain or user-controlled config).
- GPL-3.0 browser sync tools are never bundled.
- External `Listing Kit` templates can be injected via `--templates-dir` or `PRESSKIT_SKILLS_DIR`; a minimal built-in placeholder template keeps CI fully offline and self-contained.
- **Manual Listing Kit Catalog (`@presskit/listing-kit`)**: covers 7 domestic manual platforms (`mianbaoduo`, `afdian`, `xiaobot`, `bilibili`, `douyin`, `wechat_channels`, `xiaohongshu` manual-only) and 1 overseas manual platform (`x_twitter` manual-only), exposed via `pub listing-kit` and Studio read-only endpoints (`GET /api/listing-kit/platforms`, `POST /api/listing-kit/preview`).
- **Fail-Safe Official API Skeletons (`@presskit/listing-kit/official-adapters`)**: protocol builders and `--dry-run` CLI entries (`pub youtube`, `pub creem`, `pub gumroad`, `pub leanpub`) that default to draft/`private` and block live outbound publishing unless a unit-test `mockTransport` is explicitly injected.
