#!/usr/bin/env bash
set -euo pipefail

# npm workspaces may hoist the executable to the workspace root.
directory=$PWD
while [[ ! -x "$directory/node_modules/.bin/gravity-ui-lint" ]]; do
  if [[ "$directory" -ef "$GITHUB_WORKSPACE" || "$directory" == / ]]; then
    echo '::error::gravity-ui-lint is missing. Add @pixelinfinito/gravity-ui-compliance as a dev dependency and install from your lockfile before running this action.'
    exit 1
  fi
  directory=$(dirname "$directory")
done

case "$TYPECHECK" in
  true) typecheck_flag=--typecheck ;;
  false) typecheck_flag=--no-typecheck ;;
  *) echo '::error::typecheck must be true or false.'; exit 1 ;;
esac
case "${BOUNDARY_ONLY:-false}" in
  true) boundary_args=(--boundary-only) ;;
  false) boundary_args=() ;;
  *) echo '::error::boundary-only must be true or false.'; exit 1 ;;
esac
case "$AUDIT_BUILD" in
  true | false) ;;
  *) echo '::error::audit-build must be true or false.'; exit 1 ;;
esac

bundle_report_args=()
if [[ -n "${BUNDLE_REPORT:-}" ]]; then
  bundle_report_args=(--bundle-report="$BUNDLE_REPORT")
fi

report_dir=$(mktemp -d)
trap 'rm -rf -- "$report_dir"' EXIT
check_status=0
npx --no-install gravity-ui-lint check --policy="$POLICY" --format json "$typecheck_flag" "${boundary_args[@]}" "${bundle_report_args[@]}" \
  > "$report_dir/check.json" 2> "$report_dir/check.stderr" || check_status=$?

reports=(check "$check_status")
if [[ "$AUDIT_BUILD" == true ]]; then
  audit_status=0
  args=(audit-build --policy="$POLICY" --format json)
  if [[ -n "$FRAMEWORK" ]]; then args+=(--framework "$FRAMEWORK"); fi
  if [[ -n "$ROUTE_DIR" ]]; then args+=(--route-dir "$ROUTE_DIR"); fi
  npx --no-install gravity-ui-lint "${args[@]}" \
    > "$report_dir/audit-build.json" 2> "$report_dir/audit-build.stderr" || audit_status=$?
  reports+=(audit-build "$audit_status")
fi

node "$ACTION_PATH/.github/scripts/report-gate.mjs" "$report_dir" "${reports[@]}"
