# ADR 0006: Truecanvas Phase 1b Go / Re-Scope Verdict, Provider Path, and Rollback Contract

- **Status:** Proposed — **GO (Fork-Free)** on pinned `truecanvas@0.7.2` (awaiting stakeholder sign-off on prototyping scope, default strict mode, and upgrade owner — see `docs/phase-0-findings.md` §6)
- **Date:** 2026-11-28
- **Evidence:**
  - Spike (a): [`spikes/phase-0/outputs/spike-a-catalog.json`](../../spikes/phase-0/outputs/spike-a-catalog.json)
  - Spike (b): [`spikes/phase-0/outputs/spike-b-tokens.json`](../../spikes/phase-0/outputs/spike-b-tokens.json)
  - Spike (c): [`spikes/phase-0/outputs/spike-c-provider.json`](../../spikes/phase-0/outputs/spike-c-provider.json) + Chromium screenshots under `spikes/phase-0/outputs/screenshots/`
  - Spike (d): [`spikes/phase-0/outputs/spike-d-rollback.json`](../../spikes/phase-0/outputs/spike-d-rollback.json)
  - Spike (e): [`spikes/phase-0/truecanvas-0.7.2-tools.json`](../../spikes/phase-0/truecanvas-0.7.2-tools.json) + [`spikes/phase-0/outputs/spike-e-gaps.json`](../../spikes/phase-0/outputs/spike-e-gaps.json)

## Context

Phase 1b (`phase-1b-truecanvas-prototyping`) proposes a companion package `@pixelinfinito/gravity-ui-compliance-truecanvas` layered over `truecanvas` without forking it. Five verification spikes (a–e) were executed against real, live `truecanvas@0.7.2` instances on both Next.js (`15.5.29`, React `19.1.0`, Tailwind `4.3.5`) and Vite (`6.4.6`, React `19.1.0`, Tailwind `4.3.5`) under Node `26.13.0`:

- **Spike (a) — Multi-kit & subpath `libraries` discovery: PASS.**
  - `truecanvas.config.json#libraries` discovered components across `@gravity-ui/uikit` (97), `@gravity-ui/navigation` (16, despite missing `package.json#exports`), `@gravity-ui/components` (35), `@gravity-ui/date-components` (12), `@gravity-ui/aikit` (64), and subpath specifiers `@gravity-ui/normalized-list/uikit` (8) and `@gravity-ui/aikit/atoms` (17).
  - Union props populate native `type: "enum"` inspector dropdowns (`Button.view` has all 22 options, `Button.size` has `xs/s/m/l/xl`, plus `Card`, `Text`, `Alert`, `TextInput`, `Label`, `Select`).
  - **Caveats uncovered:**
    1. Generated `components.tsx` keys lazy imports by bare component name (`Record<string, ComponentType>`), so colliding component names across multiple kits (e.g., `Alert` in both `uikit` and `aikit`) overwrite one another by alphabetical sort order.
    2. Including `@gravity-ui/aikit` in `libraries` pulls `@diplodoc/transform/lib/utilsFS.js` (Node `fs`) into Next.js client bundles; including `@gravity-ui/navigation@8.0.4` pulls `@gravity-ui/uikit/legacy` `List` -> optional peers `react-window` / `react-virtualized-auto-sizer`. Next.js apps using those kits in `libraries` need browser `fs` fallback + optional peer installation/aliasing in `next.config.ts`.
- **Spike (b) — Token bridge scan reach & swatches: PASS.**
  - Generated `truecanvas-gravity.css` with `@theme { --color-*: initial; ... }`, `:root`, and `[data-theme="dark"]` resolved literal values (`134` colors, `5` radii, `3` shadows, `21` text sizes, `2` fonts) sits well within Truecanvas's 40-file CSS scan limit (`index 1` of `2` CSS files).
  - `get_design_tokens` returns only mapped Gravity tokens and suppresses the default Tailwind palette fallback message.
  - `readTokenData` resolves all 134 light and dark color swatches with zero blank or unresolved `var(...)` entries.
  - **Caveat uncovered:** `truecanvas@0.7.2` `readTokenData` appends custom `radius`, `shadows`, `textSizes`, and `fonts` onto Tailwind built-in defaults rather than replacing them (only `colors` strictly replaces Tailwind's default palette). Phase 1 gate rules and the MCP proxy remain responsible for rejecting unmapped Tailwind radius/typography/shadow utilities.
- **Spike (c) — Gravity `<Provider>` & Assets previews: PASS (Fork-Free).**
  - **Next.js Root Layout (`Path a`):** Wrapping `app/layout.tsx` children in `<GravityCanvasProvider>` (which watches `document.documentElement[data-theme]` via `MutationObserver` and renders Gravity `<ThemeProvider theme={theme}>`) renders **100% styled Gravity UI components in BOTH canvas frames AND Assets panel previews (`/__preview`) across BOTH light and dark themes** (verified in headless Chromium with `.g-root_theme_light` / `.g-root_theme_dark`, `--g-color-base-brand: rgb(255 190 92)`, and painted `::before` button background).
  - **Vite Per-Frame Wrapper (`Path b`):** Wrapping frame children in `<GravityCanvasProvider scoped>` renders **100% styled Gravity UI components in canvas frames across light and dark themes**, while Vite Assets previews (`/__preview`) render **unstyled** because Truecanvas's generated `.truecanvas/entry.tsx` renders `<Canvases>` directly without an app layout wrapper.
  - **Upstream Wrapper PR (`Path c`):** Adding an optional `wrapper` config option to `truecanvas` (`dist/runtime/host.js` + `viteEntry` in `dist/chunk-7AAZCUL5.js`) is a ~20-line upstream PR that enables styled Vite Assets previews without forking.
- **Spike (d) — Concurrent-edit rollback safety: PASS (tested via live editor `POST /api/command` path across non-overlapping, adjacent-line, and same-node conflict cases).**
  - Human edits were executed through Truecanvas's real editor command API (`POST /api/command` → `ws.run(cmd, { kind: "user" })`), not just direct disk writes.
  - Live MCP `undo` after a real editor human edit returned `✓ Undid “Changed Text text to “Real Editor Human Edit 1””`, **destroying the human's edit while leaving the agent's edit intact**.
  - **Non-overlapping edit (separate frames):** Hash-guarded 3-way-merge snapshot rollback (`git merge-file`) detected the concurrent edit, cleanly reverted *only* the agent's hunk, preserved the human's edit, and left the live Truecanvas editor healthy.
  - **Adjacent-line conflict (human `set_props size="l"` on line `N` right above agent text edit on line `N+1`):** `git merge-file` exited `1` (conflict); rollback **failed closed** without writing conflict markers or overwriting disk, preserving `size="l"` intact in the live editor.
  - **Same-node overlapping conflict (human & agent editing the same `<Button>` text):** `git merge-file` exited `1` (conflict); rollback **failed closed**, preserving the human's edit intact and returning a structured conflict diagnostic.
- **Spike (e) — Pinned `truecanvas@0.7.2` MCP tools & Gaps 1–5: ALL 5 GAPS UNCHANGED FROM `0.7.0`.**
  - Captured all **49** live MCP tools to `spikes/phase-0/truecanvas-0.7.2-tools.json`.
  - Confirmed unchanged: Gap 1 (`install_library` still exposed, excludes `@gravity-ui/icons`), Gap 2 (`add_shadcn_components` still exposed), Gap 3 (Basics panel still inserts raw HTML `<p>`, `<h1>`–`<h3>`, `<a>`, `<button>`, `<ul>`, `<div>` with `neutral-*` Tailwind classes), Gap 4 (`STARTER_CANVAS` still uses inline `style={{ ... }}` and raw HTML), Gap 5 (generated `routeDir` files still emit `/* eslint-disable */`).

## Decision

1. **Verdict: `GO` for `phase-1b-truecanvas-prototyping` (Fork-Free, pinned to `truecanvas@0.7.2`).**
2. **Selected Provider Integration Strategy:**
   - **Next.js App Router (Primary / Full Fidelity):** Use **Path (a)** — `<GravityCanvasProvider>` in `app/layout.tsx` synced to `darkMode: { strategy: "attribute", attribute: "data-theme", value: "dark", lightValue: "light" }`. Styles both canvas frames and Assets previews cleanly with zero fork.
   - **Vite + React:** Use **Path (b)** — `<GravityCanvasProvider scoped>` as the root child of each `<Frame>` for styled canvas frames immediately, and file **Path (c)** as a small upstream Truecanvas PR for an optional `wrapper` entry hook to style Vite Assets previews (no fork).
3. **Mandatory Rollback Contract for MCP Proxy:**
   - **Never** call Truecanvas MCP `undo` for compliance rollback.
   - Capture `(baseText, baseHash)` before forwarding any mutating MCP tool and `(postAgentText, postAgentHash)` immediately after.
   - If validation fails:
     - If current file hash equals `postAgentHash`: restore `baseText` directly.
     - If current file hash differs (concurrent human edit detected): apply a 3-way merge revert (`postAgentText -> baseText` onto `currentText`). If the merge is clean, write merged output; if hunks overlap, **fail closed** without overwriting the human's edit and return a structured conflict diagnostic.
4. **Multi-Kit `libraries` Guardrails in `sync-registry --truecanvas`:**
   - Default `libraries` to installed v8/React 19-compatible kits, flagging any installed v7-only/React 18-capped kits (ADR `0007`).
   - Emit explicit warnings/guidance when `libraries` contains `@gravity-ui/aikit` (Node `fs` client alias in `next.config.ts`), `@gravity-ui/navigation` (optional `react-window`/`react-virtualized-auto-sizer` peers), or kits with colliding component names (e.g., `Alert`).
5. **Pinned MCP Allowlist & Drift Check:**
   - Pin `@pixelinfinito/gravity-ui-compliance-truecanvas` `peerDependencies` to `"truecanvas": "0.7.2"`, ship `spikes/phase-0/truecanvas-0.7.2-tools.json` as the canonical allowlist baseline, block `install_library` and `add_shadcn_components`, and fail CI if an upgraded Truecanvas exposes unknown MCP tools.

## Rejected Alternatives

- **Forking `truecanvas`:** Rejected because Next.js Path (a) already achieves 100% fork-free frame + Assets preview styling and Vite Path (b) works fork-free for all canvas frames while Path (c) is a minimal upstream PR.
- **Using Truecanvas MCP `undo` for proxy rollback:** Rejected after empirical proof in Spike (d) that `undo` destroys concurrent human edits.
- **Deferring/dropping Phase 1b (`no-go`):** Rejected because Spikes (a)–(e) confirmed every core assumption (`libraries`, token bridge, fork-free provider, safe 3-way rollback, and exact tool allowlist) works cleanly on `truecanvas@0.7.2`.

## Downstream Phase 1–3 Contracts

- **Phase 1 (`gate-lint-rules`):** `.canvas.tsx` files are gated by core ESLint/Stylelint rules; `routeDir` (`.truecanvas/`, `app/truecanvas/`) is gitignored and excluded from lint despite Truecanvas's `/* eslint-disable */` header.
- **Phase 1b (`truecanvas-mcp-proxy`, `truecanvas-token-bridge`, `truecanvas-live-watch`):** Consumes `truecanvas-0.7.2-tools.json`, the 3-way-merge rollback contract, the `:root` + `[data-theme="dark"]` + `@theme` CSS bridge generator, the `GravityCanvasProvider` helper, and the bundler/name-collision warnings above.
