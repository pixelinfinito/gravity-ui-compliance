# cli-and-distribution Specification

## Purpose

Specifies the `@pixelinfinito/gravity-ui-compliance` package entry points, `gravity-ui-lint` CLI contract, structured JSON report, three-line summary footer, and single-consumer stop-hook and pre-commit templates.

## Requirements

### Requirement: Package entry points and clean optional peer dependencies
`@pixelinfinito/gravity-ui-compliance` SHALL export `/eslint`, `/stylelint`, and `/registry` plus the `gravity-ui-lint` binary, declaring `eslint`, `stylelint`, and `typescript` as clean peer dependencies and optional parsers as optional peer dependencies.

#### Scenario: Installing the compliance package without optional parsers
- **WHEN** a fixture repository without optional parser peer packages installs `@pixelinfinito/gravity-ui-compliance` (including with `--ignore-scripts`)
- **THEN** optional parser packages are not pulled into `node_modules`, and loading `/eslint`, `/stylelint`, `/registry`, and `gravity-ui-lint` succeeds cleanly

### Requirement: Unified CLI commands, flags, and structured JSON report
`gravity-ui-lint` SHALL support `check` (default) and `sync-registry` plus companion-command registration (e.g., `watch`), with `--policy <path>`, `--staged` (Git index snapshot), `--changed` (working-tree modified and untracked files), and `--format json`, emitting deterministic JSON violations with `ruleId`, `file`, `line`, `column`, `message`, `severity`, and optional `replacement` metadata.

#### Scenario: Running check with JSON output on replaceable and non-replacement violations
- **WHEN** `gravity-ui-lint check --policy policy.json --changed --format json` runs on files containing both a direct `@gravity-ui/uikit` `Button` import and a raw `@ts-ignore` comment
- **THEN** the CLI exits non-zero and prints deterministic JSON where the replaceable import includes the design-system `replacement` export and the `@ts-ignore` violation sets `replacement` to `null` (or omits it) with actionable fix guidance

### Requirement: Compact three-line summary footer for Truecanvas Git panel
Every `gravity-ui-lint` CLI run SHALL end its stderr human summary with a compact three-line footer so failures surfaced in Truecanvas's Git panel (which displays only the final three stderr lines) stay actionable.

#### Scenario: Pre-commit check fails inside Truecanvas Git panel
- **WHEN** `gravity-ui-lint check --staged` exits non-zero during a commit triggered from Truecanvas
- **THEN** the final three stderr lines report error count, primary rule and file, and the command for full output

### Requirement: Single-consumer agent stop-hook and pre-commit templates
The repository SHALL ship one pre-commit hook template invoking `gravity-ui-lint check --staged` (validating staged index contents even on partially staged files) and one agent stop-hook template invoking `gravity-ui-lint check --changed` (validating unstaged and newly created working-tree files), each taking a consumer policy path with zero hardcoded consumer names.

#### Scenario: Wiring the stop-hook and pre-commit templates into a consumer repo
- **WHEN** a consumer copies both templates pointing at its policy file, stages a violating hunk while fixing it only in the working tree, or leaves an unstaged/new violating file from an agent edit
- **THEN** pre-commit (`--staged`) rejects the partially staged violation from the Git index and the agent stop hook (`--changed`) catches unstaged and untracked working-tree violations with zero engine code modifications
