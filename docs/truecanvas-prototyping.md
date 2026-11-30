# Truecanvas Prototyping Guide (Slim Wrapper-Mode Integration)

`@pixelinfinito/gravity-ui-compliance-truecanvas` is the optional prototyping companion package for `@pixelinfinito/gravity-ui-compliance`. It wires your design-system wrapper package into Truecanvas, synchronizes Gravity UI's `<ThemeProvider>` to Truecanvas's `data-theme` attribute, provides `< 200 ms` live compliance feedback via `gravity-ui-lint watch`, and pairs build-time isolation with an automated marker/manifest audit (`gravity-ui-lint audit-build`) so Truecanvas code stays out of production builds.

## Prerequisites & Stack Compatibility

- **Node.js:** `>= 22.0.0` (required by `truecanvas@0.7.2`)
- **React:** `>= 19.0.0` (`truecanvas@0.7.2` peer dependency; pair with matching `react-dom` in web applications)
- **Truecanvas:** exact pinned peer **`truecanvas@0.7.2`**
- **Core gate:** `@pixelinfinito/gravity-ui-compliance` (`^0.1.0`)

### Verified Gravity UI Stacks

| Stack | Status | Evidence |
| --- | --- | --- |
| `@gravity-ui/uikit@7.51.0` + `React 19.3.0` + `truecanvas@0.7.2` (wrapper mode) | **PASS** | [`spikes/phase-1b/outputs/uikit-7.51.0-react-19.3.json`](../spikes/phase-1b/outputs/uikit-7.51.0-react-19.3.json) |
| `@gravity-ui/uikit@8.3.0` + `React 19.1.0` + `truecanvas@0.7.2` | **PASS** | [`spikes/phase-0/outputs/spike-c-provider.json`](../spikes/phase-0/outputs/spike-c-provider.json) |

Install the exact pinned Truecanvas version alongside the compliance packages:

```bash
npm install --save-dev @pixelinfinito/gravity-ui-compliance @pixelinfinito/gravity-ui-compliance-truecanvas
npm install --save-dev --save-exact truecanvas@0.7.2
```

> **Startup version check:** Starting a `gravity-ui-lint watch` session (after argument and `--help` parsing) verifies that the resolved `truecanvas` package version matches the pinned peer (`0.7.2`). A mismatched, missing, or unreadable install fails closed with exit code `2` and rule ID `gravity-compliance/truecanvas-version-mismatch`.

---

## Wrapper-Mode `libraries` Setup

In wrapper mode ([ADR 0008](adr/0008-policy-driven-engine.md)), your design-system package (declared at `policy.designSystem.package`, e.g., `@example/ui`) is the sole importer of `@gravity-ui/*`. Point `truecanvas.config.json#libraries` strictly at that design-system package—never list direct `@gravity-ui/*` packages:

```json
{
  "appUrl": "http://localhost:5173",
  "port": 4817,
  "canvasDir": "canvas",
  "routeDir": ".truecanvas",
  "components": ["src/**/*.tsx"],
  "libraries": ["@example/ui"],
  "darkMode": {
    "strategy": "attribute",
    "attribute": "data-theme",
    "value": "dark",
    "lightValue": "light"
  }
}
```

Neutral starter templates are shipped under [`templates/truecanvas/`](../templates/truecanvas/) and can also be generated programmatically via `createStarterBundleFromPolicy` from `@pixelinfinito/gravity-ui-compliance-truecanvas/starter`.

Add your generated `routeDir` to `.gitignore` so Truecanvas's generated route files (which include `/* eslint-disable */`) are never committed:

```gitignore
# Generated Truecanvas routes (dev-only)
.truecanvas/
app/truecanvas/
.truecanvas-build-stash/
```

---

## `<GravityCanvasProvider>` Theme Synchronization

Truecanvas toggles `data-theme="light"` / `data-theme="dark"` on `document.documentElement`. `<GravityCanvasProvider>` observes that attribute via `MutationObserver` and updates your design-system package's `<ThemeProvider>` without manual `.g-root_theme_*` class toggling.

### Next.js App Router (Dev-Only Root Layout Boundary — Recommended for Full Fidelity)

Keep production routes free of `@pixelinfinito/gravity-ui-compliance-truecanvas` by using your design system's normal `<ThemeProvider>` in production and loading `<GravityCanvasProvider>` only in development (for example via a dev-only provider module gated on `process.env.NODE_ENV !== 'production'`):

```tsx
// app/layout.tsx
import { ThemeProvider } from '@example/ui';

async function renderWithProvider(children: React.ReactNode) {
  if (process.env.NODE_ENV !== 'production') {
    const { GravityCanvasProvider } = await import(
      '@pixelinfinito/gravity-ui-compliance-truecanvas/provider'
    );
    return (
      <GravityCanvasProvider ThemeProvider={ThemeProvider}>
        {children}
      </GravityCanvasProvider>
    );
  }
  return <ThemeProvider theme="light">{children}</ThemeProvider>;
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{await renderWithProvider(children)}</body>
    </html>
  );
}
```

Because Next.js owns the provider once at the dev layout level, Next.js `.canvas.tsx` frames do not need to nest additional `<GravityCanvasProvider>` wrappers.

### Vite + React (Per-Frame Wrapper)

Pass `scoped` inside each `<Frame>` in your `.canvas.tsx` files (which are never imported by `src/main.tsx`). Because Truecanvas's generated Vite canvas entry does not run your app's `src/main.tsx`, import your design-system wrapper stylesheet (e.g. `@example/ui/styles.css`) directly in the canvas file unless your wrapper package imports its CSS as a side effect:

```tsx
'use client';

import '@example/ui/styles.css';
import { Canvas, Frame } from 'truecanvas';
import { Button, Card, Text, ThemeProvider } from '@example/ui';
import { GravityCanvasProvider } from '@pixelinfinito/gravity-ui-compliance-truecanvas/provider';

export default function StarterCanvas() {
  return (
    <Canvas>
      <Frame name="Light Preview" x={0} y={0} width={480} theme="light">
        <GravityCanvasProvider ThemeProvider={ThemeProvider} scoped>
          <Card view="outlined">
            <Text variant="header-1">Starter Canvas (Light)</Text>
            <Button view="action" size="m">
              Primary Action
            </Button>
          </Card>
        </GravityCanvasProvider>
      </Frame>
    </Canvas>
  );
}
```

### Assets Panel Preview Behavior (Next.js vs. Vite)

Per [ADR 0006](adr/0006-truecanvas-go-nogo-and-provider.md) (Spike c):

- **Next.js App Router (Dev Root Layout):** Mounting `<GravityCanvasProvider>` in `app/layout.tsx` (in development) styles **both** canvas frames **and** Assets panel previews (`/__preview`) across both light and dark themes with zero Truecanvas fork.
- **Vite + React (Per-Frame Wrapper):** Mounting `<GravityCanvasProvider scoped>` inside each `<Frame>` styles **100% of canvas frames** across light and dark themes, while Vite Assets panel previews (`/__preview`) render **unstyled** because Truecanvas's generated `.truecanvas/entry.tsx` renders `<Canvases>` directly without a user root wrapper. Adding an optional wrapper hook to Vite's entry requires an upstream Truecanvas feature rather than forking `truecanvas`.

---

## Live Compliance Feedback (`gravity-ui-lint watch`) & Dev Overlay

Wire the `"canvas"` script in your `package.json` to launch both Truecanvas and the `< 200 ms` policy-driven compliance watcher together:

```json
{
  "scripts": {
    "canvas": "gravity-ui-lint watch --with-truecanvas"
  }
}
```

### CLI Commands

When `@pixelinfinito/gravity-ui-compliance-truecanvas` is installed alongside `@pixelinfinito/gravity-ui-compliance`, `gravity-ui-lint --help` registers two companion commands:

```bash
# List all built-in and companion commands
npx gravity-ui-lint --help

# Watch canvas/**/*.canvas.tsx and linked pages with <200ms pure-AST checks
npx gravity-ui-lint watch --policy gravity-ui-compliance.policy.json

# Launch Truecanvas dev server alongside the live compliance watcher
npx gravity-ui-lint watch --with-truecanvas

# Enable the local SSE diagnostics stream for the optional dev-only frame overlay
npx gravity-ui-lint watch --with-truecanvas --overlay-port 4829

# Write the latest diagnostics snapshot to disk and scan existing files on startup
npx gravity-ui-lint watch --initial-scan --diagnostics-file .truecanvas/diagnostics.json

# Audit Next.js or Vite production build manifests and bundles for zero Truecanvas code
npx gravity-ui-lint audit-build --framework vite --route-dir .truecanvas --require-routedir
npx gravity-ui-lint audit-build --framework next --route-dir app/truecanvas --require-routedir
```

### Optional Dev-Only Frame Overlay

Mount `<ComplianceOverlay>` **only** inside `.canvas.tsx` files or dev-only prototyping entry points—never import it from shared components bundled into production entry points:

```tsx
import { ComplianceOverlay } from '@pixelinfinito/gravity-ui-compliance-truecanvas/overlay';

<ComplianceOverlay file="canvas/starter.canvas.tsx" endpoint="http://localhost:4829/events" />
```

As defense in depth, `<ComplianceOverlay>` also returns `null` when `process.env.NODE_ENV === 'production'` or when there are zero violations, but keeping the import out of production entry points is what guarantees the overlay module is never bundled.

---

## Enforcement Model: Why Phase 1 Hooks & CI Remain the Gate

`gravity-ui-lint watch` and `<ComplianceOverlay>` provide immediate advisory visual feedback during prototyping—they do **not** replace the blocking Phase 1 gate:

1. **Pre-commit hook (`templates/pre-commit.sh`):** runs `gravity-ui-lint check --staged` against the staged Git index snapshot.
2. **Agent stop hook (`templates/agent-stop-hook.sh`):** runs `gravity-ui-lint check --changed` across modified/untracked files including `.canvas.tsx`.
3. **CI gate:** runs full `gravity-ui-lint check` (including `tsc --noEmit`, dependency allowlist/pin verification, and untracked `routeDir` enforcement) plus `gravity-ui-lint audit-build` after production builds.

If live sessions later demonstrate repeated agent compliance misses that pre-commit hooks, stop hooks, and `watch` do not steer efficiently, the MCP proxy and Tailwind v4 token bridge can be revived from [`openspec/backlog.md`](../openspec/backlog.md).

---

## Production-Build Isolation

Truecanvas is strictly a development-only prototyping tool. Keep Truecanvas plugins, generated `routeDir` routes, `.canvas.tsx` files, and dev overlay/provider imports excluded from production entry points—even when a developer has a locally generated `routeDir` on disk.

### Vite (`vite.config.ts`)

Enable the Truecanvas Vite plugin only during `serve`, never during `build`:

```ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { truecanvas } from 'truecanvas/vite';

export default defineConfig(({ command }) => ({
  build: { manifest: true },
  plugins: [command === 'serve' ? truecanvas() : null, react()].filter(Boolean),
}));
```

### Next.js (`next.config.mjs` / `next.config.ts`)

Dynamically load `withTruecanvasIsolation` during `phase-production-build` and `phase-development-server` so `next build` stashes any locally generated `app/truecanvas` directory to a same-filesystem project-local stash before Next.js scans routes and restores it on exit (and `next dev` recovers any orphaned stash after an interrupted build), while production servers (`next start` in `phase-production-server`) with pruned `devDependencies` never import the dev-only companion package. Also exclude `canvas` and `app/truecanvas` from your Next.js `tsconfig.json`:

```js
const nextConfig = {
  reactStrictMode: true,
};

export default async function createNextConfig(phase) {
  if (phase === 'phase-production-build' || phase === 'phase-development-server') {
    const { withTruecanvasIsolation } = await import(
      '@pixelinfinito/gravity-ui-compliance-truecanvas/audit'
    );
    return withTruecanvasIsolation(nextConfig, { routeDir: 'app/truecanvas' })(phase);
  }
  return nextConfig;
}
```

### Automated Production-Build Audit

Run `gravity-ui-lint audit-build` after `vite build` or `next build` (for example in CI):

```bash
# Vite
npm run build && npx gravity-ui-lint audit-build --framework vite --route-dir .truecanvas

# Next.js
npm run build && npx gravity-ui-lint audit-build --framework next --route-dir app/truecanvas
```

The audit performs manifest, path, and marker-based verification across production route manifests (`.next/*-manifest.json` or `dist/index.html` + `dist/.vite/manifest.json`) and emitted client/server bundles (including `.next/server/middleware.js`), failing closed with rule ID `gravity-compliance/truecanvas-in-production-build` if any Truecanvas route, emitted path, runtime/import marker, `.canvas.tsx` reference, or dev-overlay marker (`data-gravity-compliance-overlay`) is detected. Pair this check with build-time exclusion of Truecanvas plugins, routes, and dev-only imports above.
