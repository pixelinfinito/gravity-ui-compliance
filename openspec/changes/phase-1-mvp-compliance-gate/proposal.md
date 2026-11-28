# Proposal

## Why

Teams and coding agents frequently bypass Gravity UI components, pull in competing UI, icon, date, chart, or grid libraries, hardcode colors, hallucinate CSS tokens, override internal package classes, or silence linters with raw disable comments. Enforcing Gravity UI compliance deterministically in tooling—across all installed `@gravity-ui/*` visual/UI kits rather than only `uikit`—prevents design-system drift in production pages and Truecanvas `.canvas.tsx` prototypes from day one.

## What Changes

- Publish the core npm package `@pixelinfinito/gravity-ui-compliance` with modular entry points (`/eslint`, `/stylelint`, `/registry`) and the `gravity-ui-lint` CLI binary, supporting both `@gravity-ui/uikit` v7 and v8 plus all installed `@gravity-ui/*` visual/UI companion kits.
- Implement lazy, lockfile-hashed package registry extraction (without `postinstall` hooks) with a UI-vs-non-UI `@gravity-ui/*` package classifier (excluding backend/build/lint packages like `nodekit`, `expresskit`, `eslint-config`), subpath React entrypoint discovery (`./react`, `./uikit`, `./atoms`, `./view`, `./pages/*`), missing-`exports` fallback (`navigation`, `illustrations`, `onboarding`, `react-data-table`), `@gravity-ui/icons/metadata.json` ingestion, dynamic extraction of all per-kit CSS custom property and internal class prefixes (beyond `.g-*`/`.gn-*`), and the v7/v8-aware native-element mapping (including `<input type="date|time|datetime-local">` -> `@gravity-ui/date-components`).
- Deliver the Phase 1 deterministic gate-tier rule suite: `no-native-component`, `no-unapproved-ui-library` (ecosystem-wide denylist covering UI, icon, date, chart, and dashboard-grid competitors + shadcn `components.json` + CI dependency-diff check), `valid-component-props` (`tsc --noEmit` + `ban-ts-comment` + scoped `no-explicit-any` / `no-unsafe-*` + targeted ESLint declared-prop check closing the polymorphic `<Button>` excess-property gap in v7 and v8), `no-hardcoded-colors` (stylesheets, inline styles, Tailwind classes, opt-in CSS-in-JS; suggest-only, never auto-fix), `no-unknown-tokens`, `no-unsafe-overrides`, `@gravity-ui/eslint-config/a11y`, and gate-tier linting of `canvas/**/*.canvas.tsx` with untracked-`routeDir` enforcement.
- Implement tamper-resistant exception governance banning unstructured disable directives and TS suppressions, enforcing structured waivers with expiry and owner metadata, blocking waiver swap-outs via base-branch set-diff approval checks, protecting config files via `CODEOWNERS` without blocking routine `package.json` dependency PRs, and supporting deterministic `--as-of <date>` expiry evaluation plus scheduled repo-wide alerts.
- Implement a line-shift-resilient committed baseline ceiling (`gravity-ui-baseline.json`) allowing frictionless monotonic reductions while requiring human approval for additions or increases.
- Ship reusable multi-repo adoption assets (GitHub Actions `workflow_call`, scheduled expiry workflow, Husky/Lefthook pre-commit templates, `CODEOWNERS` template, `AGENTS.md` + post-edit/stop hook configs, and full core documentation) alongside a comprehensive multi-kit v7/v8 fixture and bypass-resistance test suite.

## Capabilities

### New Capabilities
- `package-registry`: Lazy, lockfile-hashed extraction of installed `@gravity-ui/*` UI-kit component exports (root and subpath), CSS tokens, icon metadata, per-kit internal class prefixes, and native-element mappings without `postinstall` hooks.
- `gate-lint-rules`: Deterministic ESLint, Stylelint, TypeScript, and dependency-diff gating rules covering production code and Truecanvas `.canvas.tsx` files across `@gravity-ui/uikit` v7/v8 and all installed UI kits.
- `exception-governance`: Structured waiver syntax/manifest enforcement, raw suppression bans, base-branch set-diff approval gates, config protection, and deterministic expiry checks.
- `baseline-ceiling`: Line-shift-resilient `(file, rule, fingerprint/count)` baseline management with automatic monotonic shrinkage and guarded ceiling increases.
- `cli-and-distribution`: The `gravity-ui-lint` CLI with structured JSON output and 3-line summary tail, `@pixelinfinito/gravity-ui-compliance` package presets, reusable CI/Git/agent templates, SemVer policy, and onboarding docs.

### Modified Capabilities

## Impact

- Establishes the core `@pixelinfinito/gravity-ui-compliance` package, its multi-kit test fixture corpus, CI workflows, templates, and documentation (`README.md`, `docs/rules/`, `docs/configuration.md`, `docs/exceptions-and-baseline.md`, `docs/agent-setup.md`, `docs/upgrading.md`, `docs/contributing.md`).
- Depends on Phase 0 ADRs (`phase-0-verification-spikes`) for the finalized registry/classifier contract, waiver UX choice, simple `<table>` policy, multi-kit compatibility guidelines, and repo packaging layout.
- Unblocks pilot-repo onboarding (7-file core footprint) and serves as the gating foundation for `phase-1b-truecanvas-prototyping`, `phase-2-token-depth-and-rollout`, and `phase-3-advisory-tier`.
