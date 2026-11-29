# Tasks: Policy-Driven Gate Core

## 1. Workspace & Policy Schema

- [ ] 1.1 Scaffold `packages/core` (`@pixelinfinito/gravity-ui-compliance`) exporting `/eslint`, `/stylelint`, `/registry`, and `gravity-ui-lint` with zero `postinstall` hooks; verify `npm pack --dry-run`.
- [ ] 1.2 Implement the versioned `policy-file` JSON schema validator failing closed on unknown fields, unsupported selectors, and missing pins; verify unit tests pass on valid and malformed policies.

## 2. Policy-Scoped Registry

- [ ] 2.1 Implement lazy registry extraction of tokens, class prefixes, Gravity `<Button>` props, and design-system exports + wrapper prop contracts keyed by lockfile, policy, and design-system export hashes; verify cache hit and workspace-export invalidation tests pass.

## 3. Policy-Driven Gate Rules & Presets

- [ ] 3.1 Implement wrapper-mode import boundary, exact Gravity allowlist/pin check (with optional denylist), and per-app restricted entry points rules; verify tests reject app Gravity imports and denied entry points.
- [ ] 3.2 Implement policy-driven forbidden intrinsic elements (with attribute selectors), forbidden intrinsic props, `no-restyle`, and single accessibility-exception path enforcement; verify violations name design-system exports (or direct extending the wrapper when missing).
- [ ] 3.3 Implement type-safe prop enforcement (`tsc --noEmit`, `ban-ts-comment`, scoped `no-explicit-any`/`no-unsafe-*`) plus the pure-AST `<Button>` prop ESLint check (ADR `0007`, respecting custom wrapper prop contracts); verify undeclared `<Button>` props (v7/v8) and `as any` prop casts fail while valid wrapper props pass.
- [ ] 3.4 Implement policy-driven `no-hardcoded-colors` (suggest-only), `no-unknown-tokens`, `no-unsafe-overrides` (with allowed theme roots), unconditional raw disable/TS-suppression ban (including `@ts-nocheck` and preset rules), and fail-closed canvas + untracked `routeDir` checks; verify unit tests pass.
- [ ] 3.5 Wire `/eslint` (extending `@gravity-ui/eslint-config` + `/a11y`, automatic JSX runtime) and `/stylelint` presets to read the policy file; verify neutral preset integration tests pass.

## 4. CLI, Templates & Neutral Exit Fixtures

- [ ] 4.1 Implement `gravity-ui-lint` (`check`, `sync-registry`, companion-command registration hook, `--policy`, `--staged`, `--changed`, `--format json`, deterministic JSON report, 3-line stderr footer) plus stop-hook (`--changed`) and pre-commit (`--staged`) templates; verify CLI and companion `--help` tests pass.
- [ ] 4.2 Author the neutral fixture suite (1 valid fixture + 6 invalid fixtures: raw button, app Gravity import, moved a11y exception, forbidden intrinsic prop, Gravity class prefix, denied restricted entry point); verify 1 pass and 6 failures.

## Workflow follow-up

- Archive `phase-1-mvp-compliance-gate` once the neutral fixture suite and v7/v8 `<Button>` tests pass cleanly.
