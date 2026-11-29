# Tasks: Slim Truecanvas Prototyping Integration

## 1. Open Stack Verification

- [ ] 1.1 Verify a design-system-wrapped component renders in a Truecanvas `0.7.2` canvas on `@gravity-ui/uikit@7.51.0` + `React 19.3`; if it fails, record the failure for a consumer decision without restoring a v8 requirement.

## 2. Companion Package & Setup

- [ ] 2.1 Scaffold `packages/truecanvas` (`@pixelinfinito/gravity-ui-compliance-truecanvas`) pinning exact `truecanvas@0.7.2` peer and registering `watch` with `gravity-ui-lint`; verify `gravity-ui-lint --help` lists `watch`.
- [ ] 2.2 Implement `<GravityCanvasProvider>` synced to `data-theme` attribute dark mode and neutral starter bundle (`truecanvas.config.json` targeting the design-system package, starter `.canvas.tsx`, `.gitignore` `routeDir`); verify starter passes Phase 1 checks.
- [ ] 2.3 Add an automated production-build audit verifying zero `truecanvas`, `routeDir`, `.canvas.tsx`, or dev-overlay code appears in production bundles; verify audit passes on Next.js and Vite fixtures.

## 3. Live Watch & Prototyping Docs

- [ ] 3.1 Implement `gravity-ui-lint watch` running the policy-driven pure-AST fast path (`< 200 ms`) and optional dev-only frame overlay; verify edits violating the policy report design-system exports within budget.
- [ ] 3.2 Author `docs/truecanvas-prototyping.md` covering wrapper-mode `libraries`, `<GravityCanvasProvider>`, `watch`, production-build isolation, and Assets preview behavior; verify documented commands match CLI output.

## Workflow follow-up

- Archive `phase-1b-truecanvas-prototyping` once stack verification, live watch tests, and production-build isolation checks pass.
