# ADR 0003: Exception & Waiver UX (Structured Inline Comments vs. Manifest)

- **Status:** Accepted (Phase 0 recommendation; stakeholder policy sign-off tracked in `docs/phase-0-findings.md`)
- **Date:** 2026-11-28
- **Evidence:** Phase 1 `exception-governance` requirements and `no-eslint-disable` bypass-resistance analysis.

## Context

Compliance gates fail in practice when either (a) developers and coding agents silence rules with raw `// eslint-disable-next-line`, `/* stylelint-disable */`, or `@ts-ignore`, or (b) legitimate edge cases require so much friction that teams turn off the linter entirely. Two candidate waiver mechanisms exist:

1. **Structured inline comments** (`// gravity-ui-waiver: <rule> | reason: <text> | owner: @handle | expires: YYYY-MM-DD`) paired with a CI base-branch diff check.
2. **Centralized CODEOWNERS-protected manifest** (`gravity-ui-exceptions.json`) with no inline suppression comments allowed anywhere.

## Decision

Adopt a **Hybrid Dual-Layer Waiver Contract** with **CODEOWNERS-protected `gravity-ui-exceptions.json` as the authoritative approval ledger** and **optional structured inline reference comments (`gravity-ui-waiver: <id>`) only when linked to an approved manifest entry** (defaulting to manifest-only for new waivers):

1. **Raw suppression directives are unconditionally banned (Gate tier):**
   - `eslint-disable*`, `stylelint-disable*`, `@ts-ignore`, `@ts-expect-error` (without rule-approved narrow escape), and `@ts-nocheck` touching Gravity compliance rules are rejected by ESLint/Stylelint/CLI AST checks.
2. **Authoritative Manifest (`gravity-ui-exceptions.json`, CODEOWNERS-protected):**
   - Every active waiver lives in `gravity-ui-exceptions.json` at the repo (or workspace) root, protected by `CODEOWNERS` requiring design-system team review.
   - Schema per entry:
     ```json
     {
       "id": "WVR-2026-001",
       "file": "src/features/editor/Toolbar.tsx",
       "rule": "gravity-ui/no-native-component",
       "fingerprint": "sha256:...",
       "reason": "Custom canvas overlay button requires pointer capture not supported by uikit@8.3.0 Button",
       "owner": "@team-design-system",
       "ticket": "UI-1234",
       "expires": "2027-03-01"
     }
     ```
   - `fingerprint` binds the waiver to the specific AST/CSS node signature (file + rule + normalized node snippet), surviving line-number shifts while **blocking waiver swap-outs** (an agent cannot delete one violation and reuse the waiver for another).
3. **Deterministic Expiry & Base-Branch Set-Diff Approval Gate:**
   - `gravity-ui-lint` accepts `--as-of <YYYY-MM-DD>` (defaulting to current UTC date in CI) so expiry checks are 100% deterministic in tests and reproducible builds.
   - CI compares `gravity-ui-exceptions.json` against the PR base branch:
     - **Removing or shortening** an existing waiver passes without design-system escalation.
     - **Adding, extending `expires`, or changing `fingerprint`/`rule`/`file`** requires `CODEOWNERS` approval (enforced automatically by GitHub branch protection on `gravity-ui-exceptions.json`).
   - A scheduled weekly workflow opens/updates an issue for waivers expiring within 14 days.
4. **Optional inline visibility tag (non-authoritative):**
   - Developers may optionally add `// gravity-ui-waiver-ref: WVR-2026-001` next to the waived line for reader clarity, but the comment alone has zero suppression effect without a matching unexpired entry in `gravity-ui-exceptions.json`.

## Rejected Alternatives

- **Inline structured comments as the sole authority:** Rejected because coding agents can trivially emit syntactically valid inline comments (`// gravity-ui-waiver: ... | owner: @me | expires: 2099-01-01`) inside any source file PR without triggering `CODEOWNERS` review on a central file. Protecting every source file via CODEOWNERS is infeasible.
- **Inline comments + CI diff bot requiring human label:** Rejected as primary mechanism because custom PR-label bots are harder to enforce reliably across repos than native GitHub `CODEOWNERS` on a single JSON manifest file.
- **Permanent waivers without `expires`:** Rejected because temporary platform gaps (e.g. a missing Gravity kit prop) become permanent tech debt once fixed upstream.

## Downstream Phase 1–3 Contracts

- **Phase 1 (`exception-governance`, `cli-and-distribution`):**
  - Implement `gravity-ui-exceptions.json` schema validation, `--as-of <YYYY-MM-DD>` evaluation, base-branch waiver set-diff check (`gravity-ui-lint check-waivers --base <ref>`), raw-disable ban rules, and `CODEOWNERS` template protecting `gravity-ui-exceptions.json`, `gravity-ui-baseline.json`, and compliance config files (explicitly NOT protecting `package.json` so routine dependency PRs stay unblocked).
- **Phase 1b (`truecanvas-mcp-proxy`):**
  - Agents editing `.canvas.tsx` over MCP cannot modify `gravity-ui-exceptions.json` and cannot insert `eslint-disable` comments; proxy rejects any such edit in `< 200 ms`.
- **Phase 2–3:**
  - Advisory-tier rules (Phase 3) never require waivers since they are non-blocking warnings.
