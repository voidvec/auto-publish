# PressKit Publish — Public Architecture Overview

This public repository provides generic, dry-run-first publishing guards, offline `LISTING_GUIDE.md` generation, and circuit-breaker primitives.

- Credentials and sessions MUST reside outside the repository root (OS Keychain or user-controlled config).
- GPL-3.0 browser sync tools are never bundled.
- External `Listing Kit` templates can be injected via `--templates-dir` or `PRESSKIT_SKILLS_DIR`; a minimal built-in placeholder template keeps CI fully offline and self-contained.
