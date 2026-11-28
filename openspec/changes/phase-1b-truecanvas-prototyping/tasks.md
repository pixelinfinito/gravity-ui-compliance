# Tasks

## 1. Companion Package Scaffolding

- [ ] 1.1 Create `packages/truecanvas` (`@pixelinfinito/gravity-ui-compliance-truecanvas`) declaring exact pinned `truecanvas` (`0.7.2`) and `@pixelinfinito/gravity-ui-compliance` peer dependencies, CLI plugin registration hooks (`truecanvas-mcp`, `watch`, `sync-registry --truecanvas`), and ESM build configuration, and verify `gravity-ui-lint --help` registers the companion commands when installed

## 2. Fail-Closed Truecanvas MCP Proxy

- [ ] 2.1 Implement the version-pinned MCP tool allowlist manifest and fail-closed proxy server (`gravity-ui-lint truecanvas-mcp`) rejecting unclassified tools, blocking `install_library` and `add_shadcn_components` with Gravity guidance, intercepting `get_design_tokens` to serve the Gravity semantic registry, and exposing `search_gravity_icons` backed by `@gravity-ui/icons/metadata.json` (with export fallback), and verify unit tests cover allowlist, blocklist, token, and icon keyword responses
- [ ] 2.2 Implement pre-call file snapshotting, post-call `< 200 ms` pure-AST validation across all mutating Truecanvas tools (including `redo`), concurrent-human-edit-safe snapshot rollback, and `--mode strict|warn` behavior (allowing `share_canvas` while rejecting `apply_to_page` in sketch mode), and verify integration tests confirm violating `insert_jsx`, `set_class_name`, `wrap_nodes`, `duplicate_nodes`, and `redo` calls roll back cleanly while an intervening human edit survives
- [ ] 2.3 Add the CI Truecanvas live MCP tool-list snapshot check comparing the installed pinned Truecanvas server against the committed allowlist snapshot, and verify a simulated unexpected tool causes CI to fail closed

## 3. Gravity Token Bridge, Provider Wrapper & Live Watch

- [ ] 3.1 Implement `gravity-ui-lint sync-registry --truecanvas` generating `truecanvas-gravity.css` (`@theme` with `--color-*: initial;` and `:root` / `[data-theme="dark"]` resolved light/dark literal values for colors, radius, shadow, text-size, and font tokens, plus lockfile-hash header), multi-kit `libraries` enumeration with v7-only / React 18-capped kit compatibility warnings, and the CI stale-bridge verifier, and verify tests confirm non-blank swatch values, multi-kit detection, and stale-lockfile failure
- [ ] 3.2 Implement the Gravity `<Provider>` and `data-theme` attribute theme-sync integration chosen in Phase 0 ADR `0006` (including the `<Frame>` root-child gate rule if Path (b) is selected) without direct `.g-root_theme_*` toggling, and verify light/dark switching renders Gravity UI v8 components in canvas frames and Assets previews
- [ ] 3.3 Implement `gravity-ui-lint watch` running the pure-AST fast path (`< 200 ms`) on `canvas/**/*.canvas.tsx` and linked app pages plus the optional dev-only frame banner overlay, and verify watcher tests catch raw HTML Basics-panel insertions and arbitrary color classes within budget

## 4. Starter Bundle, Workflow Updates & Prototyping Documentation

- [ ] 4.1 Add the Truecanvas starter bundle under `templates/truecanvas/` (`truecanvas.config.json`, agent MCP configs wired to `gravity-ui-lint truecanvas-mcp`, `.gitignore` entry for `routeDir`, `"canvas"` script, Gravity-compliant starter `.canvas.tsx`) and wire the stale-bridge and tool-list snapshot checks into `.github/workflows/gravity-ui-compliance-reusable.yml`, and verify the starter frame passes `gravity-ui-lint check`
- [ ] 4.2 Author `docs/truecanvas-prototyping.md` documenting setup on Node 22 + React 19 + `uikit` v8, `libraries` config, provider wrapper, token bridge limits, strict vs. sketch mode, `watch`, why the proxy is feedback-only, why not to run `npx truecanvas connect`, the Tailwind-in-prod trade-off, and Assets preview troubleshooting, and verify documented commands match CLI behavior

## 5. Live Prototyping Integration Verification

- [ ] 5.1 Run the full Phase 1b integration suite against a live Truecanvas session on the pilot repository verifying proxy rejection/rollback, human-edit survival, unknown-tool rejection, Gravity picker swatches, and Gravity rendering in frames and Assets, and record exit evidence

## Workflow follow-up

- Archive `phase-1b-truecanvas-prototyping` once live Truecanvas pilot sessions pass all prototyping acceptance criteria.
- Publish `@pixelinfinito/gravity-ui-compliance-truecanvas` with its pinned `truecanvas` peer dependency.
