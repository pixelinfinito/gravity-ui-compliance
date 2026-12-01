# Releasing Gravity UI compliance

## Prepare the version

1. Update both package versions together. Run the command from the repository root, substituting the intended release version.

   ```sh
   npm version 0.1.1 --workspaces --no-git-tag-version
   ```

   Both packages are already at `0.1.0` for the first release. Check that the core peer range in `packages/truecanvas/package.json` accepts the new version and update it if needed. Run `npm install --package-lock-only` and commit the two manifests and root lockfile together.

2. Ensure the `pixelinfinito` scope is owned on npmjs.com and add the repository secret `NPM_TOKEN` with granular publish rights limited to that scope. npm provenance requires the source repository to be public.
3. Once the release workflow is on the default branch, open **Actions → Release packages → Run workflow**, select the branch containing the release candidate, and leave `dry_run` set to `true`. The job checks both versions and their peer range, runs `npm ci`, builds from a clean tree, tests, and verifies both tarballs in isolated installs. The run summary lists the tarball contents and sizes.
4. After the dry run passes and the release commit is on the default branch, the owner pushes the version tag. For the first release, run these commands with that commit checked out.

   ```sh
   git tag v0.1.0
   git push origin v0.1.0
   ```

The tag must equal both package versions with a leading `v`. CI publishes the verified core tarball to npmjs with provenance and then to GitHub Packages. It uses the same registry order for the Truecanvas tarball. If a publish reports a version conflict, CI confirms that exact version on that registry and continues. Other errors fail the run. Rerun a failed tag workflow to resume. Once both packages are available in both registries, CI creates the GitHub Release with generated notes and points the corresponding major action tag (for example, `v0`) at the released commit.

## Install from npmjs

Use the public npm registry and install the core package as a dev dependency.

```sh
npm install --save-dev @pixelinfinito/gravity-ui-compliance
```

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
