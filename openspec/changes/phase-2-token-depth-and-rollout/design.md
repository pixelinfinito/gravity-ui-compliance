# Design: Pilot Feedback

## Context

See `proposal.md` and [ADR 0008](../../../docs/adr/0008-policy-driven-engine.md). Once `phase-1-mvp-compliance-gate` runs on the first consumer's greenfield monorepo, Phase 2 closes only the real gaps observed during pilot development rather than shipping speculative rules upfront.

## Goals / Non-Goals

**Goals:**
- Capture every compliance escape observed during the first consumer's pilot journey as a reproducible neutral fixture before authoring a rule or policy-schema extension.
- Parameterize every new rule strictly through the versioned `policy-file` schema so zero consumer-specific names, package identifiers, or file paths enter the engine.
- Triage false positives on the pilot repository and verify determinism before promoting any pilot-driven rule to blocking severity.

**Non-Goals:**
- Pre-building `no-private-tokens`, `no-hardcoded-typography`, `no-hardcoded-border-radius`, `no-deprecated-api`, `no-hardcoded-spacing`, mechanical auto-fixers, `gravity-ui-lint init`, or heterogeneous monorepo `--workspace` resolution unless triggered by pilot escapes or a second consumer (all tracked in [`openspec/backlog.md`](../../backlog.md)).
- Heuristic advisory-tier rules (parked in [`openspec/backlog.md`](../../backlog.md)).

## Decisions

### 1. Escape-First Intake Contract
Every Phase 2 rule addition starts from an observed pilot escape: (a) a short incident note stating what bypassed Phase 1, (b) a minimal neutral failing fixture reproducing the escape, and (c) confirmation that no existing policy field already covers it. If the escape matches an entry in `openspec/backlog.md`, revive only that specific requirement.

### 2. Policy-Parameterized Extensions Only
Every new check adds an opt-in or schema-versioned field to `policy-file` (preserving fail-closed validation on unknown fields) rather than hardcoding rules or consumer paths.

### 3. Pilot Verification Before Gate Promotion
Each pilot-driven rule runs against the pilot repository and the neutral fixture suite to verify zero regressions, low false positives, and deterministic JSON output before blocking commits or CI.

## Risks / Trade-offs

- [Delaying rules until an escape is seen allows the first instance to land in review] -> Acceptable on a greenfield pilot where code review and Phase 1's wrapper-mode gate already block raw primitives, direct Gravity imports, restyling, and raw disables; avoids building unused rules.
