# Proposal: Policy-Driven Gate Core

## Why

Design-system drift occurs when developers or coding agents bypass a project's design-system package, import `@gravity-ui/*` directly in application code, restyle primitives, attach interactive handlers to raw HTML elements, hardcode colors, invent CSS tokens, override internal package classes, or silence linters with raw disable directives. Decoupling the compliance engine into a generic, policy-driven dev tool—where the consumer supplies a versioned policy file and the engine hardcodes no product names, paths, or element tables—enforces wrapper-mode Gravity UI discipline deterministically without carrying legacy baseline, waiver, or multi-repo overhead upfront.

## What Changes

- Introduce `@pixelinfinito/gravity-ui-compliance` with modular entry points (`/eslint`, `/stylelint`, `/registry`) and the `gravity-ui-lint` CLI binary, driven entirely by a consumer-supplied, schema-validated JSON policy file ([ADR 0008](../../../docs/adr/0008-policy-driven-engine.md)).
- Add the `policy-file` capability: versioned JSON schema validated on load, failing closed on unknown fields, unsupported selectors, and unanalysable input.
- Re-scope `gate-lint-rules` to read every check from the policy with wrapper mode as primary: `@gravity-ui/*` import boundary outside the design-system package, forbidden intrinsic elements with attribute conditions naming design-system exports, `no-restyle` (no `className`/`style` on design-system components), forbidden intrinsic props (`role`, `tabIndex`, `contentEditable`, `on*`), per-app restricted entry points, exact pinned Gravity package allowlist (optional denylist), polymorphic `<Button>` excess-prop check ([ADR 0007](../../../docs/adr/0007-multi-kit-ecosystem-and-compat.md)), color literals, internal class prefixes, unknown tokens, type-safe props without escape casts, raw disable/TS-suppression ban (moved from `exception-governance`), gate-tier canvas linting, and untracked `routeDir` check. Remove Tailwind-specific scenarios.
- Narrow `package-registry` to lazy lockfile-hashed extraction of tokens, class prefixes, exports, and polymorphic `<Button>` declared prop sets for the Gravity packages named in the policy plus the design-system package's exports.
- Narrow `cli-and-distribution` to `gravity-ui-lint` (`check`, `sync-registry`), structured JSON report, compact three-line summary footer, and one agent stop-hook plus pre-commit template.
- Defer `baseline-ceiling`, waiver governance (except raw-disable bans), multi-kit classification, built-in native-element mappings, Tailwind color scenarios, multi-repo workflows, SemVer rollout guarantees, and the self-serve doc set to [`openspec/backlog.md`](../../backlog.md) with explicit revival triggers.

## Capabilities

### New Capabilities
- `policy-file`: Versioned JSON policy schema validated fail-closed on load, declaring the consumer's design-system package, pinned Gravity allowlist, source globs, forbidden intrinsic elements and props, forbidden class prefixes and allowed theme roots, forbidden color literal kinds, per-app restricted entry points, and single accessibility-exception path.
- `package-registry`: Lazy, lockfile-, policy-, and design-system-export-hashed extraction of CSS tokens, class prefixes, component exports, wrapper prop contracts, and polymorphic `<Button>` declared prop sets for the packages named in the policy plus the design-system package.
- `gate-lint-rules`: Policy-driven deterministic ESLint, Stylelint, TypeScript, and dependency checks enforcing wrapper-mode Gravity UI compliance across application source and `.canvas.tsx` files.
- `cli-and-distribution`: The `gravity-ui-lint` CLI with structured JSON output, three-line stderr summary footer, `@pixelinfinito/gravity-ui-compliance` entry points, and one agent stop-hook plus pre-commit template.

### Modified Capabilities

## Impact

- Establishes `packages/core` (`@pixelinfinito/gravity-ui-compliance`) with zero consumer-specific names or paths; test fixtures use a neutral policy matching the schema.
- Exit condition: under one fixed neutral policy, one valid fixture passes and six invalid source fixtures fail (raw `<button>` in an app, app importing `@gravity-ui/*` directly, accessibility exception moved into an app, forbidden intrinsic prop on a raw element, Gravity internal class name in app styles, and a denied app importing a restricted entry point).
- Serves as the foundation for `phase-1b-truecanvas-prototyping` and `phase-2-token-depth-and-rollout` (pilot feedback).
