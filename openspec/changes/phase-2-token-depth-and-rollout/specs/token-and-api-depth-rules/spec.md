# Spec Delta

## Purpose

Extends the compliance engine across all installed `@gravity-ui/*` UI kits with private-token, typography, border-radius, spacing, and deprecated/internal-API rules plus strictly mechanical semantics-preserving auto-fixes.

## ADDED Requirements

### Requirement: Private and internal Gravity CSS token enforcement across kits
The `no-private-tokens` rule SHALL flag usage of `--g-color-private-*` raw palette variables, internal `--_*` calculation variables, and non-public component variables across all installed UI `@gravity-ui/*` packages classified in Phase 0 ADR `0002`, suggesting documented public semantic tokens from the package registry without auto-fixing.

#### Scenario: Flagging private palette and internal calculation variables
- **WHEN** a stylesheet or inline style uses `var(--g-color-private-blue-500)` or `var(--_g-button-height)`
- **THEN** `no-private-tokens` reports a violation naming semantic replacement token categories without auto-fixing

### Requirement: Hardcoded typography enforcement across stylesheets and Tailwind
The `no-hardcoded-typography` rule SHALL flag raw font-size, line-height, and font-family literals in Stylelint stylesheets, ESLint inline styles, and raw Tailwind typography utilities (such as unmapped `text-[14px]` or default scale utilities when Tailwind/Truecanvas mode is enabled) while allowing mapped Gravity typography tokens and utility classes.

#### Scenario: Flagging raw Tailwind and CSS typography utilities
- **WHEN** code applies raw font-size utilities written by a picker fallback or literal `font-size: 13px` instead of Gravity typography tokens
- **THEN** `no-hardcoded-typography` flags the violation and suggests Gravity text tokens (`--g-text-*`)

### Requirement: Hardcoded border-radius token enforcement
The `no-hardcoded-border-radius` rule SHALL ship initially at warning severity across Stylelint, ESLint inline styles, and unmapped Tailwind radius utilities, flagging literal pixel/rem radii and suggesting `--g-border-radius-{xs|s|m|l|xl}` or component `--g-*-border-radius` tokens while allowing `0`, `50%`, `9999px`/`full`, and mapped Gravity radius classes.

#### Scenario: Flagging raw border-radius pixels while allowing circles and zero
- **WHEN** a stylesheet writes `border-radius: 8px` alongside `border-radius: 50%` and `border-radius: var(--g-border-radius-m)`
- **THEN** `no-hardcoded-border-radius` flags `8px` suggesting `--g-border-radius-*` and allows `50%` and `var(--g-border-radius-m)`

### Requirement: Deprecated API and private kit subpath gating
The `no-deprecated-api` capability SHALL run `@typescript-eslint/no-deprecated` at gate tier in CI for `@deprecated` JSDoc symbols and SHALL block imports from private internal `@gravity-ui/*` subpaths such as `@gravity-ui/markdown-editor/_/*`.

#### Scenario: Failing CI on @deprecated symbols and private internal subpaths
- **WHEN** code calls a `@deprecated` Gravity component prop or imports from `@gravity-ui/markdown-editor/_/internal`
- **THEN** CI fails at gate tier with a deterministic error

### Requirement: Multi-kit legacy subpath advisory checks and re-baseline flow
The `no-deprecated-api` capability SHALL emit advisory warnings via `no-restricted-imports` on legacy/migration subpaths across Gravity UI kits (`@gravity-ui/uikit/legacy`, `@gravity-ui/dynamic-forms/deprecated`, `@gravity-ui/charts/migration/v1`, and superseded `@gravity-ui/chartkit`) naming modern replacements (`@gravity-ui/table`, `@gravity-ui/normalized-list`, `@gravity-ui/charts`), paired with a documented major-upgrade re-baseline workflow.

#### Scenario: Warning cleanly on official v8 migration and legacy kit subpaths
- **WHEN** code imports `Table` or `List` from `@gravity-ui/uikit/legacy`, imports `@gravity-ui/dynamic-forms/deprecated`, or imports `@gravity-ui/chartkit`
- **THEN** the engine emits non-blocking advisory warnings recommending `@gravity-ui/table`, `@gravity-ui/normalized-list`, or `@gravity-ui/charts` without breaking official migration paths

### Requirement: Advisory-first hardcoded spacing enforcement
The `no-hardcoded-spacing` rule SHALL ship initially at warning severity across Stylelint and ESLint so teams can measure false-positive rates (must remain under 2% over one full release) before any major-version promotion to gate tier.

#### Scenario: Reporting hardcoded spacing as a non-blocking warning
- **WHEN** a stylesheet or inline style contains a literal spacing value not exempt by layout rules
- **THEN** `no-hardcoded-spacing` emits a warning without blocking commits or merges during its advisory release

### Requirement: Strictly mechanical semantics-preserving auto-fixes
Automatic fixes shipped by `@pixelinfinito/gravity-ui-compliance` SHALL be restricted exclusively to mechanical, semantics-preserving transformations such as same-API symbol renames or subpath moves, and SHALL NEVER auto-fix color literals, native HTML elements, or cross-library component imports.

#### Scenario: Refusing autofix on semantic-ambiguous violations
- **WHEN** ESLint or Stylelint runs with `--fix` on a file containing a hardcoded hex color, a native `<button>`, and a mechanical same-API subpath rename
- **THEN** only the mechanical subpath rename is auto-fixed while the color literal and native element remain untouched with suggestions
