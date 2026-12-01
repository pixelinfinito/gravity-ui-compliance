# Gravity UI compliance for Truecanvas

Add live compliance checks and production-build isolation auditing to a Truecanvas project. Use Node.js 22 or newer and React 19 or newer.

## Install

```sh
npm install --save-dev @pixelinfinito/gravity-ui-compliance @pixelinfinito/gravity-ui-compliance-truecanvas
npm install --save-dev --save-exact truecanvas@0.7.2
```

Add `gravity-ui-compliance.policy.json` at the project root. Adapt the example design-system wrapper, Gravity UI pin, and directories to your project.

```json
{
  "schemaVersion": 1,
  "designSystem": { "package": "@example/ui", "path": "packages/ui" },
  "gravityAllowlist": { "@gravity-ui/uikit": "7.51.1" },
  "sources": {
    "include": ["src/**/*.{ts,tsx,css}", "packages/ui/src/**/*.{ts,tsx}", "canvas/**/*.canvas.tsx"]
  },
  "forbiddenIntrinsicElements": [{ "selector": "button", "replacement": "Button" }],
  "forbiddenIntrinsicProps": ["on*"],
  "forbiddenClassPrefixes": [".g-"],
  "forbiddenColorLiterals": ["hex", "rgb", "hsl"],
  "truecanvas": {
    "enabled": true,
    "canvasGlobs": ["canvas/**/*.canvas.tsx"],
    "routeDir": ".truecanvas"
  }
}
```

## Run the gate

```sh
npx gravity-ui-lint check --changed   # Modified and untracked files
npx gravity-ui-lint check --staged    # Staged Git snapshot
npx gravity-ui-lint check             # Full policy scope
```

Run `npx gravity-ui-lint watch --with-truecanvas` while prototyping and `npx gravity-ui-lint audit-build` after a production build. The package ships starter templates in `dist/templates/truecanvas/`. You can also generate the starter files from your policy with `createStarterBundleFromPolicy` from `@pixelinfinito/gravity-ui-compliance-truecanvas/starter`.

[Truecanvas prototyping guide](https://github.com/pixelinfinito/gravity-ui-compliance/blob/main/docs/truecanvas-prototyping.md) · [Registry installation and GitHub Action options](https://github.com/pixelinfinito/gravity-ui-compliance/blob/main/docs/releasing.md)
