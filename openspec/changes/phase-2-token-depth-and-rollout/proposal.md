# Proposal: Pilot Feedback

## Why

Building speculative token-depth rules, auto-fixers, repo scaffolders, and multi-workspace monorepo machinery before observing real usage risks high maintenance overhead and false positives on rules the first consumer does not yet need. Per [ADR 0008](../../../docs/adr/0008-policy-driven-engine.md), Phase 2 is re-scoped to **Pilot feedback**: new rules and policy fields are added strictly in response to concrete compliance violations observed getting through during the first consumer's pilot journey, while previously planned token-depth, scaffolder, and monorepo requirements move to [`openspec/backlog.md`](../../backlog.md) with explicit revival triggers.

## What Changes

- Re-scope `phase-2-token-depth-and-rollout` to a single evidence-driven capability, `pilot-feedback`:
  - Add rules or policy checks **only** when a concrete violation escapes the Phase 1 policy-driven gate during the first consumer's pilot journey, backed by a minimal neutral regression fixture.
  - Keep every pilot-driven addition policy-driven and consumer-agnostic (zero consumer-specific names or paths in engine code).
  - Validate every addition for false positives on the pilot repository and neutral fixture corpus before enabling it as a blocking gate rule.
- Move all 7 requirements of `token-and-api-depth-rules` (`no-private-tokens`, `no-hardcoded-typography`, `no-hardcoded-border-radius`, `no-deprecated-api`, legacy subpath warnings, `no-hardcoded-spacing`, mechanical auto-fixes) and all 2 requirements of `scaffolding-and-monorepo` (`gravity-ui-lint init`, per-workspace monorepo registry) to [`openspec/backlog.md`](../../backlog.md).

## Capabilities

### New Capabilities
- `pilot-feedback`: Evidence-gated rule and policy-schema additions driven exclusively by real compliance escapes observed during the first consumer's pilot journey, verified against neutral fixtures and pilot triage.

### Modified Capabilities

## Impact

- Extends `packages/core` (`@pixelinfinito/gravity-ui-compliance`) only where empirical pilot escapes demonstrate a gap in Phase 1 enforcement.
- Preserves strict consumer neutrality: every new check is configured via the versioned policy schema rather than hardcoded consumer logic.
- Defers speculative token-depth, scaffolder, and multi-repo requirements to `openspec/backlog.md` until triggered.
