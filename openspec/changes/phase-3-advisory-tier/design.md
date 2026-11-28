# Design

## Context

See `proposal.md` for motivation and `phase-1-mvp-compliance-gate` / `phase-2-token-depth-and-rollout` for the deterministic gate tier, registry, and reusable GitHub Actions workflow. Phase 3 adds the separate advisory tier so high-judgment structural heuristics improve code review without ever weakening trust in the deterministic blocking gate.

## Goals / Non-Goals

**Goals:**
- Keep a strict, enforced wall between deterministic blocking rules (Gate tier) and heuristic non-blocking rules (Advisory tier).
- Surface `no-component-reimplementation`, `valid-component-composition`, and wider native-element suggestions directly on PR diffs as annotations.
- Measure real-world signal quality via a 30-PR resolution-rate target (>= 50% resolved before merge) and prune or tune noisy heuristics rather than forcing developers to ignore warnings.

**Non-Goals:**
- Promoting heuristic rules into blocking CI errors.
- Using LLMs during lint execution (heuristics remain deterministic AST/name/structure checks).
- Runtime visual regression, theming, or browser axe checks (Phase 4 remains scoped as a separate proposal).

## Decisions

### 1. Dedicated advisory tier in ESLint preset and JSON schema
Tag every advisory rule explicitly with `tier: "advisory"` in `gravity-ui-lint` metadata and map it to ESLint `warn` severity in the preset, ensuring `check` exit code calculation ignores `tier: "advisory"` findings even if `--max-warnings` is not used externally.
- *Rationale*: Guarantees advisory rules can never accidentally block a commit, agent stop hook, or CI merge.

### 2. Ecosystem-catalog routing and composition-aware exemption for `no-component-reimplementation`
Maintain a compact snapshot of the 23-kit Gravity UI ecosystem routing table (aligned with `gravity-ui/skills` `package-routing.md`) alongside the installed registry so `no-component-reimplementation` can recommend both installed kits and uninstalled official Gravity kits (`@gravity-ui/components`, `@gravity-ui/date-components`, `@gravity-ui/aikit`, `@gravity-ui/charts`, `@gravity-ui/dashkit`, `@gravity-ui/markdown-editor`, `@gravity-ui/page-constructor`). Before flagging a matching local component, inspect its JSX return tree: if it wraps or composes approved `@gravity-ui/*` primitives, exempt it; flag only components built primarily from raw HTML/CSS primitives or copy-pasted non-Gravity implementations.

### 3. Declarative composition and stylesheet-order table for `valid-component-composition`
Encode invalid parent-child, bare-`Modal` confirmation (`Modal` containing header + Cancel/Apply buttons -> `Dialog` or `@gravity-ui/components` `ConfirmDialog`), and stylesheet import-order checks (`fonts.css` -> `styles.css` -> custom theme CSS) in a small, version-aware declarative table grounded in `@gravity-ui/uikit` v7/v8 documentation and `gravity-ui/skills`.

### 4. GitHub PR diff annotation & 30-PR resolution tracking
Emit GitHub Actions workflow annotations (or PR review comment summary) scoped to PR-changed lines for advisory warnings, plus a JSON summary artifact recording initial vs. pre-merge advisory counts per PR.
- *Rationale*: Prevents warning fatigue on untouched legacy files and directly measures the >= 50% pre-merge resolution exit criterion.

## Risks / Trade-offs

- [High false-positive risk on `no-component-reimplementation` leads developers to ignore all PR annotations] → Scope annotations strictly to PR-changed files, exempt Gravity-composed wrappers, and disable any heuristic sub-check whose 30-PR resolution rate falls below target.
- [Teams mistakenly enable `--max-warnings 0` on the combined ESLint run, turning advisory heuristics into blockers] → Document the separation clearly in `docs/configuration.md` and keep `gravity-ui-lint check` gating strictly on `tier: "gate"` errors.
