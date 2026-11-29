# Spec Delta

## Purpose

Specifies the `@pixelinfinito/gravity-ui-compliance` package entry points, `gravity-ui-lint` CLI contract, structured JSON report, three-line summary footer, and single-consumer stop-hook and pre-commit templates.

## ADDED Requirements

### Requirement: Package entry points and clean optional peer dependencies
`@pixelinfinito/gravity-ui-compliance` SHALL export `/eslint`, `/stylelint`, and `/registry` plus the `gravity-ui-lint` binary, declaring `eslint`, `stylelint`, and `typescript` as clean peer dependencies and optional parsers as optional peer dependencies.

#### Scenario: Installing the compliance package without optional parsers
- **WHEN** a repository installs `@pixelinfinito/gravity-ui-compliance` with `--ignore-scripts`
- **THEN** installation succeeds cleanly and exposes `/eslint`, `/stylelint`, `/registry`, and `gravity-ui-lint`

### Requirement: Unified CLI commands, flags, and structured JSON report
`gravity-ui-lint` SHALL support `check` (default) and `sync-registry` with `--policy <path>`, `--changed`, and `--format json`, emitting deterministic JSON violations with `ruleId`, `file`, `line`, `column`, `message`, `severity`, and design-system `replacement` metadata.

#### Scenario: Running check with JSON output on a violating file
- **WHEN** `gravity-ui-lint check --policy policy.json --changed --format json` runs on a file with a gate violation
- **THEN** the CLI exits non-zero and prints deterministic JSON naming the design-system replacement export

### Requirement: Compact three-line summary footer for Truecanvas Git panel
Every `gravity-ui-lint` CLI run SHALL end its stderr human summary with a compact three-line footer so failures surfaced in Truecanvas's Git panel (which displays only the final three stderr lines) stay actionable.

#### Scenario: Pre-commit check fails inside Truecanvas Git panel
- **WHEN** `gravity-ui-lint --changed` exits non-zero during a commit triggered from Truecanvas
- **THEN** the final three stderr lines report error count, primary rule and file, and the command for full output

### Requirement: Single-consumer agent stop-hook and pre-commit templates
The repository SHALL ship one agent stop-hook configuration template and one pre-commit hook template invoking `gravity-ui-lint --changed` with a consumer-supplied policy path and zero hardcoded consumer names.

#### Scenario: Wiring the stop-hook and pre-commit templates into a consumer repo
- **WHEN** a consumer copies the stop-hook and pre-commit templates and points them at its policy file
- **THEN** both hooks block non-compliant edits via `gravity-ui-lint --changed` with zero engine code modifications
