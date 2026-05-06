#!/usr/bin/env bash
# Runs the scheduler job directly via the CLI entry point in src/scheduler.ts.
# This is what would execute when the daily Cloud Scheduler tick fires —
# minus the HTTP layer, OIDC verification, and auto-retry. Exact same business
# logic as the /internal/scheduler/marketplace-sync HTTP endpoint.
set -euo pipefail

cd "$(dirname "$0")/.."
bun run scheduler
