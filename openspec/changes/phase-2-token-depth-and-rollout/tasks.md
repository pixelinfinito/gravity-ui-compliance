# Tasks

## 1. Extended Token, Typography, Radius, Spacing & Multi-Kit Deprecated-API Rules

- [ ] 1.1 Implement `no-private-tokens` across Stylelint and ESLint flagging `--g-color-private-*`, `--_*`, and non-public component variables across all installed UI `@gravity-ui/*` packages classified in Phase 0 ADR `0002` (suggest-only, no autofix) with unit tests and `docs/rules/no-private-tokens.md`, and verify all v7/v8 fixtures pass
- [ ] 1.2 Implement `no-hardcoded-typography` across Stylelint, ESLint inline styles, and raw Tailwind typography utilities (allowing mapped Gravity typography tokens/classes) with unit tests and `docs/rules/no-hardcoded-typography.md`, and verify fixtures cover picker-fallback utilities vs. Gravity bridge classes
- [ ] 1.3 Implement `no-hardcoded-border-radius` at warning severity across Stylelint, ESLint inline styles, and raw Tailwind radius utilities (allowing `--g-border-radius-*`, component radius tokens, `0`, `50%`, `9999px`/`full`) with unit tests and `docs/rules/no-hardcoded-border-radius.md`, and verify it suggests Gravity radius tokens without blocking
- [ ] 1.4 Wire `no-deprecated-api` (`@typescript-eslint/no-deprecated` and private subpath ban `@gravity-ui/markdown-editor/_/*` gating in CI, plus warning-severity `no-restricted-imports` on `@gravity-ui/uikit/legacy` with `@gravity-ui/table`/`@gravity-ui/normalized-list` guidance, `@gravity-ui/dynamic-forms/deprecated`, `@gravity-ui/charts/migration/v1`, and `@gravity-ui/chartkit` -> `@gravity-ui/charts`), document major-upgrade re-baselining in `docs/upgrading.md` and `docs/rules/no-deprecated-api.md`, and verify tests pass
- [ ] 1.5 Implement `no-hardcoded-spacing` at warning severity across Stylelint and ESLint with layout-property allowlists, unit tests, and `docs/rules/no-hardcoded-spacing.md`, and verify it emits warnings without blocking commits or CI
- [ ] 1.6 Implement mechanical-only safe auto-fixes (same-API symbol renames and subpath moves) and negative autofix tests verifying `--fix` never modifies hardcoded color literals, native HTML elements, or cross-library imports

## 2. `gravity-ui-lint init` Scaffolder & Monorepo Support

- [ ] 2.1 Implement `gravity-ui-lint init` (interactive and non-interactive CLI flags) auto-detecting installed UI `@gravity-ui/*` kits and generating the 7-file core footprint (plus Truecanvas prototyping files when selected) while idempotently merging into existing `AGENTS.md`, `CODEOWNERS`, `.gitignore`, and agent hook configs, with integration tests verifying clean scaffolding in fresh and pre-populated repos
- [ ] 2.2 Implement per-workspace registry resolution and `--workspace <path>` CLI support (including multi-lockfile and mixed `uikit` v7/v8 workspace resolution) and update the reusable GitHub Actions workflow and `docs/configuration.md`, verifying monorepo fixture tests resolve distinct v7 and v8 registries independently

## 3. Staged Rollout & False-Positive Gate

- [ ] 3.1 Update `docs/rules/README.md` and `CHANGELOG.md` for minor-release warning rollout, measure false-positive rates across adopting repositories over one release window verifying `< 2%` FP per rule before any major-version promotion to error, and record multi-repo onboarding verification

## Workflow follow-up

- Archive `phase-2-token-depth-and-rollout` after minor-release validation and FP telemetry meet `< 2%` per rule across adopting repos.
- Promote qualifying rules from warning to error only in a dedicated major SemVer release.
