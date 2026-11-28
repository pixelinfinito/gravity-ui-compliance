# phase-0-decision-records Specification

## Purpose

Defines the structured Phase 0 findings report and Architecture Decision Records (ADRs) required to close technical and ecosystem unknowns across all `@gravity-ui/*` UI kits and gate entry into Phase 1 and Phase 1b.

## Requirements

### Requirement: Machine-readable and human-readable Phase 0 findings report
Phase 0 SHALL produce a committed findings report summarizing the exact pass/fail outcome, measured evidence, package versions, and 23-kit compatibility matrix for every Track A and Track B spike.

#### Scenario: Reviewing spike outcomes before Phase 1 kickoff
- **WHEN** all Track A and Track B spikes have completed
- **THEN** a committed report records exact pinned npm versions tested, yes/no answers for every spike, the 23-UI-kit v7/v8/React 19 compatibility matrix, raw evidence paths, and newly discovered package edge cases

### Requirement: Architecture Decision Records locking Phase 1 contracts
Phase 0 SHALL produce committed Architecture Decision Records resolving the multi-kit registry and UI-package classifier contract, component CSS variable boundaries across kits, waiver UX (structured inline comments vs. CODEOWNERS-protected `gravity-ui-exceptions.json` manifest), simple semantic `<table>` policy, repository packaging layout, and multi-kit v7/v8 deprecation boundaries.

#### Scenario: Locking registry, waiver UX, table, and multi-kit contracts
- **WHEN** reviewers evaluate the Phase 0 ADRs
- **THEN** each ADR states the chosen option, rejected alternatives, trade-offs, and exact schema or rule contract consumed by `phase-1-mvp-compliance-gate` through `phase-3-advisory-tier`

### Requirement: Truecanvas Phase 1b go or re-scope verdict
Phase 0 SHALL record an explicit go, re-scope, or no-go verdict for `phase-1b-truecanvas-prototyping` grounded in Spikes (a) through (e), naming the selected provider path, pinned Truecanvas version, and multi-kit `libraries` limitations without defaulting to a fork if Spike (c) fails.

#### Scenario: Spike (c) fails to find a fork-free provider path
- **WHEN** Spike (c) demonstrates that neither Next.js root layout nor per-frame wrapper renders Gravity components acceptably
- **THEN** the Phase 0 decision record marks Phase 1b as `re-scope` (upstream PR vs. drop in-canvas provider rendering) rather than approving a Truecanvas fork by default

### Requirement: Open team policy checklist handoff
Phase 0 SHALL maintain a tracked checklist of non-technical team decisions required prior to Phase 1 implementation, separating confirmed choices from pending stakeholder inputs (pilot repo, active `@gravity-ui/*` kit list, CODEOWNERS group, npm registry target, styling stacks, Tailwind-in-prod acceptance, and strict vs. sketch MCP default).

#### Scenario: Tracking unresolved team decisions before Phase 1
- **WHEN** technical spikes finish while organizational decisions remain open
- **THEN** the decision record lists each unresolved team input with its recommended default and the exact downstream spec requirement it affects
