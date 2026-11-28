# Spec Delta

## Purpose

Provides live `< 200 ms` compliance feedback during human visual editing in Truecanvas via `gravity-ui-lint watch` and an optional dev-only frame overlay banner.

## ADDED Requirements

### Requirement: Live file watcher running the gate-tier pure-AST fast path
`gravity-ui-lint watch` SHALL watch `canvas/**/*.canvas.tsx` and linked app page files alongside `npm run canvas`, running the gate-tier pure-AST lint checks within 200 ms per edit and printing concise violation + Gravity replacement feedback to the terminal.

#### Scenario: Designer inserts a raw HTML button from the Basics panel or picks an arbitrary color
- **WHEN** a human designer drops a raw `<button>` or applies an arbitrary color class in the Truecanvas inspector
- **THEN** `gravity-ui-lint watch` surfaces the violation and suggested Gravity component or semantic token in the terminal within 200 ms

### Requirement: Optional dev-only frame banner overlay
`@pixelinfinito/gravity-ui-compliance-truecanvas` SHALL export an optional dev-only overlay helper that displays live `watch` compliance diagnostics inside canvas frames without affecting production builds.

#### Scenario: Rendering compliance warnings in a dev canvas frame
- **WHEN** a prototyping repo enables the dev overlay helper and introduces a violation in a `.canvas.tsx` file
- **THEN** the active frame displays a non-intrusive dev banner listing the violation count and rule IDs, and the overlay is excluded from production builds
