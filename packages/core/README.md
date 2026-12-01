# Gravity UI compliance

Run the policy-driven Gravity UI gate against your design-system wrapper and application code. Requires Node.js 20.9 or newer on the supported release lines.

## Install

```sh
npm install --save-dev @pixelinfinito/gravity-ui-compliance
```

Add `gravity-ui-compliance.policy.json` at the project root. Replace the example wrapper package, its path, and the exact Gravity UI version with your project's values.

```json
{
  "schemaVersion": 1,
  "designSystem": { "package": "@example/ui", "path": "packages/ui" },
  "gravityAllowlist": { "@gravity-ui/uikit": "7.51.1" },
  "sources": { "include": ["src/**/*.{ts,tsx,css}", "packages/ui/src/**/*.{ts,tsx}"] },
  "forbiddenIntrinsicElements": [{ "selector": "button", "replacement": "Button" }],
  "forbiddenIntrinsicProps": ["on*"],
  "forbiddenClassPrefixes": [".g-"],
  "forbiddenColorLiterals": ["hex", "rgb", "hsl"]
}
```

## Run the gate

```sh
npx gravity-ui-lint check --changed   # Modified and untracked files
npx gravity-ui-lint check --staged    # Staged Git snapshot
npx gravity-ui-lint check             # Full policy scope
```

## GitHub Actions

After checkout, Node setup, and `npm ci`, add this step. Replace `<full-commit-sha>` with the commit SHA of the action version you reviewed. The action uses the CLI from your lockfile and requires only `contents: read`.

```yaml
- uses: pixelinfinito/gravity-ui-compliance@<full-commit-sha>
  with:
    policy: gravity-ui-compliance.policy.json
    working-directory: .
```

The check enables TypeScript by default. Set `typecheck: 'false'` to skip it. The action posts a job summary and annotates each violation on its file and line.

[Registry installation and GitHub Action options](https://github.com/pixelinfinito/gravity-ui-compliance/blob/main/docs/releasing.md)
