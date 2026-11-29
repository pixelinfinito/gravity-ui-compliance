# ADR 0008: Policy-Driven Engine, Wrapper Mode Primary, and Deferred Capabilities

- **Status:** Proposed (supersedes [ADR 0004](0004-native-table-policy.md) and [ADR 0007](0007-multi-kit-ecosystem-and-compat.md) in part; refines [ADR 0001](0001-registry-extraction-contract.md), [ADR 0003](0003-waiver-ux.md), [ADR 0005](0005-repo-packaging-layout.md), and [ADR 0006](0006-truecanvas-go-nogo-and-provider.md))
- **Date:** 2026-11-29
- **Context:** Re-scoping the Gravity UI Compliance Engine into a generic, consumer-agnostic development tool for Gravity UI projects.

## Context

The compliance engine was initially planned around multi-repo adoption of direct `@gravity-ui/*` imports across heterogeneous legacy codebases (requiring baselines, waiver governance, multi-repo CI workflows, a Tailwind v4 Truecanvas token bridge, and a Truecanvas MCP proxy).

The engine is now decoupled from any single product and repositioned as a generic, **policy-driven** development tool. Its first consumer is a greenfield monorepo with the following shape:
- One design-system package is the sole importer of `@gravity-ui/*`; application packages consume only the design-system package's exports.
- Allowed Gravity packages are declared as an exact pinned allowlist (e.g., `@gravity-ui/uikit` `7.51.0` on React `19.3`).
- Tailwind is not used.
- Because the codebase is greenfield, missing UI primitives are added to the design-system package rather than waived or baselined.
- Truecanvas is strictly a development-only prototyping surface excluded from production builds.

The engine itself must contain **zero consumer-specific names, package identifiers, or file paths**.

## Decision

1. **Policy-Driven Engine Owned by the Consumer:**
   - The engine hardcodes no element mappings, competing-library denylists, package names, or app paths.
   - Every rule reads a versioned JSON policy file supplied by the consumer and validated on load.
   - Unknown fields, unsupported selectors, and unanalysable inputs **fail closed** with explicit errors; nothing is silently passed.
2. **Wrapper Mode Is the Primary Mode:**
   - The policy identifies a single design-system package as the sole permitted `@gravity-ui/*` importer and primitive owner.
   - Direct `@gravity-ui/*` imports outside the design-system package fail at gate tier.
   - For component and import replacement rules, violation messages name a matching export from the design-system package when one exists (resolved via explicit policy replacement mapping for differently named exports or by matching the package's extracted export names), never recommend a direct `@gravity-ui/*` import, and when no matching wrapper export exists yet direct the author to add/expose the primitive in the design-system package. Non-replacement rules (e.g., raw suppression bans, untracked `routeDir`, version-pin mismatches) emit actionable rule-specific fix messages without inventing an export.
   - Additional wrapper-mode guardrails (`no-restyle`, forbidden intrinsic interactive props, per-app restricted entry points, and a single configured accessibility-exception path) are first-class policy fields.
3. **Deferred Capabilities (Moved to `openspec/backlog.md` Until Triggered):**
   - **Baseline ceiling (`baseline-ceiling`):** Deferred until an adopting consumer brings a legacy codebase that cannot reach zero violations on day one.
   - **Waiver governance (`exception-governance`, except raw-disable bans):** Deferred until a real greenfield escape cannot be resolved by extending the design-system package or a second consumer requires time-limited exceptions. The unconditional ban on raw `eslint-disable*`, `stylelint-disable*`, `@ts-ignore`, `@ts-expect-error`, and `@ts-nocheck` moves directly into `gate-lint-rules`.
   - **Built-in native `<table>` / `<input>` mappings and direct Gravity replacement defaults (supersedes ADR 0004 in part):** Deferred to `openspec/backlog.md` until a non-wrapper direct-import consumer onboards; wrapper-mode intrinsic element restrictions are driven strictly by the consumer's policy file.
   - **Multi-repo distribution (reusable `workflow_call`, `CODEOWNERS` template, SemVer rollout policy, `< 2 min` full-CI latency SLA, self-serve doc set, `init` scaffolder, multi-workspace monorepo registry):** Deferred until a second consumer repository or large legacy codebase triggers them.
   - **Truecanvas Tailwind token bridge (`truecanvas-token-bridge` CSS bridge, staleness check, and ADR 0007's `sync-registry --truecanvas` multi-kit `libraries` discovery & compatibility warnings):** Deferred until a consumer enables Tailwind alongside Truecanvas or adopts multiple direct Gravity UI kits.
   - **Truecanvas MCP proxy (`truecanvas-mcp-proxy`):** Deferred until demonstrated agent compliance misses in live Truecanvas sessions justify a proxy in front of Truecanvas MCP (Phase 0 Spike (d) rollback evidence in `b7b6260` is preserved for revival).
   - **Pre-defined Phase 2 token-depth rules and Phase 3 advisory heuristics:** Deferred to `openspec/backlog.md`; Phase 2 is re-scoped to **Pilot feedback**, adding rules only for concrete violations observed getting through during the first consumer's pilot journey.
4. **Truecanvas Stack Compatibility (Supersedes ADR 0007 in Part):**
   - Truecanvas requires **React 19 and Node 22+**.
   - `@gravity-ui/uikit@8.3.0` on React `19.1.0` is empirically verified in Phase 0 Track B.
   - `@gravity-ui/uikit@7.51.x` on React 19 is peer-compatible per npm metadata (`peerDependencies.react: "^16.14.0 || ^17.0.0 || ^18.0.0 || ^19.0.0"`), **but unverified in Truecanvas**, pending the single open Phase 1b verification task (rendering a design-system-wrapped component in a Truecanvas `0.7.2` canvas on `uikit 7.51.0` + `React 19.3`).
   - ADR `0007`'s six-kit breakdown splits into two React 18-capped kits (`graph`, `onboarding`, incompatible with React 19 / Truecanvas regardless of `uikit` version) and four `uikit ^7`-only kits (`chartkit`, `markdown-editor`, `blog-constructor`, `timeline`, incompatible with `uikit` v8 rather than `uikit 7.51.x` on React 19). ADR `0007`'s automated `sync-registry --truecanvas` warning contract (Decision 1 and Downstream Phase 1b bullet) is deferred to `openspec/backlog.md` with multi-kit `libraries` discovery.
   - If that Phase 1b rendering verification fails, the engine MUST NOT silently reimpose a `uikit` v8 requirement; instead, record the failure and raise it as an explicit decision for the consumer.

## Rejected Alternatives

- **Hardcoding wrapper paths or first-consumer package names inside the compliance package:** Rejected because it couples the tool to one product and prevents reuse across other Gravity UI repositories.
- **Building baseline, waiver governance, MCP proxy, and Tailwind bridge upfront for a greenfield non-Tailwind consumer:** Rejected as premature complexity with zero immediate consumer and high maintenance cost; every deferred requirement is preserved in `openspec/backlog.md` with an explicit revival trigger.

## Downstream Contracts

- **Phase 1 (`phase-1-mvp-compliance-gate` — "Policy-driven gate core"):** Introduces `policy-file`, updates `gate-lint-rules`, narrows `package-registry` and `cli-and-distribution`, and moves `baseline-ceiling` and waiver governance (minus raw-disable bans) to `openspec/backlog.md`.
- **Phase 1b (`phase-1b-truecanvas-prototyping` — slim):** Keeps pinned `truecanvas@0.7.2` peer, `libraries` targeting the design-system package, `truecanvas-live-watch`, provider wrapper, starter canvas, prototyping docs, production-build isolation, and the single `uikit 7.51.0` + `React 19.3` rendering verification task; moves `truecanvas-mcp-proxy` and the Tailwind bridge to `openspec/backlog.md`.
- **Phase 2 (`phase-2-token-depth-and-rollout` — "Pilot feedback"):** Adds policy-driven rules only for violations observed escaping during the first consumer's pilot.
- **Phase 3 (`phase-3-advisory-tier`):** Parked; all advisory heuristic requirements moved to `openspec/backlog.md`.
