# Phase 0 Verification Spikes — Findings Report

- **Date:** 2026-11-28
- **Environment:** Node `v26.13.0` (Node 22+ compliant), npm `12.2.1`, Linux, Headless Chromium (Playwright)
- **Overall Track A Verdict:** **PASS** (ready for `phase-1-mvp-compliance-gate`)
- **Overall Track B Verdict:** **GO (Fork-Free)** on pinned `truecanvas@0.7.2` (ready for `phase-1b-truecanvas-prototyping` with ADR `0006` guardrails)

---

## 1. Exact Pinned Versions Tested

### Track A — Core Gravity UI Sandboxes
| Sandbox | Package | Pinned Version |
| --- | --- | --- |
| `gravity-v7` | `@gravity-ui/uikit` | `7.51.1` |
| `gravity-v7` | `@gravity-ui/navigation` | `7.1.4` |
| `gravity-v7` | `@gravity-ui/chartkit` | `8.14.1` |
| `gravity-v7` | `@gravity-ui/markdown-editor` | `15.50.0` |
| `gravity-v7` | `@gravity-ui/icons` / `@gravity-ui/uikit-themer` | `2.24.0` / `2.1.0` |
| `gravity-v7` | `@gravity-ui/eslint-config` / `@gravity-ui/stylelint-config` | `4.3.2` / `5.0.0` |
| `gravity-v7` | `react` / `typescript` / `eslint` / `stylelint` | `18.3.1` / `5.8.3` / `9.39.5` / `16.26.1` |
| `gravity-v8` | `@gravity-ui/uikit` | `8.3.0` |
| `gravity-v8` | `@gravity-ui/navigation` / `@gravity-ui/table` / `@gravity-ui/components` | `8.0.4` / `2.0.0` / `5.1.0` |
| `gravity-v8` | `@gravity-ui/date-components` / `@gravity-ui/normalized-list` / `@gravity-ui/charts` | `5.0.0` / `1.0.0` / `2.1.0` |
| `gravity-v8` | `@gravity-ui/aikit` / `@gravity-ui/page-constructor` / `@gravity-ui/illustrations` / `@gravity-ui/dynamic-forms` | `3.11.1` / `9.0.0` / `3.0.0` / `6.1.0` |
| `gravity-v8` | `@gravity-ui/icons` / `@gravity-ui/uikit-themer` / `eslint-config` / `stylelint-config` | `2.24.0` / `2.1.0` / `4.3.2` / `5.0.0` |
| `gravity-v8` | `react` / `typescript` / `eslint` / `stylelint` | `19.1.0` / `5.8.3` / `9.39.5` / `16.26.1` |

### Track B — Pinned Truecanvas Sandboxes
| Sandbox | Framework & Tooling | Gravity Kits |
| --- | --- | --- |
| `truecanvas-next` | `truecanvas@0.7.2`, `next@15.5.29`, `react@19.1.0`, `tailwindcss@4.3.5`, nested `typescript@6.0.3` | `uikit@8.3.0`, `navigation@8.0.4`, `components@5.1.0`, `date-components@5.0.0`, `normalized-list@1.0.0`, `aikit@3.11.1`, `icons@2.24.0` |
| `truecanvas-vite` | `truecanvas@0.7.2`, `vite@6.4.6`, `react@19.1.0`, `tailwindcss@4.3.5`, nested `typescript@6.0.3` | `uikit@8.3.0`, `icons@2.24.0` |

---

## 2. Spike Verdicts Summary (Yes / No)

| Spike | Question | Verdict | Key Measured Evidence | Raw Evidence |
| --- | --- | :---: | --- | --- |
| **Track A — 1.1** | Do isolated v7 and v8 multi-kit sandboxes install cleanly with `npm install --ignore-scripts`? | **YES** | Both install cleanly (`gravity-v8` required npm `overrides` for upstream `react-final-form` React 19 peer and `aikit` vs. `page-constructor` `@diplodoc/transform` v4/v5 conflict). | [`gravity-v7/package.json`](../spikes/phase-0/gravity-v7/package.json), [`gravity-v8/package.json`](../spikes/phase-0/gravity-v8/package.json) |
| **Track A — 1.2** | Does lazy lockfile-hashed extraction classify only UI kits, handle missing-`exports` & subpath kits, ingest `icons/metadata.json`, and cache deterministically without `postinstall`? | **YES** | v7: 7 UI kits / 5 excluded, 866 vars; v8: 12 UI kits / 5 excluded, 1,055 vars. `navigation` (16 comp, `.gn-*` unwrapped from CSS Modules) & `illustrations` (21 comp, 8 `--gil-*` via SCSS fallback) extracted; `icons/metadata.json` ingested 816 icons; cache hit on run 2, invalidated on lockfile change, byte-identical output. | [`registry-gravity-v7.json`](../spikes/phase-0/outputs/registry-gravity-v7.json), [`registry-gravity-v8.json`](../spikes/phase-0/outputs/registry-gravity-v8.json) |
| **Track A — 1.3** | Does the 23-kit peer audit separate v8/React 19-ready kits from v7-only and React 18-capped kits? | **YES** | 17 ready, 4 v7-only (`chartkit`, `markdown-editor`, `blog-constructor`, `timeline`), 2 React 18-capped (`graph`, plus newly caught `onboarding@1.12.4`). | [`peer-compatibility-23-kits.json`](../spikes/phase-0/outputs/peer-compatibility-23-kits.json) |
| **Track A — 1.4** | Does CSS variable classification cleanly separate public semantic, private palette, `--_*`, and component/kit vars? | **YES** | 0 unclassified across 1,055 v8 vars: 259 public semantic, 304 `--g-color-private-*`, 186 `--_*`, 32 `uikit` component vars, 274 companion kit vars (`--g-aikit-*`, `--pc-*`, `--gn-*`, etc.). | [`css-vars-gravity-v7.json`](../spikes/phase-0/outputs/css-vars-gravity-v7.json), [`css-vars-gravity-v8.json`](../spikes/phase-0/outputs/css-vars-gravity-v8.json) |
| **Track A — 1.5** | Do `tsc --noEmit`, `@gravity-ui/eslint-config` (`/a11y`, `@typescript-eslint/no-deprecated`), and `@gravity-ui/stylelint-config` run cleanly and catch violations + TS `6.0.x` interop? | **YES (with caveats)** | Valid fixtures: 0 errors across all 3 tools. Catches undeclared `<Card>` props, invalid `<Button view>`, `@deprecated` JSDoc (`Popover`, `Table`, `DropdownMenu`, `sp`, `globalLogger`), `jsx-a11y/alt-text`, `color-named`, `declaration-no-important`. TS `6.0.3` satisfies `<6.1.0` and passes `tsc --noEmit`. **Caveats:** polymorphic `<Button>` hides excess props from `tsc`; `dynamic-forms/deprecated`, `charts/migration/v1`, `markdown-editor/_/*` have no `@deprecated` JSDoc. | [`base-tools-verification.json`](../spikes/phase-0/outputs/base-tools-verification.json) |
| **Track B — 2.1** | Do `truecanvas-next` and `truecanvas-vite` install, pass `truecanvas doctor`, and boot under Node 22+? | **YES** | Both pass `truecanvas doctor` (exit 0) and serve HTTP 200 under Node `26.13.0`. | [`truecanvas-next/`](../spikes/phase-0/truecanvas-next/), [`truecanvas-vite/`](../spikes/phase-0/truecanvas-vite/) |
| **Track B — Spike (a)** | Does `truecanvas.config.json#libraries` discover `uikit`, companion kits, and subpath specifiers with union-prop inspector controls? | **YES** | All 7 targets pass: `uikit` (97), `navigation` (16), `components` (35), `date-components` (12), `aikit` (64), `normalized-list/uikit` (8), `aikit/atoms` (17). `Button.view` (22 options) & `Button.size` (`xs`–`xl`) populate `enum` controls. | [`spike-a-catalog.json`](../spikes/phase-0/outputs/spike-a-catalog.json) |
| **Track B — Spike (b)** | Is `truecanvas-gravity.css` within the 40-file CSS scan limit and do light/dark swatches render non-blank? | **YES** | Index `1` of `2` CSS files; `get_design_tokens` returns only Gravity tokens; all 134 color swatches resolve to literal light/dark `rgb(...)` values (0 blank/unresolved); custom radius/shadow/text/font pickers populated (appended to Tailwind defaults in `0.7.2`). | [`spike-b-tokens.json`](../spikes/phase-0/outputs/spike-b-tokens.json) |
| **Track B — Spike (c)** | Does a fork-free Gravity `<Provider>` path style frames and Assets previews with `data-theme` dark mode? | **YES** | **Next.js root-layout `<GravityCanvasProvider>`:** 100% styled frames AND Assets previews in light & dark modes (Chromium verified). **Vite per-frame `<GravityCanvasProvider scoped>`:** 100% styled light/dark frames; Vite Assets previews unstyled (upstream ~20-line PR candidate, no fork needed). | [`spike-c-provider.json`](../spikes/phase-0/outputs/spike-c-provider.json), [`screenshots/`](../spikes/phase-0/outputs/screenshots/) |
| **Track B — Spike (d)** | Does Truecanvas `undo` destroy concurrent real-editor human edits, and does guarded snapshot rollback handle non-overlapping and conflicting edits safely? | **YES** | All 4 cases tested via live editor API (`POST /api/command` → `ws.run(cmd, user)`): `undo` popped and destroyed the real editor human edit; non-overlapping 3-way merge (`git merge-file`) reverted only the agent edit while keeping the human edit; both **adjacent-line** (`set_props` line `N` vs text line `N+1`) and **same-node overlap** conflicts failed closed without writing conflict markers, preserving the human edit in the live editor. | [`spike-d-rollback.json`](../spikes/phase-0/outputs/spike-d-rollback.json) |
| **Track B — Spike (e)** | Did Gaps 1–5 change between `truecanvas@0.7.0` and `0.7.2`? | **NO (all 5 unchanged)** | Captured all 49 live MCP tools to canonical JSON. `install_library`, `add_shadcn_components`, Basics panel raw HTML, `STARTER_CANVAS` inline styles, and `/* eslint-disable */` on `routeDir` all remain unchanged. | [`truecanvas-0.7.2-tools.json`](../spikes/phase-0/truecanvas-0.7.2-tools.json), [`spike-e-gaps.json`](../spikes/phase-0/outputs/spike-e-gaps.json) |

---

## 3. 23-UI-Kit Compatibility Matrix (vs. `uikit@8.3.0` + `react@19.1.0`)

| Package | Latest | `exports`? | `uikit` Peer | `react` Peer | Status | Truecanvas Eligible? |
| --- | --- | :---: | --- | --- | --- | :---: |
| `@gravity-ui/uikit` | `8.3.0` | Yes | self (`8.3.0`) | `^18 \|\| ^19` | v8 + React 19 ready | Yes |
| `@gravity-ui/components` | `5.1.0` | Yes | `^8.0.0` | `^18 \|\| ^19` | v8 + React 19 ready | Yes |
| `@gravity-ui/navigation` | `8.0.4` | **No** | `^8.0.0` | `^18 \|\| ^19` | v8 + React 19 ready | Yes *(note optional peers)* |
| `@gravity-ui/table` | `2.0.0` | Yes | `^8.0.0` | `^18 \|\| ^19` | v8 + React 19 ready | Yes |
| `@gravity-ui/date-components` | `5.0.0` | Yes | `^8.0.0` | `^18 \|\| ^19` | v8 + React 19 ready | Yes |
| `@gravity-ui/icons` | `2.24.0` | Yes | none | `*` (opt) | v8 + React 19 ready | Yes |
| `@gravity-ui/illustrations` | `3.0.0` | **No** | `^8.0.0` | `^18 \|\| ^19` | v8 + React 19 ready | Yes |
| `@gravity-ui/charts` | `2.1.0` | Yes | `^8.0.0` | `>=18.0.0` | v8 + React 19 ready | Yes |
| `@gravity-ui/yagr` | `5.3.1` | Yes | none | none | peer-independent | Yes |
| `@gravity-ui/dashkit` | `11.0.0` | Yes | `^8.0.0` | `^18 \|\| ^19` | v8 + React 19 ready | Yes |
| `@gravity-ui/aikit` | `3.11.1` | Yes | `^8.0.0` | `^18 \|\| ^19` | v8 + React 19 ready | Yes *(needs Next `fs` alias)* |
| `@gravity-ui/page-constructor` | `9.0.0` | Yes | `^8.0.0` | `^18 \|\| ^19` | v8 + React 19 ready | Yes *(conflicts w/ `aikit` on `@diplodoc/transform`)* |
| `@gravity-ui/dynamic-forms` | `6.1.0` | Yes | `^8.0.0` | `^18 \|\| ^19` | v8 + React 19 ready | Yes *(needs `react-final-form` override)* |
| `@gravity-ui/dialog-fields` | `7.0.2` | Yes | `^8.0.0` | none | v8 + React 19 ready | Yes *(needs `react-final-form` override)* |
| `@gravity-ui/normalized-list` | `1.0.0` | Yes | `^8.0.0` (opt) | `^16.14–^19` | v8 + React 19 ready | Yes |
| `@gravity-ui/querieskit` | `4.7.0` | Yes | `>=7.18.0` | `^18 \|\| ^19` | v8 + React 19 ready | Yes |
| `@gravity-ui/react-data-table` | `3.0.0` | **No** | none | `>=18.0.0` | v8 + React 19 ready | Yes |
| `@gravity-ui/chartkit` | `8.14.1` | Yes | `^7.0.0` | `^16–^19` | **v7-only** | **No** (migrate to `@gravity-ui/charts`) |
| `@gravity-ui/markdown-editor` | `15.50.0` | Yes | `^7.1.0` | `^16.14–^19` | **v7-only** | **No** |
| `@gravity-ui/blog-constructor` | `11.3.0` | Yes | `^7.1.1` | `^16–^19` | **v7-only** | **No** |
| `@gravity-ui/timeline` | `1.32.2` | Yes | `^7.18.0` (opt) | none | **v7-only** | **No** |
| `@gravity-ui/graph` | `1.13.1` | Yes | none | `^17 \|\| ^18` | **React 18-capped** | **No** |
| `@gravity-ui/onboarding` | `1.12.4` | **No** | none | `^18.0.0` | **React 18-capped** | **No** |

---

## 4. Newly Discovered Package & Tooling Edge Cases

1. **`@gravity-ui/onboarding@1.12.4` is also React 18-capped (`^18.0.0`)** in addition to `graph@1.13.1` (`^17 || ^18`), bringing total React 19/v8-blocked kits to 6.
2. **Transitive v8 peer conflicts:** `@gravity-ui/aikit@3.11.1` (`@diplodoc/transform ^4.63.3`) conflicts with `@gravity-ui/page-constructor@9.0.0` (`@diplodoc/transform ^5.0.0`); `@gravity-ui/dynamic-forms@6.1.0` and `dialog-fields@7.0.2` pull `react-final-form@6.5.9` (React `<=18`), requiring npm `overrides` under React 19.
3. **Polymorphic `<Button>` TypeScript excess-property hole:** `Button` uses `<T, P extends ButtonProps<T>>`, causing TypeScript to accept arbitrary unknown props (`<Button nonExistentProp="bad">`) silently in both v7 and v8, while still rejecting invalid enum values (`view="invalid-view"`) and unknown props on non-generic components (`<Card>`). **Phase 1 contract updated** (ADR `0001`, ADR `0007`, and `phase-1-mvp-compliance-gate` specs/tasks) so `valid-component-props` ships a blocking Phase 1 ESLint rule checking `<Button>` attributes against registry-declared props.
4. **Zero `@deprecated` JSDoc on companion deprecated subpaths:** `@gravity-ui/dynamic-forms/deprecated` (24 components), `@gravity-ui/charts/migration/v1`, and `@gravity-ui/markdown-editor/_/*` emit zero `@typescript-eslint/no-deprecated` diagnostics; explicit subpath bans are required.
5. **CSS Modules & SCSS-only kits:** `@gravity-ui/navigation` compiles `.gn-*` classes inside CSS Module hashes (`.Settings-module__gn-settings___RP-Ow`); `@gravity-ui/illustrations@3.0.0` omits `exports`, `main`, and `types`, exposing root `index.d.ts` and `.scss`-only `styles/`.
6. **Truecanvas `0.7.2` multi-kit bundler & name-collision quirks:**
   - Generated `app/truecanvas/components.tsx` keys lazy imports by bare name (`Record<string, ComponentType>`), causing collisions (e.g. `Alert` in both `uikit` and `aikit`).
   - Listing `@gravity-ui/aikit` in `libraries` drags `@diplodoc/transform/lib/utilsFS.js` (Node `fs`) into Next.js client bundles; listing `@gravity-ui/navigation` drags `uikit/legacy` `List` -> optional peers `react-window`/`react-virtualized-auto-sizer`.
   - `readTokenData` appends custom `radius`/`shadows`/`textSizes`/`fonts` onto Tailwind defaults rather than replacing them (only `colors` strictly replaces Tailwind's default palette).
7. **`@gravity-ui/eslint-config/react@4.3.2` enforces `react/react-in-jsx-scope`:** Preset must disable `react/react-in-jsx-scope` for React 17+/19 automatic JSX runtime (`jsx: "react-jsx"`).

---

## 5. Architecture Decision Records (Proposed — Awaiting Sign-Off)

All eight ADRs are marked **`Proposed`** until stakeholders sign off on the open policy items in Section 6 (preventing premature `Accepted` status before review).

| ADR | Status | Decision Summary |
| --- | --- | --- |
| [ADR 0001](adr/0001-registry-extraction-contract.md) | Proposed | Lazy lockfile-hashed registry extractor (no `postinstall`), UI-vs-non-UI classifier, missing-`exports` + SCSS fallback, CSS Module unwrapping, `icons/metadata.json` fast path, declared prop-set extraction for polymorphic `<Button>`. |
| [ADR 0002](adr/0002-css-variable-classification.md) | Proposed | Five-tier CSS variable contract backed by `@gravity-ui/uikit-themer` + package stylesheets (`publicSemantic`, `componentCustomization`, `privatePalette`, `internal --_*`, `unknown`). |
| [ADR 0003](adr/0003-waiver-ux.md) | Proposed | CODEOWNERS-protected `gravity-ui-exceptions.json` manifest as authoritative ledger with AST fingerprints, `--as-of` expiry, and base-branch set-diff checks; raw disables banned. |
| [ADR 0004](adr/0004-native-table-policy.md) | Proposed (superseded in part by ADR 0008) | Default `tablePolicy: "interactive-only"` (allow simple static `<table>`, gate interactive `<table>`, optional `"strict"`), type-aware `<input>` mapping (`date|time` -> `@gravity-ui/date-components`). |
| [ADR 0005](adr/0005-repo-packaging-layout.md) | Proposed | Two-package workspace monorepo: `@pixelinfinito/gravity-ui-compliance` (`packages/core`) + `@pixelinfinito/gravity-ui-compliance-truecanvas` (`packages/truecanvas`). |
| [ADR 0006](adr/0006-truecanvas-go-nogo-and-provider.md) | Proposed | **GO (Fork-Free)** on `truecanvas@0.7.2`; Next.js Path (a) root-layout provider, Vite Path (b) per-frame provider + Path (c) upstream PR for Assets previews; mandatory hash-guarded 3-way-merge rollback with fail-closed conflict handling. |
| [ADR 0007](adr/0007-multi-kit-ecosystem-and-compat.md) | Proposed (superseded in part by ADR 0008) | Dual-track v7/v8 core support, 6-kit Truecanvas incompatibility warnings, explicit subpath bans alongside `no-deprecated`, TS `<6.1.0` bound, **Phase 1 blocking ESLint rule closing the polymorphic `<Button>` excess-prop gap**. |
| [ADR 0008](adr/0008-policy-driven-engine.md) | Proposed | Policy-driven consumer-agnostic engine, wrapper mode primary, deferred baseline/waiver/multi-repo/Tailwind-bridge/MCP-proxy capabilities to `openspec/backlog.md`, and Truecanvas React 19 / `uikit 7.51.x` verification boundary. |

### Open Phase 1b Verification Item

- [ ] **Render a design-system-wrapped component in a Truecanvas `0.7.2` canvas on `@gravity-ui/uikit@7.51.0` + `React 19.3`:** Phase 0 verified `uikit@8.3.0` on `React 19.1.0`; `uikit@7.51.0` declares React 19 peer compatibility (`^16.14.0 || ^17.0.0 || ^18.0.0 || ^19.0.0`) but has not been rendered inside Truecanvas `0.7.2`. If this check fails in Phase 1b, record the failure and raise it as a consumer decision rather than automatically reimposing a `uikit` v8 requirement. *(Phase 0 Spike (d) already answered the real in-editor edit and adjacent/overlapping conflict rollback cases at commit `b7b6260`; see `openspec/backlog.md` under `truecanvas-mcp-proxy` for the remaining browser-UI rollback check if the proxy is ever revived.)*

### Verification Scope & CI Re-Execution

- **`verify-phase-0-exit.mjs` scope:** [`spikes/phase-0/scripts/verify-phase-0-exit.mjs`](../spikes/phase-0/scripts/verify-phase-0-exit.mjs) is a **schema & artifact validator** over the saved JSON outputs produced by the probe scripts—it does **not** re-run the probes itself.
- **Live CI re-execution:** [`.github/workflows/phase-0-track-a-verify.yml`](../.github/workflows/phase-0-track-a-verify.yml) runs on every pull request and push to `main`, installing `gravity-v7`, `gravity-v8`, and `truecanvas-vite` with `npm ci --ignore-scripts`, **re-executing all Track A probes from scratch** (`probe-registry.mjs --test-cache`, `probe-css-vars.mjs`, `probe-peer-compat.mjs`, `probe-base-tools.mjs`), and then running `verify-phase-0-exit.mjs` against the freshly generated outputs. Track B live Chromium/dev-server spikes (`spike-a`–`spike-e`) remain reproducible locally via the scripts under `spikes/phase-0/scripts/`.

---

## 6. Open Team Policy Checklist (Stakeholder Sign-Off Before Phase 1)

All technical Phase 0 spikes are complete. The following non-technical organizational inputs remain tracked for stakeholder confirmation prior to Phase 1 kickoff:

- [ ] **Pilot repository identity**
  - *Recommended default:* Select one active React + `@gravity-ui/uikit` v8 Next.js App Router repository (enabling both Phase 1 gate and Phase 1b Truecanvas validation).
  - *Affected downstream requirement:* `phase-1-mvp-compliance-gate` pilot onboarding & `< 2%` FP triage.
- [ ] **Design-system `CODEOWNERS` team handle**
  - *Recommended default:* `@pixelinfinito/design-system` (used in `CODEOWNERS` template protecting `gravity-ui-exceptions.json`, `gravity-ui-baseline.json`, and compliance config files).
  - *Affected downstream requirement:* `phase-1-mvp-compliance-gate` `exception-governance` & `baseline-ceiling`.
- [ ] **Active `@gravity-ui/*` kit inventory, v7/v8 split, styling stacks, and monorepo usage across target repos**
  - *Recommended default:* Prioritize `uikit`, `navigation`, `components`, `table`, `date-components`, `icons`, `charts` on v8 + CSS/SCSS Modules & Tailwind v4, with v7 support preserved for `markdown-editor` / `chartkit` repos.
  - *Affected downstream requirement:* `phase-1-mvp-compliance-gate` fixture coverage & `phase-2-token-depth-and-rollout` `--workspace` rollout order.
- [ ] **Package publishing registry**
  - *Recommended default:* GitHub Packages (`@pixelinfinito/*`) or private org npm registry with provenance.
  - *Affected downstream requirement:* `phase-1-mvp-compliance-gate` `cli-and-distribution` release workflow.
- [ ] **Acceptance of Node 22+ / React 19 / `uikit` v8 + Tailwind v4 alongside Gravity UI in Truecanvas prototyping repos**
  - *Recommended default:* Approve for designated prototyping / Next.js v8 repos only; keep Tailwind v4 scoped to layout utilities + Gravity `@theme` tokens (`--color-*: initial;`).
  - *Affected downstream requirement:* `phase-1b-truecanvas-prototyping` `truecanvas-token-bridge`.
- [ ] **Default Truecanvas MCP proxy mode & Truecanvas upgrade owner**
  - *Recommended default:* `strict` mode by default (`--mode warn` opt-in for sketch exploration), owned by `@pixelinfinito/design-system` with pinned patch-bump PRs verified against `truecanvas-<ver>-tools.json`.
  - *Affected downstream requirement:* `phase-1b-truecanvas-prototyping` `truecanvas-mcp-proxy`.
