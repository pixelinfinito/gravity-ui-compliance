# Proposal

## Why

Once the Phase 1 MVP gate stabilizes on the pilot repository, teams need deeper design-token enforcement across all installed `@gravity-ui/*` UI kits (banning private palette vars, hardcoded typography, hardcoded border radii, deprecated/internal kit subpaths, and unstandardized spacing), safe mechanical auto-fixes where semantics are preserved, self-serve project scaffolding (`gravity-ui-lint init`), and multi-workspace monorepo resolution so adoption scales across heterogeneous repositories.

## What Changes

- Add five extended compliance rules following the SemVer warn-before-gate rollout contract (`< 2%` false-positive rate over one release before promotion to error):
  - `no-private-tokens`: flags `--g-color-private-*`, internal `--_*` calculation variables, and non-public component/kit variables across all installed UI `@gravity-ui/*` packages verified in Phase 0 ADR `0002`.
  - `no-hardcoded-typography`: flags raw font-size/line-height/font-family literals across Stylelint and ESLint (including raw Tailwind font-size utilities when enabled).
  - `no-hardcoded-border-radius`: flags raw `border-radius` pixel/rem literals and unmapped Tailwind radius utilities (per official `gravity-ui/skills`), suggesting `--g-border-radius-{xs|s|m|l|xl}` and component `--g-*-border-radius` tokens while allowing `0`, `50%`, and `9999px`/`full`.
  - `no-deprecated-api`: pairs `@typescript-eslint/no-deprecated` (gating in CI) and private internal subpath blocking (`@gravity-ui/markdown-editor/_/*`) with advisory `no-restricted-imports` on legacy/deprecated kit subpaths (`@gravity-ui/uikit/legacy` with `@gravity-ui/table` / `@gravity-ui/normalized-list` routing, `@gravity-ui/dynamic-forms/deprecated`, `@gravity-ui/charts/migration/v1`, and superseded `@gravity-ui/chartkit` -> `@gravity-ui/charts`), paired with a documented re-baseline flow for major upgrades.
  - `no-hardcoded-spacing`: ships initially at warning severity across Stylelint and ESLint before promotion to gate tier in a future major release.
- Implement strictly mechanical, semantics-preserving auto-fixes (e.g., same-API symbol renames and subpath moves), explicitly continuing to prohibit auto-fixing color literals, native HTML elements, or cross-library imports.
- Deliver the `gravity-ui-lint init` scaffolder auto-detecting installed UI `@gravity-ui/*` kits and generating each adopting repo's 7-file core footprint (plus the 3+ Truecanvas prototyping files when prototyping mode is selected).
- Extend the lazy registry and `gravity-ui-lint` CLI (`--workspace <path>`) to support multi-workspace monorepos where individual packages run different `@gravity-ui/uikit` versions, companion kit sets, or lockfiles.

## Capabilities

### New Capabilities
- `token-and-api-depth-rules`: Extended token, typography, border-radius, spacing, and multi-kit deprecated/internal-API rules (`no-private-tokens`, `no-hardcoded-typography`, `no-hardcoded-border-radius`, `no-deprecated-api`, `no-hardcoded-spacing`) plus mechanical-only safe auto-fixes and major-upgrade re-baseline flows.
- `scaffolding-and-monorepo`: Self-serve `gravity-ui-lint init` repository scaffolder (with multi-kit auto-detection) and per-workspace registry/CLI resolution (`--workspace <path>`) for heterogeneous monorepos.

### Modified Capabilities

## Impact

- Extends `@pixelinfinito/gravity-ui-compliance` (`/eslint`, `/stylelint`, `/registry`, `gravity-ui-lint` CLI), its multi-kit fixture corpus, and documentation (`docs/rules/`, `docs/configuration.md`, `docs/upgrading.md`).
- Depends on `phase-1-mvp-compliance-gate` and Phase 0 ADRs `0002` and `0007` (component CSS variable boundaries and multi-kit deprecation inventory).
- Releases new rules at warning severity in a minor version per strict SemVer; rule promotions to gating errors ship only after holding `< 2%` FP for one release and require a major version bump.
