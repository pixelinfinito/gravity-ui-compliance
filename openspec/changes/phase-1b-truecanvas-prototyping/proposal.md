# Proposal

## Why

Even with Phase 1 gating `.canvas.tsx` files at pre-commit and CI, agents and designers prototyping in Truecanvas can still waste cycles triggering non-Gravity defaults (unapproved icon/shadcn MCP tools, Tailwind palette fallbacks, raw HTML Basics-panel insertions, missing companion kits in `libraries`, and unstyled Gravity components without a `<Provider>`). Delivering a separately versioned Truecanvas companion package gives `< 200 ms` live compliance feedback and Gravity-native token, icon, and multi-kit component authoring during prototyping without delaying or coupling the core gate to pre-1.0 Truecanvas churn.

## What Changes

- Publish the companion npm package `@pixelinfinito/gravity-ui-compliance-truecanvas`, pinned to the exact Truecanvas version verified in Phase 0 (`0.7.2` initially) as a peer dependency and exposing CLI extensions to `gravity-ui-lint`.
- Implement a fail-closed local MCP proxy (`gravity-ui-lint truecanvas-mcp`) with a pinned tool allowlist, immediate rejection of `install_library` and `add_shadcn_components`, Gravity semantic `get_design_tokens` interception, a `search_gravity_icons` tool backed by `@gravity-ui/icons/metadata.json` (with export-name fallback), post-call `< 200 ms` pure-AST validation across all mutating tools (including `redo`), file-snapshot rollback preserving concurrent human edits, and strict (default) vs. sketch (`--mode warn`) modes.
- Implement `gravity-ui-lint sync-registry --truecanvas` generating a committed, CODEOWNERS-protected `truecanvas-gravity.css` Tailwind v4 `@theme` bridge (`--color-*: initial;` plus resolved light/dark literal values for colors, radius, shadow, text sizes, and fonts) within Truecanvas's 40-file scan reach, automatically discovering installed v8-compatible UI `@gravity-ui/*` kits for `truecanvas.config.json#libraries`, warning on v7-only / React 18-capped kits (`markdown-editor`, `chartkit`, `blog-constructor`, `timeline`, `graph`), and pairing with CI staleness and MCP tool-list snapshot checks.
- Deliver the Phase 0-selected Gravity `<Provider>` / `data-theme` attribute theme-sync integration (path a, b, or c from ADR `0006`) and optional dev-only frame banner overlay for `gravity-ui-lint watch`.
- Ship the Truecanvas starter bundle (`truecanvas.config.json`, agent MCP configs wired to the proxy, `.gitignore` entry for `routeDir`, `"canvas"` npm script running Truecanvas + `watch`, Gravity-compliant starter `.canvas.tsx`) and `docs/truecanvas-prototyping.md`.

## Capabilities

### New Capabilities
- `truecanvas-mcp-proxy`: Fail-closed MCP proxy server over Truecanvas with pinned tool allowlist, competing-library tool blocking, Gravity token/icon-metadata tools, post-call pure-AST validation, snapshot-based rollback, strict/sketch modes, and CI tool-list drift detection.
- `truecanvas-token-bridge`: Gravity-to-Truecanvas CSS token bridge generator, multi-kit `libraries` discovery with v7-only compatibility warnings, CI staleness verification, attribute-based Gravity `<Provider>` theme wrapper, starter bundle, and prototyping documentation.
- `truecanvas-live-watch`: Live file watcher (`gravity-ui-lint watch`) and optional dev-only frame banner providing `< 200 ms` compliance feedback during human visual edits in Truecanvas.

### Modified Capabilities

## Impact

- Adds `packages/truecanvas` (`@pixelinfinito/gravity-ui-compliance-truecanvas`), Truecanvas starter templates, `docs/truecanvas-prototyping.md`, and prototyping CI checks (stale token bridge, MCP tool-list snapshot) to the reusable workflow.
- Gated on a `go` verdict in Phase 0 ADR `0006` and compatibility matrix ADR `0007` (`phase-0-verification-spikes`), and on `@pixelinfinito/gravity-ui-compliance` core registry/fast-path APIs from `phase-1-mvp-compliance-gate`.
- Explicitly preserves the security boundary: the MCP proxy and watch layer are fast feedback mechanisms only; Phase 1 pre-commit hooks, agent stop hooks, and CI remain the sole blocking gates.
