# Proposal: Slim Truecanvas Prototyping Integration

## Why

Teams prototyping Gravity UI screens in Truecanvas need their design-system package's components wired into `truecanvas.config.json#libraries`, a Gravity `<Provider>` synced to Truecanvas's `data-theme` attribute, `< 200 ms` live compliance feedback during visual editing, and a hard guarantee that Truecanvas code never enters production builds. Per [ADR 0008](../../../docs/adr/0008-policy-driven-engine.md), the MCP proxy, Tailwind v4 token bridge, bridge staleness check, and multi-kit `libraries` discovery are deferred to [`openspec/backlog.md`](../../backlog.md) until a consumer needs Tailwind or live sessions demonstrate agent misses that pre-commit, stop hooks, and `watch` do not catch.

## What Changes

- Publish `@pixelinfinito/gravity-ui-compliance-truecanvas` under `packages/truecanvas`, declaring an exact pinned `truecanvas` (`0.7.2`) peer dependency and registering `watch` with `gravity-ui-lint`.
- Rename the remaining non-Tailwind setup requirements from `truecanvas-token-bridge` to `truecanvas-setup`: `libraries` pointing at the policy's design-system package, attribute-driven Gravity `<Provider>` wrapper, a compliant starter canvas bundle, prototyping documentation, and a new requirement guaranteeing zero Truecanvas code in the consumer's production build.
- Retain `truecanvas-live-watch`: `gravity-ui-lint watch` running the policy-driven pure-AST fast path (`< 200 ms`) on `canvas/**/*.canvas.tsx` and linked pages plus an optional dev-only frame banner overlay.
- Include the single open Phase 1b verification task: confirm a design-system-wrapped component renders inside a Truecanvas `0.7.2` canvas on `@gravity-ui/uikit@7.51.0` + `React 19.3` (raising any failure as a consumer decision rather than reimposing `uikit` v8).
- Defer `truecanvas-mcp-proxy` (6 requirements) and the Tailwind bridge, CI staleness check, and multi-kit `libraries` discovery (3 requirements) to [`openspec/backlog.md`](../../backlog.md).

## Capabilities

### New Capabilities
- `truecanvas-setup`: Exact pinned Truecanvas peer dependency, design-system `libraries` configuration, attribute-driven Gravity `<Provider>` wrapper, compliant starter canvas, prototyping documentation, and zero-Truecanvas production-build isolation.
- `truecanvas-live-watch`: Live file watcher (`gravity-ui-lint watch`) and optional dev-only frame overlay providing `< 200 ms` policy-driven compliance feedback during visual editing.

### Modified Capabilities

## Impact

- Adds `packages/truecanvas` (`@pixelinfinito/gravity-ui-compliance-truecanvas`), starter canvas template, and `docs/truecanvas-prototyping.md` with zero consumer-specific hardcoding.
- Depends on `phase-1-mvp-compliance-gate` core policy loader and pure-AST fast path; Phase 1 pre-commit hooks, agent stop hooks, and CI remain the sole blocking enforcement gates.
