# Tasks: Pilot Feedback

## 1. Pilot Escape Triage & Intake

- [ ] 1.1 Log concrete compliance escapes observed getting past Phase 1 during the first consumer's pilot journey; produce a minimal neutral failing fixture for each escape.
- [ ] 1.2 Match each logged escape against `openspec/backlog.md` revival triggers or define a minimal schema-versioned policy extension; confirm zero consumer-specific names or paths.

## 2. Targeted Rule Implementation & Verification

- [ ] 2.1 Implement policy-driven checks strictly for the logged pilot escapes with fail-closed schema validation; verify each new check fails its neutral escape fixture and passes valid fixtures.
- [ ] 2.2 Run new checks across the pilot repository to triage false positives and verify deterministic JSON output; enable validated checks at gate tier and record pilot results.

## Workflow follow-up

- Archive `phase-2-token-depth-and-rollout` once pilot escapes are closed and verified cleanly on the pilot repository.
