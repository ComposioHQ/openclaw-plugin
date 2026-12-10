#!/usr/bin/env bash
# Sets up the ClawHub CLI's credentials for a publish job in GitHub Actions.
# With CLAWHUB_TOKEN set, writes it to a private CLI config and exports
# CLAWHUB_MANUAL_OVERRIDE_REASON, which ClawHub requires to publish with a token where
# trusted publishing is set up. Without it, a manual dispatch uses GitHub OIDC.
set -euo pipefail

if [ -z "${CLAWHUB_TOKEN:-}" ]; then
  if [ "$GITHUB_EVENT_NAME" != "workflow_dispatch" ]; then
    echo "::error::Push publishes require CLAWHUB_TOKEN. Use a manual main-branch dispatch for OIDC trusted publishing."
    exit 1
  fi
  if [ -z "${ACTIONS_ID_TOKEN_REQUEST_URL:-}" ] || [ -z "${ACTIONS_ID_TOKEN_REQUEST_TOKEN:-}" ]; then
    echo "::error::ClawHub trusted publishing requires id-token: write."
    exit 1
  fi
  echo "Using GitHub OIDC trusted publishing."
  exit 0
fi

config_path="$RUNNER_TEMP/clawhub-config.json"
export CLAWHUB_CONFIG_PATH="$config_path"
node -e 'const fs = require("node:fs"); fs.writeFileSync(process.env.CLAWHUB_CONFIG_PATH, JSON.stringify({ registry: "https://clawhub.ai", token: process.env.CLAWHUB_TOKEN }, null, 2) + "\n", { mode: 0o600 });'
echo "CLAWHUB_CONFIG_PATH=$config_path" >> "$GITHUB_ENV"
echo "CLAWHUB_MANUAL_OVERRIDE_REASON=GitHub Actions $GITHUB_EVENT_NAME publish via CLAWHUB_TOKEN" >> "$GITHUB_ENV"
