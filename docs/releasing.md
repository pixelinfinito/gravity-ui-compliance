# Releasing Gravity UI compliance

## Prepare the version

1. Update both package versions together. Run the command from the repository root, substituting the intended release version.

   ```sh
   npm version 0.1.2 --workspaces --no-git-tag-version
   ```

   Check that the core peer range in `packages/truecanvas/package.json` accepts the new version and update it if needed. Run `npm install --package-lock-only` and commit the two manifests and root lockfile together.

2. In each npm package's **Settings → Trusted Publisher**, authorize GitHub Actions for owner `pixelinfinito`, repository `gravity-ui-compliance`, and workflow filename `release.yml`. Leave the environment blank and enable **Allow npm publish**. Each configuration must complete its first successful OIDC publish within two days. npm provenance requires a public source repository. [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/)
3. Once the release candidate is on `main`, open **Actions → Release packages → Run workflow**, select `main`, and leave `dry_run` set to `true`. The job runs `npm ci`, checks both versions and their peer range, builds from a clean tree, tests, and verifies both tarballs in isolated installs. The run summary lists the tarball contents and sizes.
4. After the dry run passes, the owner tags the exact commit shown in that run. Use the version from the run's **Validate release tag and peer range** step. For example, for `0.1.2`, run the following with the verified commit checked out.

   ```sh
   git tag v0.1.2
   git push origin refs/tags/v0.1.2
   ```

The tag must equal both package versions with a leading `v`. CI publishes the verified core tarball to npmjs using OIDC with provenance, then to GitHub Packages using the workflow's `GITHUB_TOKEN`. It uses the same registry order for the Truecanvas tarball. If a publish reports a version conflict, CI confirms that exact version on that registry and continues. Other errors fail the run. Rerun a failed publish to resume from the same tagged commit. If the tag points at a commit with mismatched versions, prepare and push a new release tag once the corrected versions are on `main`. Once both packages are available in both registries, CI creates the GitHub Release with generated notes and points the corresponding major action tag (for example, `v0`) at the released commit.

## Install from npmjs

Use the public npm registry and install the core package as a dev dependency.

```sh
npm install --save-dev @pixelinfinito/gravity-ui-compliance
```

For default mode (extending Gravity's shared ESLint 9 and Stylelint 16 configs), also install the optional peer configs:

```sh
npm install --save-dev @gravity-ui/eslint-config @gravity-ui/stylelint-config
```

Consumers on ESLint 10 or Stylelint 17+ should skip those optional peers and run with `--boundary-only` (or `boundary-only: 'true'` in GitHub Actions).

For Truecanvas integration, also install the companion and the pinned Truecanvas peer.

```sh
npm install --save-dev @pixelinfinito/gravity-ui-compliance-truecanvas
npm install --save-dev --save-exact truecanvas@0.7.2
```

## Install from GitHub Packages

Add this scope mapping to the consumer project's `.npmrc`.

```ini
@pixelinfinito:registry=https://npm.pkg.github.com
```

Authenticate to GitHub Packages with read access to the packages, then run the same install commands. In a consumer workflow, GitHub Packages can use that workflow's `GITHUB_TOKEN` with `packages: read` if the consumer repository has been granted package access. Commit the resulting lockfile so `npm ci` uses the selected registry and versions.

## Run the gate in GitHub Actions

Check out your project, set up Node.js, and run `npm ci` before calling the composite action. The action uses the CLI installed by the consumer's lockfile. Pin the action to the full commit SHA of the release you reviewed, replacing the placeholder below.

```yaml
permissions:
  contents: read

jobs:
  compliance:
    runs-on: ubuntu-latest
    steps:
      # Add checkout, Node.js setup, and npm ci here.
      - uses: pixelinfinito/gravity-ui-compliance@<full-commit-sha>
        with:
          working-directory: .
          policy: gravity-ui-compliance.policy.json
          typecheck: 'true'
```

The action reports the number of violations, adds a table to the job summary, and annotates findings on their source lines. Error-level findings fail the step. The `gate-violations` output counts those findings.

To audit a production build, install the Truecanvas companion, run your production build before the action, and set `audit-build: 'true'` (default `'false'`). Set `framework` to `next` or `vite` to override auto-detection, and provide the generated `route-dir` if it differs from the framework default. Both inputs apply only to the build audit and paths are relative to `working-directory`.

[Core CLI and policy example](../packages/core/README.md) · [Truecanvas prototyping guide](truecanvas-prototyping.md)
