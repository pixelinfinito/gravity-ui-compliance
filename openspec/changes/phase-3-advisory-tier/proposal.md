# Proposal

## Why

Some design-system drift—such as copy-pasted local UI components that reimplement Gravity primitives or uninstalled official Gravity kits (`@gravity-ui/components`, `@gravity-ui/date-components`, `@gravity-ui/aikit`, `@gravity-ui/charts`, `@gravity-ui/dashkit`, `@gravity-ui/markdown-editor`, `@gravity-ui/page-constructor`), subtle composition and stylesheet-order mistakes that TypeScript types cannot express, or secondary native HTML patterns like `<h1>`–`<h6>`—cannot be judged deterministically with near-zero false positives. Shipping these checks strictly in the non-blocking advisory tier surfaces high-signal review feedback on pull requests without breaking developer velocity or eroding trust in the deterministic gate.

## What Changes

- Introduce the non-blocking advisory-tier rule suite in `@pixelinfinito/gravity-ui-compliance` at warning severity (never failing commits or CI merges):
  - `no-component-reimplementation`: heuristic name and AST/structure detection for local components (including copy-pasted UI primitives) that duplicate either installed `@gravity-ui/*` kits or catalog-known Gravity UI kits (e.g., `ConfirmDialog`/`FormRow` in `@gravity-ui/components`, `DatePicker`/`Calendar` in `@gravity-ui/date-components`, chat UI in `@gravity-ui/aikit`, charts in `@gravity-ui/charts`, dashboards in `@gravity-ui/dashkit`, Markdown editors in `@gravity-ui/markdown-editor`).
  - `valid-component-composition`: parent/child structural and setup checks beyond TypeScript types, including bare `Modal` confirmation patterns (suggesting `Dialog` or `@gravity-ui/components` `ConfirmDialog`), nested interactive controls, and Gravity stylesheet import order (`@gravity-ui/uikit/styles/fonts.css` -> `styles.css` -> custom theme CSS).
  - Wider native-element mapping: opt-in advisory warnings for additional native HTML elements beyond the six Phase 1 gating elements, including raw heading tags `<h1>`–`<h6>` (suggesting `<Text variant="header-1|2|subheader-1..3">`), `dialog`, `progress`, `hr`, and `meter`.
- Add PR-annotated advisory reporting and resolution-rate telemetry to the reusable CI workflow so teams can measure warning resolution across a 30-PR window (exit target: at least 50% resolved before merge).
- Document all advisory rules, false-positive triage guidance, and explicit non-blocking guarantees under `docs/rules/`.

## Capabilities

### New Capabilities
- `advisory-heuristics`: Non-blocking warning-tier heuristic rules (`no-component-reimplementation` across the full Gravity ecosystem catalog, `valid-component-composition` including `Modal`/stylesheet-order checks, wider native-element mapping including `h1`–`h6`) and PR-annotated review reporting with resolution telemetry.

### Modified Capabilities

## Impact

- Extends `@pixelinfinito/gravity-ui-compliance` (`/eslint`, `gravity-ui-lint` CLI JSON report, reusable GitHub Actions workflow PR annotations) and rule documentation.
- Depends on `phase-2-token-depth-and-rollout` and never promotes heuristic checks into the deterministic blocking gate tier.
- Leaves Phase 4 (Storybook, Playwright, and axe runtime visual/theme/accessibility verification) explicitly deferred to a separate future proposal.
