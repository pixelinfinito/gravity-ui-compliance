# Tasks: Slim Truecanvas Prototyping Integration

## 1. Open Stack Verification

- [x] 1.1 Verify a design-system-wrapped component renders in a Truecanvas `0.7.2` canvas on `@gravity-ui/uikit@7.51.0` + `React 19.3`; if it fails, record the failure for a consumer decision without restoring a v8 requirement.

## 2. Companion Package & Setup

- [x] 2.1 Scaffold `packages/truecanvas` (`@pixelinfinito/gravity-ui-compliance-truecanvas`) declaring exact `truecanvas@0.7.2` and `@pixelinfinito/gravity-ui-compliance` peer dependencies and registering `watch` with `gravity-ui-lint`; verify `gravity-ui-lint --help` lists `watch` from an installed consumer fixture.
- [x] 2.2 Implement the companion startup Truecanvas version-mismatch check comparing the resolved `truecanvas` version against the pinned peer (`0.7.2`); verify a mismatched install fails with an explicit version-mismatch diagnostic.
- [x] 2.3 Implement `<GravityCanvasProvider>` synced to `data-theme` attribute dark mode and neutral starter bundle (`truecanvas.config.json` targeting the design-system package, starter `.canvas.tsx`, `.gitignore` `routeDir`, `"canvas"` package script); verify starter passes Phase 1 checks and `npm run canvas` starts both Truecanvas and `gravity-ui-lint watch`.
- [x] 2.4 Add an automated production-build audit executed with generated `routeDir` present on disk, checking both production route manifests and emitted bundles for zero `truecanvas`, `routeDir`, `.canvas.tsx`, or dev-overlay code; verify audit passes on Next.js and Vite fixtures.

## 3. Live Watch & Prototyping Docs

- [x] 3.1 Implement `gravity-ui-lint watch` running the policy-driven pure-AST fast path (`< 200 ms`) and optional dev-only frame overlay; verify edits violating the policy report design-system exports within budget.
- [x] 3.2 Author `docs/truecanvas-prototyping.md` covering wrapper-mode `libraries`, `<GravityCanvasProvider>`, `watch`, production-build isolation, and Assets preview behavior; verify documented commands match CLI output.

## Workflow follow-up

- Archive `phase-1b-truecanvas-prototyping` once stack verification, live watch tests, and production-build isolation checks pass.
