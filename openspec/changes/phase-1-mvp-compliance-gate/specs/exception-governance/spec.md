# Spec Delta

## Purpose

Closes linter and TypeScript suppression escape hatches by requiring structured, time-limited, owner-attributed exceptions, human approval for new or swapped waivers, protected config ownership, and deterministic expiry evaluation.

## ADDED Requirements

### Requirement: Ban on raw linter disable directives and TypeScript suppression comments
The compliance engine SHALL fail the build on any unstructured `eslint-disable*` or `stylelint-disable*` comment targeting compliance rules and on any `@ts-ignore` or `@ts-expect-error` comment.

#### Scenario: Agent adds raw eslint-disable or ts-expect-error
- **WHEN** a file includes `// eslint-disable-next-line` targeting a compliance rule without required waiver metadata, or includes `// @ts-expect-error`
- **THEN** the lint gate fails and reports an unauthorized suppression error

### Requirement: Structured time-limited waiver format with required metadata
Approved exceptions SHALL conform to the Phase 0 ADR waiver format (defaulting to single-line IDE-compatible `// eslint-disable-next-line <rule> -- <reason> (expires YYYY-MM-DD, owner @team)` and Stylelint equivalent, or a centralized `gravity-ui-exceptions.json` manifest if selected in Phase 0), and missing reason, expiry date, or `@owner` SHALL be a gate-tier error.

#### Scenario: Validating structured waiver metadata
- **WHEN** a compliance waiver omits its reason, expiry date in `YYYY-MM-DD` format, or `@owner` handle
- **THEN** the compliance engine reports a gate-tier malformed-exception error

### Requirement: Base-branch set-diff human approval for new or swapped exceptions
CI SHALL compare the exact set of exception entries in the head branch against the base branch and require approval from the configured reviewer team whenever any new exception entry is added, even if an old exception was removed in the same pull request.

#### Scenario: Preventing waiver swap-outs without reviewer approval
- **WHEN** a pull request removes one existing waiver and adds one new waiver so the total exception count stays unchanged
- **THEN** the set-diff CI check detects the newly introduced waiver entry and blocks merge until approved by the configured reviewer team

### Requirement: Config protection without blocking routine dependency updates
The shipped `CODEOWNERS` template SHALL protect lint configs, `tsconfig.json`, `truecanvas.config.json`, agent MCP/hook configs (`.mcp.json`, `.cursor/`, `.vscode/mcp.json`, `.codex/`), `AGENTS.md`, `.github/workflows/*`, native-element mappings, denylist configs, and the generated Truecanvas token bridge, while leaving `package.json` guarded by the dependency-diff CI check instead of `CODEOWNERS`.

#### Scenario: Routine dependency PR vs. denylisted package PR
- **WHEN** an automated dependency PR updates an allowed package in `package.json`
- **THEN** it does not require design-system `CODEOWNERS` approval, whereas adding a denylisted UI/icon package fails the dependency-diff check

### Requirement: Deterministic PR expiry checks and scheduled repo-wide expiry alerts
PR CI SHALL fail on expired exceptions only in files touched by the pull request using `--as-of <date>` (defaulting to the commit timestamp) for historical determinism, while a scheduled compliance workflow SHALL scan the entire repository and open or update issues assigned to each expired waiver's `@owner`.

#### Scenario: Historical determinism and untouched expired waivers
- **WHEN** CI runs with `--as-of` pinned to the commit timestamp on a PR that does not modify a file containing an older expired waiver
- **THEN** repeated runs produce byte-identical JSON reports and the PR is not blocked by untouched expired waivers

### Requirement: Structured exception reporting
The compliance CLI SHALL emit every active exception with rule ID, file path, owner, reason, and expiry date in its JSON report and via `gravity-ui-lint exceptions report`.

#### Scenario: Generating an active exception inventory
- **WHEN** `gravity-ui-lint exceptions report --format json` executes
- **THEN** it outputs a deterministic JSON inventory of all active exceptions and counts grouped by rule and owner
