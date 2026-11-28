# Spec Delta

## Purpose

Defines non-blocking advisory-tier heuristic rules and PR-annotated review reporting across the full `@gravity-ui/*` kit ecosystem that catch suspected reimplementations, composition and style-order pitfalls, and wider native-element drift without blocking merges.

## ADDED Requirements

### Requirement: Non-blocking heuristic tier guarantee
All advisory-tier rules (`no-component-reimplementation`, `valid-component-composition`, and wider native-element mapping) SHALL run strictly at warning severity and SHALL NEVER cause `gravity-ui-lint`, pre-commit hooks, agent stop hooks, or CI gates to fail.

#### Scenario: Advisory heuristic warnings present on an otherwise compliant PR
- **WHEN** a pull request triggers `no-component-reimplementation` or `valid-component-composition` warnings with zero gate-tier errors
- **THEN** `gravity-ui-lint check` exits with status code `0` and reports the findings under advisory warnings in JSON and PR annotations

### Requirement: Ecosystem-wide suspected component reimplementation heuristic
The `no-component-reimplementation` advisory rule SHALL flag local components whose exported name, prop signature, or DOM/styling structure heuristics indicate a hand-rolled or copy-pasted duplicate of an installed or catalog-known `@gravity-ui/*` kit component (across `uikit`, `components`, `date-components`, `aikit`, `charts`, `dashkit`, `markdown-editor`, `navigation`, `page-constructor`), while exempting custom business components composed of approved Gravity UI components.

#### Scenario: Flagging hand-rolled primitives while allowing Gravity-composed business components
- **WHEN** a repository adds a local raw-DOM `ConfirmModal` or `DateCalendar` alongside a `CheckoutSummaryCard` composed of `@gravity-ui/uikit` `Card`, `Text`, and `Button`
- **THEN** `no-component-reimplementation` warns on `ConfirmModal` and `DateCalendar` naming `@gravity-ui/uikit`/`@gravity-ui/components` and `@gravity-ui/date-components` and reports zero warnings on `CheckoutSummaryCard`

### Requirement: Gravity component composition and stylesheet order heuristic
The `valid-component-composition` advisory rule SHALL warn on invalid parent-child nesting beyond TypeScript types, bare `Modal` confirmation dialogs that should use `Dialog` or `@gravity-ui/components` `ConfirmDialog`, and misordered Gravity stylesheet imports where a custom theme CSS file is imported before `@gravity-ui/uikit/styles/fonts.css` or `styles.css`.

#### Scenario: Detecting bare Modal confirmation and inverted theme stylesheet imports
- **WHEN** code builds a confirmation prompt inside a bare `<Modal>` with hand-placed Cancel/Apply buttons or imports `./theme.css` before `@gravity-ui/uikit/styles/styles.css`
- **THEN** `valid-component-composition` emits non-blocking warnings explaining the recommended `Dialog`/`ConfirmDialog` pattern and required `fonts.css` -> `styles.css` -> custom theme import order

### Requirement: Wider advisory native-element mapping including raw headings
The advisory preset SHALL support opt-in warning-level checks for secondary native HTML elements beyond the six Phase 1 gating elements—including raw `<h1>` through `<h6>` headings (suggesting `<Text variant="header-1|2|subheader-1..3">`), `dialog`, `progress`, `hr`, and `meter`—naming matching installed Gravity UI components.

#### Scenario: Warning on raw heading and secondary native elements without blocking
- **WHEN** a repository enables the advisory preset and renders a raw `<h1>`, `<dialog>`, or `<progress>` element
- **THEN** the engine emits non-blocking warnings suggesting `<Text variant="header-1">`, `Dialog`, and `Progress` from `@gravity-ui/uikit`

### Requirement: PR-annotated advisory reporting and resolution telemetry
The reusable CI workflow and `gravity-ui-lint` JSON report SHALL annotate pull requests with advisory warnings and emit machine-readable metrics enabling teams to track the percentage of PR-annotated advisory warnings resolved before merge across a 30-PR window.

#### Scenario: Tracking advisory resolution rate across pull requests
- **WHEN** the reusable CI workflow runs on a pull request with advisory warnings
- **THEN** advisory diagnostics are published as non-blocking PR review annotations and summarized in structured telemetry output for 30-PR resolution-rate measurement (target >= 50% resolved before merge)
