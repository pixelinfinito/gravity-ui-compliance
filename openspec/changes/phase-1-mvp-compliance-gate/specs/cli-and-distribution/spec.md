# Spec Delta

## Purpose

Specifies the `@pixelinfinito/gravity-ui-compliance` package surface, `gravity-ui-lint` CLI contract, structured JSON output, reusable multi-repo templates, SemVer policy, and required onboarding documentation.

## ADDED Requirements

### Requirement: Package entry points and clean optional peer dependencies
`@pixelinfinito/gravity-ui-compliance` SHALL export `/eslint`, `/stylelint`, and `/registry` plus the `gravity-ui-lint` binary, declaring `eslint`, `stylelint`, and `typescript` as clean peer dependencies and CSS-in-JS parsers as optional peer dependencies.

#### Scenario: SCSS-only repository installs the compliance package
- **WHEN** a repository using only SCSS installs `@pixelinfinito/gravity-ui-compliance`
- **THEN** installation succeeds without requiring optional CSS-in-JS parser packages

### Requirement: Unified CLI commands, flags, and structured JSON report
`gravity-ui-lint` SHALL support `check` (default), `sync-registry`, `baseline init`, `baseline update`, and `exceptions report` along with `--changed`, `--format json`, and `--as-of <date>`, emitting structured JSON violations with `ruleId`, `file`, `line`, `column`, `message`, `severity`, and structured `replacement` (`component`/`token` and `package`) fields.

#### Scenario: Agent parses structured JSON violation output
- **WHEN** an agent stop hook runs `gravity-ui-lint --changed --format json` against a file with a gate-tier violation
- **THEN** the CLI exits non-zero and outputs deterministic JSON containing structured `replacement` metadata and active exception summaries

### Requirement: Compact three-line summary footer for Truecanvas Git panel
Every `gravity-ui-lint` CLI run SHALL end its stderr/human output with a compact three-line summary so failures surfaced through Truecanvas's Git panel (which displays only the final three stderr lines) remain actionable.

#### Scenario: Pre-commit hook fails from Truecanvas Git panel
- **WHEN** `gravity-ui-lint --changed` fails during a commit triggered in Truecanvas's Git panel
- **THEN** the final three lines of stderr summarize error count, primary rule/file, and how to inspect the full report

### Requirement: Reusable multi-repo CI, Git, and agent adoption templates
The repository SHALL ship a parameterized reusable GitHub Actions workflow (`workflow_call` accepting `approver-team`, `node-version`, `package-manager`, `workspaces`, and `as-of`), a scheduled expiry workflow template, Husky/`lint-staged` and Lefthook pre-commit templates, a `CODEOWNERS` template, and an agent integration bundle (`AGENTS.md` snippet plus Claude Code, Cursor, and Antigravity post-edit/stop hook configs).

#### Scenario: Second repository onboards using only README and templates
- **WHEN** an adopting repository copies the reusable workflow call, preset configs, `CODEOWNERS`, and agent hook templates
- **THEN** its full compliance setup requires only the 7-file core footprint with no hardcoded team names or package managers

### Requirement: Strict SemVer rollout and performance/determinism guarantees
The compliance package SHALL follow strict SemVer (new rules at warning severity in minor versions; promotion to error only in major versions) and meet MVP operational targets: identical JSON on repeated runs with pinned `--as-of`, `< 10 s` pre-commit on changed files (pure-AST path), `< 2 min` full CI run, `100%` detection on the violating fixture corpus, `< 2%` per-rule false-positive rate on real pilot code, and v7/v8 CI matrix coverage.

#### Scenario: Repeated CI runs produce identical output
- **WHEN** `gravity-ui-lint check --format json --as-of <commit-date>` runs twice on the same commit in CI
- **THEN** the two JSON reports diff identically

### Requirement: Core self-serve documentation set
`@pixelinfinito/gravity-ui-compliance` SHALL ship `README.md`, `docs/rules/README.md`, one `docs/rules/<rule>.md` per implemented rule, `docs/configuration.md`, `docs/exceptions-and-baseline.md`, `docs/agent-setup.md`, `docs/upgrading.md`, `CHANGELOG.md`, and `docs/contributing.md`.

#### Scenario: Verifying documented rule examples and CLI commands
- **WHEN** documentation verification runs in CI
- **THEN** every shipped Phase 1 rule has a matching `docs/rules/<rule>.md` page with rationale, bad/good examples, options, and edge cases, and the JSON schema documented in `docs/agent-setup.md` matches actual CLI output
