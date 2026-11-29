# Spec Delta

## Purpose

Defines policy-driven gate-tier ESLint, Stylelint, TypeScript, and dependency rules enforcing wrapper-mode Gravity UI compliance across application code and Truecanvas canvas files without consumer-specific hardcoding.

## ADDED Requirements

### Requirement: Wrapper-mode import boundary enforcement
The engine SHALL fail at gate tier whenever any file outside the policy's configured design-system package imports from `@gravity-ui/*`, and violation messages across all rules SHALL name matching exports discovered from the design-system package rather than direct `@gravity-ui/*` imports.

#### Scenario: Application imports directly from Gravity UI
- **WHEN** an application file outside the configured design-system package imports `Button` from `@gravity-ui/uikit`
- **THEN** the gate reports an error directing the author to import from the configured design-system package and never recommends a direct `@gravity-ui/*` import

### Requirement: Policy-driven forbidden intrinsic elements with attribute conditions
The intrinsic-element ESLint rule SHALL enforce only the forbidden intrinsic elements and attribute conditions declared in the policy (such as `button`, `input:not([type=hidden])`, `a[href]`) across JSX and `React.createElement`, suggesting matching design-system exports without auto-fixing.

#### Scenario: Flagging policy-forbidden intrinsic elements while allowing non-matching attributes
- **WHEN** a policy forbids `button`, `input:not([type=hidden])`, and `a[href]`, and an app renders `<button>`, `<input type="text" />`, `<input type="hidden" />`, and `<a href="/x">`
- **THEN** `<button>`, `<input type="text" />`, and `<a href="/x">` fail with design-system export suggestions while `<input type="hidden" />` passes

### Requirement: Policy-driven source scopes and single accessibility-exception path
Gate rules SHALL run strictly on the policy's checked source globs, skip excluded globs, and honor the policy's single configured accessibility-exception path while rejecting that exception pattern when moved into any other path.

#### Scenario: Accessibility exception moved into an application file
- **WHEN** an application file outside the policy's single configured accessibility-exception path uses the exempted pattern
- **THEN** the gate fails because the exception applies exclusively to the configured path

### Requirement: Design-system component restyle prohibition (no-restyle)
The `no-restyle` ESLint rule SHALL forbid passing `className` or `style` props to components imported from the policy's design-system package so application code cannot restyle primitives.

#### Scenario: Passing className or style to a design-system component
- **WHEN** an application renders `<Button className="custom">` or `<Card style={{ padding: 8 }}>` imported from the design-system package
- **THEN** `no-restyle` reports a gate-tier error without auto-fixing

### Requirement: Forbidden intrinsic interactive props enforcement
The forbidden-intrinsic-props ESLint rule SHALL forbid the intrinsic HTML attributes declared in the policy (such as `role`, `tabIndex`, `contentEditable`, and `on*` event handlers) on raw intrinsic elements outside the configured accessibility-exception path.

#### Scenario: Attaching interactive props to a raw div
- **WHEN** an application renders `<div role="button" tabIndex={0} onClick={handler}>`
- **THEN** the rule reports a gate-tier error for each policy-forbidden intrinsic prop

### Requirement: Per-app restricted entry points enforcement
The restricted-entry-points ESLint rule SHALL enforce per-app import restrictions declared in the policy so denied applications cannot import protected design-system or package entry points.

#### Scenario: Denied app imports a restricted entry point
- **WHEN** an app listed as denied for a restricted entry point imports from that entry point while an allowed app imports the same entry point
- **THEN** the gate fails on the denied app and passes on the allowed app

### Requirement: Exact Gravity package allowlist with version pins and optional denylist
The dependency and import gate SHALL fail whenever any installed or imported `@gravity-ui/*` package is absent from the policy's exact allowlist or mismatches its pinned version, and SHALL additionally block any packages listed in the policy's optional competing-library denylist.

#### Scenario: Adding an unapproved Gravity package or wrong version pin
- **WHEN** a package manifest or source file adds an unlisted `@gravity-ui/*` package or changes a pinned Gravity version without updating the policy
- **THEN** the gate fails with an allowlist or version-pin mismatch error

#### Scenario: Enabling the optional competing-library denylist
- **WHEN** a policy specifies optional denied libraries and an app imports one of them
- **THEN** the gate fails and directs the author to the configured design-system package

### Requirement: Type-safe component prop enforcement including polymorphic Button excess-prop check
The compliance gate SHALL pair `tsc --noEmit`, `@typescript-eslint/ban-ts-comment`, and scoped `no-explicit-any` / `no-unsafe-*` with a Phase 1 pure-AST ESLint rule checking `<Button>` JSX attributes against its registry-declared prop set (ADR `0007`) in both v7 and v8.

#### Scenario: Passing an undeclared prop to polymorphic Button or casting with any
- **WHEN** code passes `<Button nonExistentProp="bad">` (directly from `@gravity-ui/uikit` or via the design-system wrapper) or casts component props via `as any`
- **THEN** the gate fails in the `<Button>` declared-prop ESLint rule or scoped unsafe-prop checks

### Requirement: Policy-driven forbidden color literal gating
The `no-hardcoded-colors` ESLint and Stylelint rule SHALL flag only the color literal kinds configured in the policy (such as hex, `rgb`/`rgba`, `hsl`/`hsla`, named colors) in stylesheets and inline styles, suggesting semantic tokens without auto-fixing.

#### Scenario: Flagging policy-forbidden color literals in CSS and inline styles
- **WHEN** a checked stylesheet or inline style contains `#ffffff` or `rgb(0, 0, 0)` while those literal kinds are forbidden by the policy
- **THEN** `no-hardcoded-colors` reports a gate-tier error suggesting semantic tokens and performs no auto-fix

### Requirement: Unknown Gravity token gating scoped to policy packages
The `no-unknown-tokens` rule SHALL flag any `var(...)` referencing a CSS custom property prefix owned by a policy-listed Gravity package when that variable is absent from the extracted registry.

#### Scenario: Referencing a nonexistent Gravity CSS variable
- **WHEN** a stylesheet references `var(--g-color-base-nonexistent)`
- **THEN** `no-unknown-tokens` reports a gate-tier error indicating the token does not exist in the policy-scoped registry

### Requirement: Policy-driven forbidden class prefix gating
The `no-unsafe-overrides` rule SHALL ban CSS selectors and `[class*="..."]` attribute selectors targeting any class prefix declared forbidden in the policy or extracted as internal from policy-listed Gravity packages, while allowlisting policy-configured theme roots.

#### Scenario: Targeting Gravity internal class names in app styles
- **WHEN** an application stylesheet targets `.g-button` or `[class*="g-"]`
- **THEN** `no-unsafe-overrides` reports a gate-tier error while allowing configured theme roots such as `.g-root_theme_dark`

### Requirement: Ban on raw linter disable directives and TypeScript suppression comments
The compliance gate SHALL unconditionally fail on any raw `eslint-disable*` or `stylelint-disable*` directive targeting compliance rules and on any `@ts-ignore`, `@ts-expect-error`, or `@ts-nocheck` comment.

#### Scenario: Adding a raw disable or TypeScript suppression comment
- **WHEN** a checked file contains `// eslint-disable-next-line`, `/* stylelint-disable */`, or `// @ts-expect-error`
- **THEN** the gate fails with an unauthorized-suppression error

### Requirement: Policy-configured ESLint a11y and Stylelint base presets
The `@pixelinfinito/gravity-ui-compliance/eslint` and `/stylelint` presets SHALL extend `@gravity-ui/eslint-config` (including `/a11y` and automatic JSX runtime support) and `@gravity-ui/stylelint-config`, configuring every compliance rule strictly from the consumer policy file.

#### Scenario: Applying presets with a consumer policy file
- **WHEN** a repository loads the `/eslint` and `/stylelint` presets with its policy path and introduces a static JSX accessibility error
- **THEN** the lint run enforces all policy-driven compliance rules alongside `@gravity-ui/eslint-config/a11y`

### Requirement: Gate-tier linting of Truecanvas canvas files and untracked routeDir enforcement
The compliance gate SHALL lint `canvas/**/*.canvas.tsx` with the same policy-driven gate rules as application code, permit `<Canvas>` and `<Frame>` from `"truecanvas"`, exclude only generated `routeDir` from linting, and fail if any `routeDir` file is tracked in git.

#### Scenario: Non-compliant canvas edit or tracked generated routeDir file
- **WHEN** a `.canvas.tsx` file renders a policy-forbidden `<button>` or a generated `routeDir` file is staged in git
- **THEN** pre-commit and CI fail at gate tier
