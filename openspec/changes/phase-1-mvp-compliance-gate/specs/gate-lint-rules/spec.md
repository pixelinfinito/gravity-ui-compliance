# Spec Delta

## Purpose

Defines the deterministic Phase 1 gate-tier ESLint, Stylelint, TypeScript, and dependency checks that block non-compliant UI components, competing libraries, tokens, overrides, and canvas files across production code and prototypes.

## ADDED Requirements

### Requirement: Native HTML element replacement gating
The `no-native-component` pure-AST ESLint rule SHALL flag JSX intrinsic elements, `React.createElement` calls, and static string tags matching the six mapped native elements (`button`, polymorphic `input`, `textarea`, `select`, `a`, `table`) with their Gravity UI replacement and package name, without auto-fixing.

#### Scenario: Flagging native interactive elements including date inputs and createElement bypasses
- **WHEN** source code renders `<button>`, `<input type="checkbox">`, `<input type="date">`, or `React.createElement('button')`
- **THEN** `no-native-component` reports a gate-tier error naming the target Gravity UI component (`Button`, `Checkbox`, `DatePicker`/`DateField`) and package (`@gravity-ui/uikit`, `@gravity-ui/date-components`) without auto-fixing

#### Scenario: Flagging local wrapper definitions
- **WHEN** a repository defines a local wrapper component that renders a raw `<button>` internally
- **THEN** `no-native-component` flags the violation at the wrapper's definition site

### Requirement: Native HTML element semantic and configured exemptions
`no-native-component` SHALL exempt structural and semantic elements (`div`, `span`, `form`, `label`, `nav`, `section`), `input[type="hidden"]`, visually hidden `input[type="file"]` triggers, configured router/download/card anchors, and custom business components composed of approved Gravity UI components.

#### Scenario: Allowing exempt semantic, hidden, and router patterns
- **WHEN** source code renders `<form>`, `<label>`, `<nav>`, `<input type="hidden">`, a visually hidden `<input type="file">`, a configured router/download/card anchor, or a custom business component composed solely of Gravity UI components
- **THEN** `no-native-component` reports zero errors

### Requirement: Competing UI library and shadcn denylist gating
The compliance gate SHALL block direct imports of competing UI, icon, date-picker, charting, and dashboard-grid libraries via configurable `no-restricted-imports`, reject shadcn/ui `components.json`, and fail CI when any denylisted package is added to `package.json`, while permitting transitive dependencies used internally by installed `@gravity-ui/*` kits.

#### Scenario: Adding a competing UI, icon, date, charting, or grid library
- **WHEN** a pull request imports from `lucide-react`, `@radix-ui/*`, `class-variance-authority`, `@mui/*`, `antd`, `@chakra-ui/*`, `@mantine/*`, `@tabler/icons-react`, `@heroicons/react`, `phosphor-react`, `react-datepicker`, `recharts`, `chart.js`, or directly from `react-grid-layout`, adds a denylisted dependency to `package.json`, or commits `components.json`
- **THEN** the gate fails with a deterministic error recommending the corresponding Gravity UI kit (`@gravity-ui/icons`, `@gravity-ui/date-components`, `@gravity-ui/charts`, `@gravity-ui/dashkit`, or `@gravity-ui/uikit`)

#### Scenario: Allowing transitive internal dependencies of installed Gravity UI kits
- **WHEN** a repository installs `@gravity-ui/dashkit` (which uses `react-grid-layout` internally) without importing `react-grid-layout` directly in application code or listing it as a direct dependency
- **THEN** the compliance gate reports zero violations

### Requirement: Type-safe component prop enforcement without escape casts
The compliance gate SHALL pair `tsc --noEmit` with `@typescript-eslint/ban-ts-comment`, `@typescript-eslint/no-explicit-any` plus `@typescript-eslint/no-unsafe-*` scoped to props passed to `@gravity-ui/*` components, and a targeted pure-AST ESLint rule checking JSX attributes on polymorphic-generic Gravity components (specifically `<Button>`, whose `<T, P extends ButtonProps<T>>` signature suppresses TypeScript excess-property checking in both v7 and v8) against their registry-declared prop sets.

#### Scenario: Attempting to pass undeclared props via any cast, spread, or polymorphic Button
- **WHEN** source code passes an undeclared prop to any `@gravity-ui/*` UI component directly, via `as any`, via an unsafe object spread, or directly on `<Button nonExistentProp="bad">` in v7 or v8
- **THEN** the gate fails in `tsc --noEmit`, the scoped ESLint unsafe-prop checks, or the Phase 1 polymorphic-component declared-prop ESLint rule

### Requirement: Hardcoded color gating across styling stacks
The `no-hardcoded-colors` rule SHALL flag hardcoded hex/rgb color literals in stylesheets, inline `style={{}}` props, opt-in CSS-in-JS ASTs, and Tailwind default palette or arbitrary color utilities (`bg-white`, `text-neutral-700`, `bg-[#...]`), suggesting property-appropriate semantic Gravity tokens (`--g-color-text-*`, `--g-color-base-*`, `--g-color-line-*`) and NEVER auto-fixing color literals.

#### Scenario: Flagging hardcoded colors with property-aware suggestions
- **WHEN** a stylesheet, inline style, or Tailwind class contains `#ffffff`, `bg-neutral-900`, or `bg-[#123456]`
- **THEN** `no-hardcoded-colors` reports a gate-tier error suggesting semantic tokens matching the CSS property and applies no automatic fix

#### Scenario: Allowing mapped tokens, keywords, inline SVGs, and chart palettes
- **WHEN** code uses mapped Gravity token classes, CSS keywords (`transparent`, `currentColor`, `inherit`), inline `<svg>` illustrations, or configured chart palettes
- **THEN** `no-hardcoded-colors` reports zero errors

### Requirement: Unknown Gravity token gating across installed kits
The `no-unknown-tokens` rule SHALL flag any `var(...)` referencing `--g-*` or any other CSS custom property prefix extracted from installed UI `@gravity-ui/*` kits (such as `--pc-*`, `--bc-*`, `--dk-*`, `--g-aikit-*`) that does not exist in the generated package registry.

#### Scenario: Catching hallucinated or mistyped token names across kits
- **WHEN** a stylesheet or inline style references `var(--g-color-base-nonexistent)` or a mistyped installed-kit variable such as `var(--g-aikit-bogus)`
- **THEN** `no-unknown-tokens` reports a gate-tier error indicating the token is absent from the installed package registry

### Requirement: Internal package class override gating across installed kits
The `no-unsafe-overrides` rule SHALL ban CSS selectors targeting internal class prefixes extracted from all installed UI `@gravity-ui/*` kits (`.g-*`, `.gn-*`, `.pc-*`, `.dk-*`, `.g-aikit-*`, `.g-md-*`, etc.) and attribute-selector workarounds matching those prefixes (such as `[class*="g-"]`), while allowlisting official theming roots (`.g-root`, `.g-root_theme_*`, and kit-documented theme roots).

#### Scenario: Blocking internal selectors across kits while allowing theme roots
- **WHEN** a stylesheet targets `.g-button`, `.gn-aside-header`, `.pc-block`, or `[class*="g-"]` alongside a legitimate `.g-root_theme_dark` block
- **THEN** `no-unsafe-overrides` flags the internal and attribute selectors and allows `.g-root_theme_dark`

### Requirement: Official Gravity ESLint a11y and Stylelint base presets
The `@pixelinfinito/gravity-ui-compliance/eslint` and `/stylelint` presets SHALL extend `@gravity-ui/eslint-config` (with `/a11y` enabled in MVP) and `@gravity-ui/stylelint-config`, exposing per-repo options for styling parsers, Tailwind/Truecanvas mode, router links, local wrappers, theme roots, UI-kit registry overrides, and extra denylist entries.

#### Scenario: Enabling static JSX accessibility checks in MVP
- **WHEN** a repository configures the ESLint preset and introduces a JSX accessibility error covered by `@gravity-ui/eslint-config/a11y`
- **THEN** the lint run flags the accessibility violation alongside compliance rules

### Requirement: Gate-tier linting of Truecanvas canvas files and untracked routeDir enforcement
The compliance gate SHALL lint `canvas/**/*.canvas.tsx` with the same gate-tier rules as `src/`, allow `<Canvas>` and `<Frame>` imports from `"truecanvas"`, exclude only the generated Truecanvas `routeDir` from linting, and fail CI if any file under `routeDir` is tracked in git.

#### Scenario: Blocking non-compliant canvas edits and tracked routeDir files
- **WHEN** a non-compliant `.canvas.tsx` file (written directly or via unproxied Truecanvas) contains raw `<button>` or `bg-neutral-900`, or when a file inside generated `routeDir` is tracked in git
- **THEN** pre-commit and CI fail at gate tier
