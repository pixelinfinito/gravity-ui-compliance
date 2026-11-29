# Design: Policy-Driven Gate Core

## Context

See `proposal.md` and [ADR 0008](../../../docs/adr/0008-policy-driven-engine.md). Phase 1 builds `@pixelinfinito/gravity-ui-compliance` as a generic, consumer-agnostic development tool driven by a versioned JSON policy file. The engine contains no consumer-specific names, package identifiers, or file paths; all tests use neutral fixtures (e.g., `@example/ui`, `packages/ui`, `apps/web`, `apps/admin`).

## Goals / Non-Goals

**Goals:**
- Validate a versioned consumer policy fail-closed on load (rejecting unknown fields, unsupported selectors, and unanalysable inputs).
- Enforce wrapper-mode Gravity UI compliance deterministically across application code and `canvas/**/*.canvas.tsx` using only rules and symbols derived from the policy and local registry.
- Close the Phase 0 polymorphic `<Button>` TypeScript excess-property hole in MVP via a pure-AST ESLint check against registry-declared props ([ADR 0007](../../../docs/adr/0007-multi-kit-ecosystem-and-compat.md)).
- Keep pre-commit fast (`< 10 s` on changed files) with a pure-AST fast path while running type-checked verification (`tsc --noEmit`, scoped `no-unsafe-*`) in full checks and CI.

**Non-Goals:**
- Legacy baselines (`baseline-ceiling`), time-limited waivers (`exception-governance` beyond raw-disable bans), multi-repo CI distribution, SemVer rollout guarantees, self-serve doc sets, Tailwind color rules, or multi-kit auto-classification (all tracked in [`openspec/backlog.md`](../../backlog.md)).
- Truecanvas setup/watch integration (isolated in `phase-1b-truecanvas-prototyping`).
- Speculative token-depth or advisory rules (deferred to `phase-2-token-depth-and-rollout` pilot feedback and `openspec/backlog.md`).

## Decisions

### 1. Versioned, Fail-Closed Policy Schema (`policy-file`)
Define a strict JSON schema (`schemaVersion: 1`) loaded via `--policy <path>` (or default policy filename) and validated before any rule executes. Every policy section—design-system package, pinned Gravity package allowlist, checked/excluded source globs, forbidden intrinsic elements with attribute selectors (e.g., `input:not([type=hidden])`, `a[href]`) and optional export mappings, forbidden intrinsic props (`role`, `tabIndex`, `contentEditable`, `on*`), forbidden class prefixes, allowed theme-root selectors (e.g., `.g-root_theme_dark`), forbidden color literal kinds, per-app restricted entry points, optional competing-library denylist, Truecanvas config (`routeDir` / canvas globs), and one accessibility-exception path—uses `additionalProperties: false`. Any unknown field, unsupported CSS/attribute selector syntax, Truecanvas policy omitting or excluding required canvas files, or unanalysable JSX/CSS construct fails closed with an explicit error.

### 2. Policy-Scoped Lazy Registry (`package-registry`)
Read only the Gravity packages listed in `policy.gravityAllowlist` plus `policy.designSystem.package` from local `node_modules` and workspace exports, cached under `node_modules/.cache/gravity-ui-compliance/` with zero `postinstall` hooks. Invalidate the cache on lockfile, policy, or design-system public-export input changes (or refresh workspace design-system exports independently of lockfile-cached Gravity metadata). Extract:
- Design-system package exported component names and public prop contracts (distinguishing transparent Gravity re-exports from custom wrappers) for rule suggestions and prop validation.
- CSS custom properties and internal class prefixes declared by policy-listed Gravity packages.
- Declared prop name sets for polymorphic-generic Gravity components (`Button` in `uikit` v7 and v8).

### 3. Wrapper-Mode Primary Rule Engine (`gate-lint-rules`)
All ESLint, Stylelint, and dependency rules consume the validated policy and registry:
- **Wrapper import boundary:** `@gravity-ui/*` imports outside `policy.designSystem.path` fail at gate tier; component/import replacement messages name matching exports from `policy.designSystem.package` when available (or direct authors to expose the primitive in the design-system package when missing) and never suggest direct `@gravity-ui/*` imports.
- **Allowlist & pins:** Direct dependencies and imports of `@gravity-ui/*` packages must match `policy.gravityAllowlist` (name and exact pin); optional `policy.deniedLibraries` adds competing-library blocks when configured.
- **Forbidden intrinsics, props, and restyle:** Pure-AST ESLint checks enforce policy intrinsic selectors, forbidden intrinsic props (`role`, `tabIndex`, `contentEditable`, `on*`), `no-restyle` (banning `className` and `style` on design-system components), per-app restricted entry points, and the single configured accessibility-exception path.
- **Type-safe props + `<Button>` excess-prop check:** Pairs `tsc --noEmit`, `@typescript-eslint/ban-ts-comment`, and scoped `no-explicit-any`/`no-unsafe-*` with a pure-AST ESLint rule validating direct or transparently re-exported Gravity `<Button>` attributes against Gravity's registry-declared prop set and validating any distinct wrapper `<Button>` against its own extracted public prop contract.
- **Style & token rules:** Stylelint and ESLint check policy-configured forbidden color literal kinds (suggest-only, never auto-fixed), policy + registry forbidden class prefixes (allowing configured theme roots), and unknown tokens against policy-scoped Gravity variables.
- **Raw suppression ban & canvas hygiene:** Unconditionally bans any raw `eslint-disable*` or `stylelint-disable*` directive (blanket or rule-named, including preset rules) and any `@ts-ignore`, `@ts-expect-error`, or `@ts-nocheck` comment; validates Truecanvas canvas glob coverage fail-closed, lints `canvas/**/*.canvas.tsx` at gate tier, and fails when generated `routeDir` files are tracked in git.

### 4. Minimal Workspace & CLI Surface (`cli-and-distribution`)
Ship `packages/core` (`@pixelinfinito/gravity-ui-compliance`) exporting `/eslint`, `/stylelint`, `/registry`, and `gravity-ui-lint` (`check`, `sync-registry`, plus a companion-command registration hook for optional peer packages such as `watch`), supporting `--staged` (Git index snapshot for pre-commit) and `--changed` (working-tree modified and untracked files for agent stop hooks), deterministic JSON output, a compact three-line stderr summary footer, and one agent stop-hook template plus one pre-commit template.

## Risks / Trade-offs

- [Supported selector grammar for forbidden intrinsic elements could drift if left informal] -> Specify an explicit, minimal AST-evaluated selector subset (`tag`, `tag[attr]`, `tag[attr=val]`, `tag:not([attr=val])`) and fail closed on any selector outside that grammar.
- [Dynamic expressions on JSX props or class names can hide violations] -> Fail closed on unanalysable spreads or dynamic tags targeting forbidden intrinsics/props rather than silently passing.
- [Deferring baselines and waivers means legacy consumers cannot onboard without reviving backlog items] -> Intentional per ADR `0008`; revival triggers are recorded in `openspec/backlog.md`.

## Exit Verification

Under one fixed neutral policy, one valid fixture passes and six invalid source fixtures fail:
1. Raw `<button>` rendered in an application file.
2. An application file importing directly from `@gravity-ui/*`.
3. The configured accessibility-exception pattern used inside an application file outside the allowed exception path.
4. A forbidden intrinsic prop (`role`, `tabIndex`, `contentEditable`, `on*`) passed on an intrinsic element.
5. Gravity internal class names (e.g., `.g-button`) targeted in application styles.
6. A restricted entry point imported by a denied application.
