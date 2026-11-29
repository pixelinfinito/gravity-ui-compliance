#!/usr/bin/env sh
# Generic pre-commit hook template for @pixelinfinito/gravity-ui-compliance.
# Validates staged Git index snapshots (including partially staged files)
# against the consumer-supplied policy file.
#
# Usage:
#   Copy to .git/hooks/pre-commit (chmod +x) or invoke from Husky / Lefthook.
#   Set GRAVITY_COMPLIANCE_POLICY to your policy JSON path if not using the default.

set -eu

POLICY_PATH="${GRAVITY_COMPLIANCE_POLICY:-${1:-gravity-ui-compliance.policy.json}}"

exec npx --no-install gravity-ui-lint check --staged --policy "$POLICY_PATH"
