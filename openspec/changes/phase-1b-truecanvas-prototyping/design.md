# Design

## Context

See `proposal.md` for motivation, `phase-0-verification-spikes` (Track B Spikes a–e and ADR `0006`) for empirical Truecanvas `0.7.2` verification, and `phase-1-mvp-compliance-gate` for the core registry and pure-AST gate-tier fast path. This phase ships `@pixelinfinito/gravity-ui-compliance-truecanvas` as a separately versioned companion package under `packages/truecanvas` so pre-1.0 Truecanvas updates never force core package releases.

## Goals / Non-Goals

**Goals:**
- Give agents and designers immediate (`< 200 ms`) Gravity-native compliance feedback while prototyping in Truecanvas without forking Truecanvas.
- Close Gaps 1–5 from the Truecanvas source inspection (competing-library MCP tools, raw HTML defaults, Tailwind palette fallback, `<Provider>` wrapping, and generated `routeDir` hygiene) while keeping Phase 1 pre-commit/stop-hook/CI as the non-bypassable enforcement gate.
- Guarantee concurrent human edits survive agent MCP rollbacks via file snapshots rather than Truecanvas `undo`.

**Non-Goals:**
- Treating the MCP proxy as a security boundary or enforcement gate (agents can still connect over direct stdio/HTTP or edit files directly; Phase 1 pre-commit, stop hooks, and CI enforce compliance).
- Forking `truecanvas` (if Phase 0 Spike (c) fails, ADR `0006` triggers re-scoping rather than a fork).
- Supporting high-contrast or arbitrary custom themes inside Truecanvas's literal-value visual pickers (bridge covers light and dark themes; full theming remains in Gravity CSS).

## Decisions

### 1. Separate npm package (`@pixelinfinito/gravity-ui-compliance-truecanvas`) with CLI plugin discovery
Publish the Truecanvas integration under `packages/truecanvas` pinning exact `truecanvas` version (`0.7.2`, updated deliberately per release) as a peerDependency. `gravity-ui-lint` dynamically loads `truecanvas-mcp`, `watch`, and `sync-registry --truecanvas` when this companion package is installed.
- *Rationale*: Keeps `@modelcontextprotocol/sdk`, Truecanvas-specific logic, and pre-1.0 pin churn completely out of non-prototyping repositories.

### 2. Fail-closed MCP proxy wrapping upstream Truecanvas MCP transport
Implement `gravity-ui-lint truecanvas-mcp` using `@modelcontextprotocol/sdk` to sit in front of Truecanvas's local MCP server, classifying tools into three explicit sets in a version-pinned manifest:
- `readOnlyAllowlist`: forwarded unchanged (except `get_design_tokens`, which is intercepted to return Gravity semantic tokens).
- `mutatingAllowlist`: snapshotted before execution, forwarded, then validated via the core pure-AST runner (`< 200 ms`) on touched files (`insert_jsx`, `replace_node`, `set_props`, `set_text`, `set_class_name`, `move_node`, `duplicate_nodes`, `wrap_nodes`, `create_frame`, `update_frame`, `create_variants_frame`, `create_canvas`, `import_page`, `explore_copy`, `apply_to_page`, `create_component`, `insert_icon`, `add_background`, `apply_preset`, `redo`).
- `explicitlyBlocked`: `install_library`, `add_shadcn_components` (rejected with Gravity guidance).
- Any tool not listed: rejected fail-closed.
- Additional proxy-hosted tool: `search_gravity_icons` querying `@gravity-ui/icons/metadata.json` via the core registry (with symbol-name fallback) for keyword and tag matching.

### 3. Multi-kit Truecanvas `libraries` sync and v7-only compatibility diagnostics
Use the core registry's UI-kit classifier inside `sync-registry --truecanvas` to recommend/sync `truecanvas.config.json#libraries` across all installed visual `@gravity-ui/*` kits (including any subpath specifiers confirmed working in Phase 0 Spike (a)), while emitting explicit warnings for installed kits that pin `uikit ^7` or `react <=18` (`markdown-editor`, `chartkit`, `blog-constructor`, `timeline`, `graph`).

### 4. File-level snapshot rollback with concurrent-edit guard
Before forwarding a mutating call, snapshot target file contents and mtime/hash (or diff baseline of files modified by the call). If strict-mode validation fails (or `apply_to_page` fails in sketch mode), restore only the files mutated by that call rather than sending `undo` over MCP.
- *Rationale*: Truecanvas funnels human canvas gestures and MCP edits through one undo stack; calling `undo` risks reverting an intervening human edit.

### 5. Resolved literal-value Tailwind v4 token bridge
Resolve Gravity CSS custom properties from installed `.g-root_theme_light` and `.g-root_theme_dark` stylesheets into concrete literal CSS values inside `truecanvas-gravity.css` (`@theme` with `--color-*: initial;` plus `:root` and `[data-theme="dark"]` blocks), including radius, shadow, text-size, and font tokens. Embed a header comment containing the source lockfile hash so CI verifies freshness deterministically.
- *Rationale*: Truecanvas ignores `node_modules` and renders `var(--g-color-*)` as blank swatches; resolving literal values makes swatches usable while mapping utilities back to Gravity tokens.

### 6. Phase 0 ADR-driven Provider wrapper
Implement whichever provider path ADR `0006` selects:
- Path (a): Next.js root-layout `<Provider>` + lightweight `data-theme` attribute observer/theme-sync helper.
- Path (b): `<GravityCanvasProvider>` component placed inside each `<Frame>` paired with an opt-in ESLint gate rule requiring `<GravityCanvasProvider>` as the sole root child of `<Frame>`.
- Path (c): Upstream Truecanvas frame-wrapper configuration once landed.

## Risks / Trade-offs

- [Agent bypasses proxy via direct HTTP port `4800`, stdio `npx truecanvas mcp`, or `npx truecanvas connect`] → Explicitly documented as non-blocking feedback; Phase 1 pre-commit, agent stop hooks, and CI still block any resulting non-compliant `.canvas.tsx` or `package.json` change, and `CODEOWNERS` protects `.mcp.json` and editor MCP configs.
- [Snapshot rollback races with rapid human edits to the exact same file within the `< 200 ms` window] → Compare post-call file content against expected proxy mutation scope and emit a warning rather than silently overwriting unrelated concurrent edits if the file hash changed unexpectedly.
- [Tailwind v4 remains in production code for repos using linked-page frames] → Documented explicitly in `docs/truecanvas-prototyping.md` and requires explicit stakeholder sign-off before Phase 1b adoption.
- [Truecanvas `0.7.x` changes tool names or `tokens.ts` 40-file scan ordering] → Pinned exact version peerDependency + CI tool-list snapshot test + bridge placement verified in Phase 0 Spike (b).

## Migration Plan

1. Confirm Phase 0 ADR `0006` returns `go` with a concrete provider path and pinned Truecanvas version (`0.7.2`).
2. Confirm stakeholder sign-off on Node 22 + React 19 + `uikit` v8 + Tailwind v4 in prototyping repos and strict vs. sketch default mode.
3. Publish `@pixelinfinito/gravity-ui-compliance-truecanvas` pinned to `truecanvas@0.7.2`, add prototyping checks to the reusable GitHub Actions workflow, and verify live Truecanvas sessions on the pilot repository.
