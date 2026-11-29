# ADR 0007: Multi-Kit Ecosystem Compatibility, Deprecation Boundaries, and Tooling Interop

- **Status:** Proposed (Phase 0 verified against all 23 `@gravity-ui/*` UI kits; awaiting stakeholder sign-off). Superseded in part by [ADR 0008](0008-policy-driven-engine.md).
- **Date:** 2026-11-28
- **Evidence:** [`spikes/phase-0/outputs/peer-compatibility-23-kits.json`](../../spikes/phase-0/outputs/peer-compatibility-23-kits.json), [`spikes/phase-0/outputs/base-tools-verification.json`](../../spikes/phase-0/outputs/base-tools-verification.json), [`spikes/phase-0/outputs/registry-gravity-v7.json`](../../spikes/phase-0/outputs/registry-gravity-v7.json), [`spikes/phase-0/outputs/registry-gravity-v8.json`](../../spikes/phase-0/outputs/registry-gravity-v8.json)

## Context

Live audit of all 23 published `@gravity-ui/*` visual/UI kits against `@gravity-ui/uikit@8.3.0` and `react@19.1.0`, combined with real-package compilation/linting in v7 and v8 sandboxes, revealed concrete compatibility boundaries and base-tool gaps that Phases 1–3 must handle explicitly:

1. **23-Kit Compatibility Split (17 ready vs. 6 blocked for v8 + React 19 / Truecanvas):**
   - **17 kits compatible with `uikit@8.3.0` + `react@19`:** `uikit@8.3.0`, `components@5.1.0`, `navigation@8.0.4`, `table@2.0.0`, `date-components@5.0.0`, `icons@2.24.0`, `illustrations@3.0.0`, `charts@2.1.0`, `yagr@5.3.1`, `dashkit@11.0.0`, `aikit@3.11.1`, `page-constructor@9.0.0`, `dynamic-forms@6.1.0`, `dialog-fields@7.0.2`, `normalized-list@1.0.0`, `querieskit@4.7.0`, `react-data-table@3.0.0`.
   - **4 kits pinned to `uikit ^7` (v7-only):** `chartkit@8.14.1` (`^7.0.0`), `markdown-editor@15.50.0` (`^7.1.0`), `blog-constructor@11.3.0` (`^7.1.1`), `timeline@1.32.2` (`^7.18.0`).
   - **2 kits capped at React `<=18`:** `graph@1.13.1` (`^17.0.0 || ^18.0.0`) and `onboarding@1.12.4` (`^18.0.0`) — note `onboarding` was additionally uncovered by the live probe beyond the initial 5 expected blockers!
2. **Transitive Peer Conflicts Even Among v8-Ready Kits:**
   - `@gravity-ui/dynamic-forms@6.1.0` declares `react@^18 || ^19`, but requires `react-final-form@^6.5.3`, whose latest release (`6.5.9`) caps `react` at `^16.8 || ^17 || ^18` (requires npm `overrides` under React 19).
   - `@gravity-ui/aikit@3.11.1` requires `@diplodoc/transform@^4.63.3`, whereas `@gravity-ui/page-constructor@9.0.0` requires `@diplodoc/transform@^5.0.0` (conflicting non-optional peer ranges when installed in the same package).
3. **Deprecated & Internal Subpath Behavior (`@typescript-eslint/no-deprecated` Gaps):**
   - `@typescript-eslint/no-deprecated` catches `@deprecated` JSDoc symbols (`uikit@7/legacy` `Popover`, `uikit@8/legacy` `Table` and `DropdownMenu`, `uikit@8` `sp`, `markdown-editor` `globalLogger`).
   - **HOWEVER**, it **misses** `@gravity-ui/dynamic-forms/deprecated` (24 components, zero `@deprecated` JSDoc tags), `@gravity-ui/charts/migration/v1` (`inspectChartDataV1` / `migrateChartDataV1`, zero `@deprecated` JSDoc tags), and `@gravity-ui/markdown-editor/_/*` (internal `build/esm/*` bypasses, also missing `.d.ts` `types` export condition).
4. **Polymorphic `<Button>` TypeScript Excess-Property Gap:**
   - Because `@gravity-ui/uikit` types `Button` as `<T extends ButtonCustomElementType, P extends ButtonProps<T>>(props: PolymorphicOverloadProps<T, P, ...>)`, TypeScript catches invalid enum values (`view="invalid-view"`) and catches undeclared props on non-generic components (`<Card nonExistentCardProp="bad">`), **but silently allows undeclared excess props on `<Button nonExistentProp="bad">`** in both v7 and v8!
5. **Base-Tool Interop (`@gravity-ui/eslint-config@4.3.2` + TypeScript `6.0.x`):**
   - `@gravity-ui/eslint-config@4.3.2` ships ESLint 9 flat config (`export default mainConfig`) with `/react` and `/a11y`, but `/react` enables `react/react-in-jsx-scope: error` by default (must be turned off for React 17+/19 `react-jsx` automatic runtime).
   - `truecanvas@0.7.2` depends on `typescript ^6.0.3` (resolved to `6.0.3`). Both `@gravity-ui/eslint-config@4.3.2` and `@typescript-eslint/typescript-estree@8.74.0` declare `typescript >=4.8.4 <6.1.0`, so **TypeScript `6.0.3` is compatible** and passed `tsc --noEmit` on our v8 fixture; **TypeScript `6.1+` would break peer bounds** and must be guarded.

## Decision

1. **Dual-Track Ecosystem Support (`uikit` v7 and v8):**
   - Core `@pixelinfinito/gravity-ui-compliance` supports **both** `uikit` v7 (`7.x`) and v8 (`8.x`) plus all 23 visual/UI kits without requiring React 19 or Node 22.
   - Truecanvas prototyping (`@pixelinfinito/gravity-ui-compliance-truecanvas`) requires React 19 and Node 22+ (`uikit@8.3.0` on React `19.1.0` is verified; `uikit@7.51.x` on React 19 is peer-compatible per npm metadata and pending Phase 1b verification per ADR `0008`); the two React 18-capped kits (`graph`, `onboarding`) conflict with React 19 regardless of `uikit` major, while the four `uikit ^7`-only kits (`chartkit`, `markdown-editor`, `blog-constructor`, `timeline`) conflict specifically with `uikit` v8 (automated `sync-registry --truecanvas` compatibility warnings for these kits and conflicting peer pairs are deferred to `openspec/backlog.md` per ADR `0008`).
2. **Explicit Subpath Bans Paired with `@typescript-eslint/no-deprecated`:**
   - Do NOT rely on `@typescript-eslint/no-deprecated` alone.
   - Block internal subpaths (`@gravity-ui/markdown-editor/_/*` and any registry-discovered `./_/*`) as **errors**.
   - Restrict deprecated/legacy/migration subpaths (`@gravity-ui/uikit/legacy`, `@gravity-ui/dynamic-forms/deprecated`, `@gravity-ui/charts/migration/v1`, plus advisory notice for `@gravity-ui/chartkit` -> `@gravity-ui/charts`) via `no-restricted-imports` / `no-deprecated-api` in Phase 2 (and immediately document in Phase 1 onboarding).
3. **Close the Polymorphic `<Button>` Excess-Prop Hole in Phase 1 (Blocking Rule):**
   - `Button` is the most widely used Gravity UI primitive, and relying on `tsc --noEmit` alone leaves a verified blocking-rule hole in both v7 and v8 (`<Button nonExistentProp="bad">` compiles with zero TypeScript errors).
   - Phase 1 `valid-component-props` SHALL therefore ship a targeted pure-AST ESLint rule alongside `tsc --noEmit`, `ban-ts-comment`, and scoped `no-explicit-any`/`no-unsafe-*`: it checks JSX attributes on `<Button>` (and any other polymorphic-generic Gravity component flagged by the registry) against the component's registry-declared prop set (plus standard HTML/ARIA/`data-*`/`ref`/`key` attributes when not passing a custom `component` prop), reporting a gate-tier error on undeclared props in both v7 and v8.
   - An upstream `@gravity-ui/uikit` type improvement remains welcome, but MVP enforcement MUST NOT depend on it.
4. **Standardize ESLint Preset Overlays & TypeScript `<6.1.0` Guard:**
   - `@pixelinfinito/gravity-ui-compliance/eslint` composes `@gravity-ui/eslint-config`, `/react`, and `/a11y`, explicitly setting `'react/react-in-jsx-scope': 'off'` when automatic JSX runtime (`react-jsx`) is detected, and documenting `typescript <6.1.0` compatibility when paired with `truecanvas@0.7.2`.

## Rejected Alternatives

- **Requiring all repos to upgrade to `uikit` v8 + React 19 before adopting compliance:** Rejected because 6 official Gravity UI kits (including heavily used `markdown-editor`, `chartkit`, and `graph`) are not yet v8/React 19 compatible.
- **Relying exclusively on `@typescript-eslint/no-deprecated` for deprecated subpaths:** Rejected after empirical proof that `dynamic-forms/deprecated`, `charts/migration/v1`, and `markdown-editor/_/*` produce zero `@typescript-eslint/no-deprecated` diagnostics.

## Downstream Phase 1–3 Contracts

- **Phase 1 (`package-registry`, `gate-lint-rules`):** Registry extracts declared prop sets for polymorphic-generic components (`Button`); `valid-component-props` ships the Phase 1 ESLint rule rejecting undeclared `<Button>` attributes in v7 and v8; preset disables `react/react-in-jsx-scope` for `react-jsx` apps; tests cover both v7 and v8 multi-kit sandboxes; docs record TS `6.0.x` (<`6.1.0`) compatibility.
- **Phase 1b (`truecanvas-token-bridge`):** `sync-registry --truecanvas` embeds the 6-kit incompatibility check (`chartkit`, `markdown-editor`, `blog-constructor`, `timeline`, `graph`, `onboarding`) and emits actionable warnings for transitive peer overrides (`dynamic-forms`, `aikit`+`page-constructor`).
- **Phase 2 (`no-deprecated-api`):** Combines `@typescript-eslint/no-deprecated` with explicit subpath bans for `./_/*`, `@gravity-ui/uikit/legacy`, `@gravity-ui/dynamic-forms/deprecated`, and `@gravity-ui/charts/migration/v1`.
