# Tasks

## 1. Advisory-Tier Heuristic Rules

- [ ] 1.1 Add explicit `tier: "advisory"` metadata and non-blocking warning enforcement in `@pixelinfinito/gravity-ui-compliance/eslint` and `gravity-ui-lint check` so advisory findings never fail exit codes, and verify tests confirm zero exit code when only advisory warnings are present
- [ ] 1.2 Implement `no-component-reimplementation` heuristic rule backed by the installed registry and the 23-kit Gravity ecosystem catalog (detecting local or copy-pasted duplicates of `uikit`, `components`, `date-components`, `aikit`, `charts`, `dashkit`, `markdown-editor`, `navigation`, and `page-constructor` while exempting custom business components composed of approved Gravity UI components) with fixtures and `docs/rules/no-component-reimplementation.md`, and verify test corpus passes
- [ ] 1.3 Implement `valid-component-composition` declarative heuristic rule covering invalid parent-child nesting (version-aware for `uikit` v7/v8), bare `Modal` confirmation patterns (suggesting `Dialog` or `@gravity-ui/components` `ConfirmDialog`), and Gravity stylesheet import order (`fonts.css` -> `styles.css` -> custom theme CSS) with fixtures and `docs/rules/valid-component-composition.md`, and verify non-blocking warnings fire accurately
- [ ] 1.4 Implement opt-in wider advisory native-element mapping (`h1`–`h6` suggesting `<Text variant="header-1|2|subheader-1..3">`, plus `dialog`, `progress`, `hr`, and `meter`) with fixtures and documentation in `docs/rules/no-native-component.md` and `docs/configuration.md`, verifying warnings never promote into gate errors

## 2. PR-Annotated Reporting & Resolution Telemetry

- [ ] 2.1 Extend `gravity-ui-lint` JSON reporting and `.github/workflows/gravity-ui-compliance-reusable.yml` to publish PR-diff-scoped advisory annotations and emit machine-readable resolution-rate metrics without failing required status checks, and verify workflow dry-run tests produce valid annotation payloads
- [ ] 2.2 Run advisory PR annotations across a 30-PR pilot window, verify >= 50% of PR-annotated advisory warnings are resolved before merge, and tune or disable any heuristic sub-check falling below signal threshold

## Workflow follow-up

- Archive `phase-3-advisory-tier` once the 30-PR resolution-rate exit criterion (>= 50%) is met.
- Keep Phase 4 (Storybook, Playwright, and axe runtime checks) tracked as a separate proposal outside this change series.
