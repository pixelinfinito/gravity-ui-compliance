# truecanvas-live-watch Specification

## Purpose

Provides live `< 200 ms` policy-driven compliance feedback during human visual editing in Truecanvas via `gravity-ui-lint watch` and an optional dev-only frame overlay banner.

## Requirements

### Requirement: Live file watcher running the gate-tier pure-AST fast path
`gravity-ui-lint watch` SHALL watch `canvas/**/*.canvas.tsx` and linked app page files alongside `npm run canvas`, running the policy-driven pure-AST gate checks within 200 ms per edit and printing concise violation and design-system replacement feedback to the terminal.

#### Scenario: Designer inserts a raw HTML button or forbidden prop during visual editing
- **WHEN** a designer inserts a policy-forbidden `<button>` or forbidden intrinsic prop in a `.canvas.tsx` file
- **THEN** `gravity-ui-lint watch` reports the violation and suggested design-system export in the terminal within 200 ms

### Requirement: Optional dev-only frame banner overlay
`@pixelinfinito/gravity-ui-compliance-truecanvas` SHALL export an optional dev-only overlay helper that displays live `watch` compliance diagnostics inside canvas frames while remaining excluded from production builds.

#### Scenario: Rendering compliance warnings in a dev canvas frame
- **WHEN** a prototyping repo enables the dev overlay helper and introduces a violation in a `.canvas.tsx` file
- **THEN** the active frame displays a non-intrusive dev banner listing the violation count and rule IDs, and production builds omit the overlay
