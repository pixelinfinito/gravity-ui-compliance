#!/usr/bin/env sh
# Generic coding-agent stop-hook template for @pixelinfinito/gravity-ui-compliance.
# Validates modified and untracked working-tree files against the consumer-supplied
# policy file before an agent finishes its turn.
#
# Usage:
#   Wire into your agent's Stop hook (e.g. .claude/settings.json) and pass
#   GRAVITY_COMPLIANCE_POLICY or positional $1 pointing at your policy JSON file.

set -eu

POLICY_PATH="${GRAVITY_COMPLIANCE_POLICY:-${1:-gravity-ui-compliance.policy.json}}"

exec npx --no-install gravity-ui-lint check --changed --policy "$POLICY_PATH"
