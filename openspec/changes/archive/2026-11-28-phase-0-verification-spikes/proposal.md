# Proposal

## Why

The Gravity UI Compliance Engine design has never been verified against real installed `@gravity-ui/*` v7/v8 packages or a pinned Truecanvas release. Live npm inspection also shows 66 published `@gravity-ui/*` packages—23 visual/UI kits alongside 43 backend/build/tooling packages—with diverse packaging shapes (missing `exports` maps, subpath React entrypoints, kit-specific CSS prefixes, and v7-only peer constraints). Running small, reproducible verification spikes and locking architecture decision records before Phase 1 prevents building custom lint rules or a Truecanvas integration on incomplete package assumptions.

## What Changes

- Introduce reproducible Phase 0 verification harnesses split into two tracks—Core Gravity (Track A) and Truecanvas (Track B)—running strictly as verification spikes and probes rather than production lint rule implementations.
- Verify lazy lockfile-hashed registry extraction without `postinstall` hooks across a representative multi-kit matrix covering `@gravity-ui/uikit` (`7.51.1` and `8.3.0`) plus diverse visual/UI kits (`@gravity-ui/navigation`, `@gravity-ui/table`, `@gravity-ui/components`, `@gravity-ui/date-components`, `@gravity-ui/normalized-list`, `@gravity-ui/charts`, `@gravity-ui/aikit`, `@gravity-ui/page-constructor`, `@gravity-ui/illustrations`, `@gravity-ui/dynamic-forms`, `@gravity-ui/icons` including `./metadata.json`) and non-UI `@gravity-ui/*` tooling packages (`@gravity-ui/uikit-themer`, `@gravity-ui/eslint-config`).
- Verify UI-kit classification (excluding non-UI backend/tooling `@gravity-ui/*` packages), missing-`exports` fallbacks (`navigation`, `illustrations`, `onboarding`, `react-data-table`), subpath React entrypoints (`./react`, `./uikit`, `./atoms`, `./view`), non-`--g-`/non-`.g-` kit CSS prefixes, and v7-only kit peer constraints (`markdown-editor`, `chartkit`, `blog-constructor`, `timeline`, `graph`).
- Verify public vs. private vs. component-level CSS custom property classification against `@gravity-ui/uikit-themer` (`2.1.0`) and installed kit stylesheets.
- Verify reused base tooling (`tsc --noEmit`, `@gravity-ui/eslint-config` `4.3.2`, `@gravity-ui/stylelint-config` `5.0.0`, `@typescript-eslint/no-deprecated`, and TypeScript `6.0.x` vs. `<6.1.0` peer compatibility) against real v7 and v8 fixture inputs.
- Execute Truecanvas spikes (a) through (e) against pinned `truecanvas@0.7.2` covering multi-kit and subpath `libraries` discovery in `Catalog`, 40-file CSS token bridge swatches, provider wrapper paths and Assets previews, `undo` vs. snapshot rollback safety, and Gap 1/Gap 2 re-verification.
- Produce structured Phase 0 findings and Architecture Decision Records (ADRs) locking registry/classifier contracts, waiver mechanics, simple `<table>` policy, multi-kit compatibility policy, repository layout, and the Truecanvas Phase 1b go/re-scope/no-go decision before Phase 1 begins.

## Capabilities

### New Capabilities
- `verification-spikes`: Reproducible Track A (Core Gravity multi-kit v7/v8) and Track B (pinned Truecanvas) spike harnesses that answer yes/no technical feasibility questions with machine-readable outputs.
- `phase-0-decision-records`: Structured findings report and Architecture Decision Records capturing verified multi-kit package contracts, waiver UX, `<table>` policy, Truecanvas Phase 1b go/no-go verdict, and remaining team policy inputs required before Phase 1.

### Modified Capabilities

## Impact

- Creates isolated Phase 0 spike harnesses, real-package multi-kit fixture sandboxes (v7 and v8), and committed findings/ADR documents in this repository.
- Does not ship production ESLint/Stylelint rules, published npm packages, or CI workflows; those begin in `phase-1-mvp-compliance-gate` and `phase-1b-truecanvas-prototyping` once Phase 0 exit conditions pass.
- Directly governs the contracts consumed by `phase-1-mvp-compliance-gate` through `phase-3-advisory-tier` and determines whether `phase-1b-truecanvas-prototyping` proceeds as designed, re-scopes, or is deferred.
