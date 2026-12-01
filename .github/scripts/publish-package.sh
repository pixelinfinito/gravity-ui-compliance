#!/usr/bin/env bash
set -euo pipefail

registry=$1
package=$2
version=$3
tarball=$4
flags=()
if [[ "$registry" == https://registry.npmjs.org ]]; then
  flags+=(--provenance --access public)
fi

temp_dir=$(mktemp -d)
trap 'rm -rf -- "$temp_dir"' EXIT
export NPM_CONFIG_USERCONFIG="$temp_dir/npmrc"
# npm expands the variable at runtime. The configuration file contains only the placeholder.
printf '%s\n' "//${registry#https://}/:_authToken=\${NODE_AUTH_TOKEN}" > "$NPM_CONFIG_USERCONFIG"

publish_log="$temp_dir/publish.log"
if npm publish "$tarball" "${flags[@]}" --registry "$registry" > "$publish_log" 2>&1; then
  echo "Published $package@$version to $registry."
  exit 0
else
  publish_status=$?
fi

# Registries report a duplicate differently. Verify the exact version there before skipping.
if grep -Eiq '^(npm (ERR!|error) code EPUBLISHCONFLICT|npm (ERR!|error) .*([Cc]annot publish over|previously published version|version already exists|version (is|has been) already published))' "$publish_log" &&
  published=$(npm view "$package@$version" version --json --prefer-online --registry "$registry" 2>/dev/null) &&
  [[ "$published" == "\"$version\"" ]]; then
  echo "$package@$version already exists on $registry. Skipping."
  exit 0
fi

error_code=$(sed -nE 's/^npm (ERR!|error) code (E[A-Z0-9]+)$/\2/p' "$publish_log" | head -n 1)
echo "::error::Publishing $package@$version to $registry failed (${error_code:-exit $publish_status})."
exit "$publish_status"
