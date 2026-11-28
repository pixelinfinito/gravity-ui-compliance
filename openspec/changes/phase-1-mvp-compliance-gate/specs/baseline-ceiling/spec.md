# Spec Delta

## Purpose

Enables immediate day-one enforcement on existing codebases by grandfathering legacy violations into a line-shift-resilient committed baseline that shrinks without friction and blocks unauthorized regressions.

## ADDED Requirements

### Requirement: Line-shift-resilient committed baseline format
The baseline subsystem SHALL store grandfathered legacy violations in a committed `gravity-ui-baseline.json` keyed by `(file, rule, fingerprint/count)` rather than line numbers, and CI SHALL fail only on gate-tier violations not covered by the baseline.

#### Scenario: Adding imports at the top of a baselined file
- **WHEN** a developer inserts new import lines at the top of a file with grandfathered violations without introducing new violations
- **THEN** existing baseline fingerprints still match and CI passes without requiring baseline churn

#### Scenario: Introducing a new violation in a baselined file
- **WHEN** a developer adds a new violating element or color literal to a file that already has baselined violations
- **THEN** the violation exceeds the baseline entry and fails the gate

### Requirement: Baseline initialization and update commands
The CLI SHALL provide `gravity-ui-lint baseline init` to capture current violations into a new baseline file and `gravity-ui-lint baseline update` to refresh the committed baseline after intentional fixes or upgrades.

#### Scenario: Initializing a baseline on an existing repository
- **WHEN** a team runs `gravity-ui-lint baseline init` on a legacy codebase
- **THEN** `gravity-ui-baseline.json` is written with deterministic sorted `(file, rule, fingerprint/count)` entries and subsequent `gravity-ui-lint check` passes with zero unbaselined errors

### Requirement: Frictionless monotonic reduction and guarded baseline increases
CI SHALL automatically permit pull requests whose changes to `gravity-ui-baseline.json` strictly reduce or remove existing entries without requiring manual reviewer approval, and SHALL fail any pull request that adds new baseline entries or increases any count unless approved by the configured reviewer team.

#### Scenario: Removing tech debt shrinks the baseline without review friction
- **WHEN** a pull request fixes legacy violations and deletes or decrements matching entries in `gravity-ui-baseline.json`
- **THEN** the baseline ceiling CI check passes automatically without requiring design-system team approval

#### Scenario: Attempting to increase or swap baseline entries
- **WHEN** a pull request adds a new baseline entry or increases a count in `gravity-ui-baseline.json` without configured reviewer approval
- **THEN** the baseline ceiling CI check fails the build
