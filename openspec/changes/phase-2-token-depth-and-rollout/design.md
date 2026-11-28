# Design

## Context

See `proposal.md` for motivation, Phase 0 ADR `0002` for component CSS variable classification, and `phase-1-mvp-compliance-gate` for the core registry, CLI, baseline, and SemVer rollout framework. Phase 2 deepens token and API coverage while reducing adoption friction across additional repositories and monorepos.

## Goals / Non-Goals

**Goals:**
- Introduce `no-private-tokens`, `no-hardcoded-typography`, `no-hardcoded-border-radius`, `no-deprecated-api` (covering multi-kit legacy/deprecated/private subpaths), and `no-hardcoded-spacing` with zero unexpected breakage in adopting repos via SemVer warn-before-gate staging.
- Restrict auto-fixers strictly to mechanical, semantics-preserving edits.
- Provide `gravity-ui-lint init` (with installed UI-kit auto-detection) and per-workspace monorepo registry resolution (`--workspace <path>`) so onboarding scales beyond single-package repos.

**Non-Goals:**
- Promoting `no-hardcoded-spacing` or `@gravity-ui/uikit/legacy` imports to error severity inside the same release they first ship (must hold `< 2%` FP for one release first).
- Heuristic component-reimplementation or composition checks (deferred to `phase-3-advisory-tier`).

## Decisions

### 1. SemVer staged severity rollout
Ship every newly introduced rule at `warn` severity in a minor release (`1.x.0`), gather false-positive measurements across pilot/adopting repos (`< 2%` threshold over one release), and promote qualifying rules (`no-private-tokens`, `no-hardcoded-typography`, `no-hardcoded-spacing`) to `error` only in a major version (`2.0.0`).
- *Rationale*: Protects Renovate/Dependabot automated upgrades in adopting repositories from surprise CI failures.

### 2. Multi-kit handling of `no-deprecated-api`
Keep `@typescript-eslint/no-deprecated` and private internal subpath bans (`@gravity-ui/markdown-editor/_/*`) gating in CI, while keeping `no-restricted-imports` for official migration/legacy subpaths (`@gravity-ui/uikit/legacy`, `@gravity-ui/dynamic-forms/deprecated`, `@gravity-ui/charts/migration/v1`, and superseded `@gravity-ui/chartkit`) at `warn` severity initially, paired with a documented `baseline update` / re-baseline procedure for major upgrades.
- *Rationale*: Gravity UI's official v8 migration guide intentionally moves existing `Table`, `List` (toward `@gravity-ui/normalized-list`), `Menu`, and `DropdownMenu` consumers onto `@gravity-ui/uikit/legacy`, `@gravity-ui/navigation` v8 imports from `/legacy` internally, and legacy `chartkit` repos migrate gradually to `@gravity-ui/charts`.

### 3. Workspace-scoped registry cache keys
Key cached registries by `sha256(workspacePackageJson + nearestLockfile + resolvedGravityPkgVersions)` under `node_modules/.cache/gravity-ui-compliance/<workspace-hash>.json`.
- *Rationale*: Handles npm/pnpm/yarn workspaces, hoisted vs. nested `node_modules`, and multi-lockfile monorepos deterministically without cross-workspace bleed.

### 4. Idempotent `gravity-ui-lint init` file merging
Make `gravity-ui-lint init` detect existing `AGENTS.md`, `CODEOWNERS`, `.gitignore`, and agent hook JSON files, appending or merging clearly delimited compliance sections rather than clobbering user content, and supporting non-interactive flags for CI/automated tests.
- *Rationale*: Most target repos already have `AGENTS.md`, `CODEOWNERS`, or `.claude/settings.json`.

## Risks / Trade-offs

- [`no-hardcoded-spacing` triggers excessive layout false positives (grid tracks, max-widths, absolute offsets)] → Ships strictly at `warn` first with allowlists for layout-centric properties (`max-width`, `min-width`, `flex-basis`, viewport/percentage units) and is only promoted if FP stays `< 2%`.
- [`no-hardcoded-typography` clashes with Truecanvas fallback pickers if a repo lacks the token bridge] → Pair rule docs and error messages with instructions to run `sync-registry --truecanvas` on prototyping repos.
- [Monorepo root vs. workspace `tsconfig.json` complicates typed `@typescript-eslint/no-deprecated` in CI] → Resolve per-workspace `tsconfig.json` via `--workspace <path>` or workspace matrix inputs in the reusable GitHub Actions workflow.
