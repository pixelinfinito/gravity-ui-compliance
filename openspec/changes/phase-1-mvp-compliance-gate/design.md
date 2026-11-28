# Design

## Context

See `proposal.md` for motivation and `phase-0-verification-spikes` for upstream empirical verification across all 23 `@gravity-ui/*` visual/UI kits. Phase 1 delivers the core `@pixelinfinito/gravity-ui-compliance` package and its multi-repo distribution assets. It consumes Phase 0 ADRs `0001`–`0007` locking the UI-kit classifier & registry contract (missing `exports` fallbacks, subpath React entrypoints, `@gravity-ui/icons/metadata.json`, dynamic kit CSS prefixes), waiver UX, simple `<table>` + date-input policy, and workspace packaging layout.

## Goals / Non-Goals

**Goals:**
- Enforce deterministic Gravity UI compliance across all installed `@gravity-ui/*` UI kits in both production code (`src/`) and Truecanvas canvas files (`canvas/**/*.canvas.tsx`) at pre-commit, agent stop hooks, and CI.
- Keep pre-commit fast (`< 10 s` on changed files) by restricting the pre-commit path to pure-AST ESLint + Stylelint rules and deferring type-checked rules (`tsc --noEmit`, `@typescript-eslint/no-deprecated`, scoped `no-unsafe-*`) to CI.
- Support both `@gravity-ui/uikit` v7 (`7.x`) and v8 (`8.x`) plus all installed UI companion kits from a single published engine version via the lazy local registry.
- Close every identified bypass vector (raw disable comments, `@ts-expect-error`, `as any` prop spreads, waiver swap-outs, baseline inflation, denylisted dependencies, tracked `routeDir`, config tampering) with dedicated negative tests.

**Non-Goals:**
- Implementing the Truecanvas MCP proxy, live `watch` dev overlay, or token bridge generator (isolated in `phase-1b-truecanvas-prototyping` under `@pixelinfinito/gravity-ui-compliance-truecanvas`).
- Implementing Phase 2 depth rules (`no-private-tokens`, `no-hardcoded-typography`, `no-hardcoded-border-radius`, `no-deprecated-api` multi-kit legacy/deprecated subpaths, `no-hardcoded-spacing`), mechanical auto-fixes, `gravity-ui-lint init`, or multi-workspace monorepo resolution (isolated in `phase-2-token-depth-and-rollout`).
- Implementing heuristic advisory checks (isolated in `phase-3-advisory-tier`) or runtime Playwright/Storybook/axe QA (Phase 4, separate proposal).

## Decisions

### 1. Monorepo-ready workspace structure for dual-package publishing
Structure this repository as a workspace (e.g., `packages/core` publishing `@pixelinfinito/gravity-ui-compliance`, ready for `packages/truecanvas` in Phase 1b, shared `fixtures/`, `templates/`, and `.github/workflows/`), finalized by Phase 0 ADR `0005`.
- *Rationale*: Lets `@pixelinfinito/gravity-ui-compliance-truecanvas` release on pre-1.0 Truecanvas cadence without forcing version bumps on repos that do not prototype, while sharing registry types and test fixtures.

### 2. UI-kit classification and multi-strategy registry extraction
Classify installed `@gravity-ui/*` packages into UI kits vs. non-UI backend/tooling packages (ignoring `nodekit`, `expresskit`, `postgreskit`, `gateway`, `eslint-config`, `stylelint-config`, `i18n-*`, `uikit-themer`, etc. unless explicitly included). For each UI kit:
- Traverse public root and subpath exports from `package.json#exports` (`./react`, `./uikit`, `./atoms`, `./view`, `./pages/*`, etc.), skipping private `./_/*` subpaths.
- Fall back to `types`/`typings`/`main` + built stylesheet walking when `exports` is absent (`navigation`, `illustrations`, `onboarding`, `react-data-table`).
- Read `@gravity-ui/icons/metadata.json` directly for structured icon indexing.
- Record per-kit CSS variable prefixes and internal BEM class prefixes dynamically so `no-unknown-tokens` and `no-unsafe-overrides` work uniformly across all 23 kits.

### 3. Two-speed execution model (Pure-AST fast path vs. Type-checked CI path)
Separate pure-AST ESLint + Stylelint checks from type-checked TypeScript checks (`tsc --noEmit`, scoped `no-unsafe-*`, and later `@typescript-eslint/no-deprecated`).
- *Rationale*: Keeps pre-commit `< 10 s` and enables `< 200 ms` reuse by Phase 1b's MCP proxy and `watch` mode without paying TypeScript program startup on every edit.

### 4. Suggest-only policy for colors, native elements, and cross-library imports
Never register ESLint/Stylelint autofixers for `no-hardcoded-colors`, `no-native-component`, or `no-unapproved-ui-library`. Instead emit structured `replacement` payloads (including `@gravity-ui/date-components` for `input[type="date|time|datetime-local|month"]`, `@gravity-ui/table` for `table` on v8, `@gravity-ui/charts` for charting competitors, and property-appropriate semantic color tokens).
- *Rationale*: Semantic tokens share identical hex values in light mode and diverge in dark/high-contrast themes; native and third-party components have incompatible prop contracts.

### 5. Structured waiver mechanism and base-branch set-diff governance
Implement the waiver format selected in Phase 0 ADR `0003` (defaulting to single-line IDE-compatible `eslint-disable-next-line` / `stylelint-disable-next-line` directives carrying `-- <reason> (expires YYYY-MM-DD, owner @team)`, paired with `@eslint-community/eslint-comments/no-restricted-disable` and a custom Stylelint comment rule). Enforce human approval via a CI set-diff comparator against the PR base ref rather than relying on native `CODEOWNERS` for arbitrary feature files.

### 6. Fingerprint baseline & pluggable CLI extension hook
Compute each baseline entry key from `(normalizedRepoRelativePath, ruleId, astOrSelectorFingerprint)` with occurrence counts rather than line/column numbers. Design `gravity-ui-lint` command dispatch so optional companion subcommands (`truecanvas-mcp`, `watch`, `sync-registry --truecanvas`) register dynamically when `@pixelinfinito/gravity-ui-compliance-truecanvas` is installed, while always guaranteeing the compact 3-line summary footer.

## Risks / Trade-offs

- [Non-UI `@gravity-ui/*` package misclassified as a UI kit or vice versa] → Pair heuristic classification (React/UIKit peer + CSS/JSX exports) with explicit `registry.includePackages` / `registry.ignorePackages` config escapes.
- [Denylisting `react-grid-layout` breaks repos installing `@gravity-ui/dashkit`] → Restrict dependency-diff and `no-restricted-imports` checks to direct `package.json` entries and direct source imports so transitive dependencies inside `node_modules/@gravity-ui/dashkit` remain unaffected.
- [False positives > 2% on real pilot code for `no-hardcoded-colors` or `no-native-component`] → Ship explicit configuration escape hatches (chart palettes, SVG exemptions, router link allowlist, allowed wrapper directories) and triage >= 100 findings per rule on the pilot repo before declaring MVP exit.
- [Kit-specific non-`--g-` prefixes create unexpected conflicts with app-local custom properties] → Extract only prefixes actually declared inside installed UI `@gravity-ui/*` stylesheets and allow per-repo `ignorePrefixes` overrides.

## Migration Plan

1. Verify all Phase 0 ADRs (`0001`–`0007`) and stakeholder open questions are signed off.
2. Publish `@pixelinfinito/gravity-ui-compliance@1.0.0-alpha` to the chosen registry and onboard the pilot repository via `baseline init` + 7-file core footprint.
3. Run the pilot triage (target `< 2%` FP per rule, determinism diff, bypass negative suite, timing benchmarks).
4. Onboard a second repository using only `README.md` and shipped templates to validate self-serve adoption, then tag `1.0.0`.
