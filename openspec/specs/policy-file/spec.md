# policy-file Specification

## Purpose

Defines the versioned, consumer-supplied JSON policy schema validated fail-closed on load so the compliance engine enforces wrapper-mode Gravity UI rules with zero consumer-specific hardcoding.

## Requirements

### Requirement: Versioned policy schema and load-time validation
The compliance engine SHALL load a consumer-supplied JSON policy file declaring a `schemaVersion` and validate it strictly against the schema before running any lint, registry, or CLI check.

#### Scenario: Loading a valid versioned policy file
- **WHEN** `gravity-ui-lint check --policy policy.json` runs with a policy matching the supported schema version
- **THEN** validation succeeds and every downstream registry and lint rule receives the parsed policy object

#### Scenario: Rejecting a missing or unsupported schema version
- **WHEN** a policy file omits `schemaVersion` or declares an unsupported version number
- **THEN** the engine exits non-zero before linting and reports an explicit schema-version error

### Requirement: Complete policy field coverage for wrapper-mode Gravity projects
The policy schema SHALL support fields for: the design-system package, exact pinned Gravity package allowlist, checked and excluded source globs, forbidden intrinsic elements (with attribute conditions and optional replacement mappings), forbidden intrinsic props, forbidden class prefixes, allowed theme-root selectors, forbidden color literal kinds, per-app restricted entry points, optional competing-library denylist, Truecanvas config, and one accessibility-exception path.

#### Scenario: Declaring a full neutral wrapper-mode policy
- **WHEN** a policy declares a design-system package, pinned Gravity packages, `input:not([type=hidden])` and `a[href]` selectors, `role`/`tabIndex`/`contentEditable`/`on*` props, forbidden class prefixes (such as `.g-`), allowed theme roots (such as `.g-root_theme_dark`), color literal kinds, per-app restricted entry points, and one accessibility-exception path
- **THEN** schema validation accepts the policy and exposes every field (including `.g-root_theme_dark` allowlisting) to the corresponding compliance rules

### Requirement: Fail-closed handling of unknown fields, unsupported selectors, and unanalysable input
The policy loader and rule engine SHALL fail closed with an explicit error on any unknown policy field, unsupported attribute selector syntax, or unanalysable input construct rather than silently passing.

#### Scenario: Policy contains an unknown property or unsupported selector
- **WHEN** a policy includes an unrecognized top-level field or an unsupported CSS selector such as `div:has(> button)`
- **THEN** validation fails immediately with an explicit diagnostic naming the invalid field or selector

#### Scenario: Source file contains an unanalysable dynamic construct on a guarded target
- **WHEN** a checked file spreads an opaque expression onto a guarded element or uses an unanalysable dynamic tag that bypasses static attribute inspection
- **THEN** the engine fails closed with an explicit unanalysable-input error rather than silently passing
