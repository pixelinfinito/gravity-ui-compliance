# Spec Delta

## Purpose

Governs evidence-driven extensions to the policy-driven compliance engine so Phase 2 adds rules exclusively for concrete violations observed escaping Phase 1 during the first consumer's pilot journey.

## ADDED Requirements

### Requirement: Evidence-gated rule additions from pilot escapes
Phase 2 SHALL add new compliance rules or checks only for concrete violations observed getting past the Phase 1 gate during the first consumer's pilot journey, with each addition linked to a reproducible neutral regression fixture.

#### Scenario: Closing a violation observed escaping Phase 1 in pilot review
- **WHEN** a pilot pull request introduces a non-compliant pattern that passes the Phase 1 gate
- **THEN** the team records a minimal neutral failing fixture reproducing the escape and adds a targeted rule or check that catches it

#### Scenario: Rejecting speculative rules without pilot evidence
- **WHEN** a proposed rule has no observed pilot escape and no active backlog revival trigger
- **THEN** the requirement remains in `openspec/backlog.md` rather than entering Phase 2 implementation

### Requirement: Policy-driven extension without consumer-specific hardcoding
Every rule added during Phase 2 SHALL be configured through the versioned `policy-file` schema with fail-closed validation and SHALL contain zero consumer-specific names, package identifiers, or file paths.

#### Scenario: Parameterizing a pilot-driven rule via the policy schema
- **WHEN** a new check is implemented in response to a pilot escape
- **THEN** its behavior is driven by explicit fields in the validated policy schema, and committed engine regression fixtures use exclusively neutral fixture policies

### Requirement: False-positive triage and regression verification per addition
Every pilot-driven rule addition SHALL be verified against both the committed neutral fixture corpus and the pilot repository (using the pilot consumer's actual policy) for false positives and deterministic JSON output before being enabled as a blocking gate check.

#### Scenario: Verifying a new rule before enabling it at gate tier
- **WHEN** a pilot-driven rule runs across the pilot repository with the consumer's actual policy and across the neutral regression fixture suite
- **THEN** it catches the reproduced escape, introduces no unintended false positives on valid code, and preserves deterministic CLI JSON output
