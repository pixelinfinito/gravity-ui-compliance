# Tasks

## 1. Workspace & Package Scaffolding

- [ ] 1.1 Initialize the repository workspace and `packages/core` manifest for `@pixelinfinito/gravity-ui-compliance` with ESM exports (`/eslint`, `/stylelint`, `/registry`), `gravity-ui-lint` bin, clean peerDependencies (`eslint`, `stylelint`, `typescript`), optional CSS-in-JS peerDependencies, and TypeScript build scripts, and verify `npm pack --dry-run` shows the expected entry points and zero `postinstall` hooks

## 2. Lazy Lockfile-Hashed Multi-Kit Package Registry

- [ ] 2.1 Implement the `@pixelinfinito/gravity-ui-compliance/registry` UI-kit classifier (excluding non-UI backend/tooling `@gravity-ui/*` packages with config overrides) and extractor covering root + public React subpath exports (`./react`, `./uikit`, `./atoms`, `./view`, `./pages/*`, skipping `./_/*`), `main`/`.d.ts`/CSS fallback for missing-`exports` packages (`navigation`, `illustrations`, `onboarding`, `react-data-table`), declared prop-set extraction for polymorphic-generic components (including `@gravity-ui/uikit` `Button`), `@gravity-ui/icons/metadata.json` ingestion, and per-kit CSS custom property and internal class prefixes, verifying unit tests pass across multi-kit v7 and v8 fixtures
- [ ] 2.2 Implement lockfile-hash caching under `node_modules/.cache/gravity-ui-compliance/` with lazy first-run generation and explicit `sync-registry`, plus the v7/v8- and kit-aware native-element mapping table (implementing Phase 0 ADR `0004` for `<table>` and `<input type="date|time|datetime-local|month">` -> `@gravity-ui/date-components`), and verify tests confirm cache reuse, invalidation on lockfile change, and `--ignore-scripts` compatibility

## 3. Gate-Tier ESLint & Stylelint Rules and Presets

- [ ] 3.1 Implement `no-native-component` (pure-AST JSX, `React.createElement`, static string tags, polymorphic `input[type]` including date/time -> `@gravity-ui/date-components`, router/download/card allowances, structural/semantic exemptions, local wrapper definition-site flagging) with unit tests covering v7 and v8 plus `docs/rules/no-native-component.md`, and verify 100% fixture detection with zero autofix mutations
- [ ] 3.2 Implement `no-hardcoded-colors` across Stylelint stylesheets, ESLint inline `style={{}}`, Tailwind default palette and arbitrary color utilities (`bg-white`, `text-neutral-700`, `bg-[#...]`), and opt-in CSS-in-JS ASTs (allowing mapped Gravity token classes, CSS keywords, inline `<svg>`, chart palettes; suggest-only semantic replacements) with unit tests and `docs/rules/no-hardcoded-colors.md`, and verify zero autofixes occur
- [ ] 3.3 Implement `no-unknown-tokens` (flagging registry-absent `var(...)` across `--g-*` and all installed UI-kit CSS variable prefixes) and `no-unsafe-overrides` (blocking extracted internal class prefixes across all installed UI kits and matching `[class*="..."]` attribute workarounds while allowlisting `.g-root`, `.g-root_theme_*`, and kit theme roots) with unit tests and `docs/rules/no-unknown-tokens.md` + `docs/rules/no-unsafe-overrides.md`, and verify all positive and negative fixtures pass
- [ ] 3.4 Implement `no-unapproved-ui-library` (configurable `no-restricted-imports` denylist covering competing UI, icon, date, chart, and direct `react-grid-layout` libraries without blocking transitive kit dependencies, shadcn `components.json` check, and CI `package.json` dependency-diff checker) and `valid-component-props` (`tsc --noEmit`, `@typescript-eslint/ban-ts-comment`, scoped `no-explicit-any` and `no-unsafe-*` on `@gravity-ui/*` component props, plus a targeted pure-AST ESLint rule checking `<Button>` and other polymorphic-generic Gravity component JSX attributes against their registry-declared prop sets) with tests covering v7 and v8 and rule docs, and verify bypass attempts fail
- [ ] 3.5 Assemble `@pixelinfinito/gravity-ui-compliance/eslint` (extending `@gravity-ui/eslint-config` + `/a11y`, supporting `canvas/**/*.canvas.tsx` with `<Canvas>`/`<Frame>` allowlist and generated `routeDir` exclusion) and `/stylelint` (extending `@gravity-ui/stylelint-config`) plus `docs/configuration.md` and `docs/rules/README.md`, and verify preset option tests pass

## 4. Exception Governance & Baseline Ceiling

- [ ] 4.1 Implement raw suppression bans (`@eslint-community/eslint-comments/no-restricted-disable`, Stylelint disable-comment rule, `@typescript-eslint/ban-ts-comment`) and structured waiver validation (per Phase 0 ADR `0003`: reason, `YYYY-MM-DD` expiry, `@owner`), and verify negative tests reject raw disables, `@ts-expect-error`, and malformed waivers
- [ ] 4.2 Implement base-branch exception set-diff approval verification, deterministic `--as-of <date>` touched-file expiry checks, repo-wide expiry scanner, and `exceptions report` output with tests covering 1-for-1 waiver swap rejection and repeated-run determinism, and document in `docs/exceptions-and-baseline.md`
- [ ] 4.3 Implement line-shift-resilient `(file, rule, fingerprint/count)` baseline storage (`gravity-ui-baseline.json`), `baseline init` / `baseline update`, and CI baseline ceiling diff checker (auto-allowing monotonic reductions, blocking additions/increases without reviewer approval), and verify tests cover line-shift stability, monotonic shrinkage, and unauthorized increase rejection

## 5. `gravity-ui-lint` CLI, Reusable Templates & Core Docs

- [ ] 5.1 Implement the `gravity-ui-lint` CLI (`check`, `sync-registry`, `baseline init`, `baseline update`, `exceptions report`, flags `--changed`, `--format json`, `--as-of <date>`, pluggable companion-command registry, structured `replacement` JSON schema, untracked-`routeDir` git check, and mandatory compact 3-line stderr summary tail) with CLI integration tests verifying exit codes, JSON schema, and 3-line footer
- [ ] 5.2 Author reusable GitHub Actions `workflow_call` (`.github/workflows/gravity-ui-compliance-reusable.yml`), scheduled expiry workflow template, Husky/`lint-staged` and Lefthook pre-commit templates, `CODEOWNERS` template (excluding `package.json`), and `AGENTS.md` + Claude Code/Cursor/Antigravity hook configs under `templates/`, and verify YAML/JSON syntax and template lint checks pass
- [ ] 5.3 Write `README.md`, `docs/agent-setup.md`, `docs/upgrading.md`, `CHANGELOG.md`, and `docs/contributing.md` matching actual CLI output and SemVer rollout guarantees, and verify documented CLI invocations and JSON schema examples against live CLI runs

## 6. Cross-Version Verification, Bypass Suite & Pilot Exit Gate

- [ ] 6.1 Configure the multi-kit v7 (`7.51.1`) and v8 (`8.3.0`) CI test matrix running the full fixture corpus, dedicated bypass-resistance negative suite (raw disables, `@ts-expect-error`, `as any`/spread casts, waiver swaps, baseline increases, denylisted deps, tracked `routeDir`, config edits, direct `.canvas.tsx` writes), and double-run JSON determinism diff, and verify 100% pass rate
- [ ] 6.2 Measure performance (`< 10 s` changed-file pure-AST pre-commit, `< 2 min` full CI) and complete pilot-repository false-positive triage (`< 2%` per gating rule over >= 100 findings or 100% if fewer) plus self-serve onboarding of a second repo using only `README.md` and shipped templates, and record verified metrics

## Workflow follow-up

- Archive `phase-1-mvp-compliance-gate` once all MVP acceptance criteria pass on the pilot repo and the second repo completes self-serve onboarding.
- Publish `@pixelinfinito/gravity-ui-compliance` following SemVer before beginning `phase-1b-truecanvas-prototyping` or `phase-2-token-depth-and-rollout`.
