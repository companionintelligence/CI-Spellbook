#!/usr/bin/env bash
# Decides whether a release job signs, without ever printing a secret value.
#
#   MODE=<dry-run|sign|upload> signing-gate.sh <platform> SECRET_NAME...
#
# Each SECRET_NAME is read from the environment. Writes ready=true or ready=false to
# $GITHUB_OUTPUT: false in a dry run, or when none of the secrets is set (the job then builds
# unsigned, and the run summary says why). Fails when only some of them are set, naming the missing
# ones, because that is a configuration mistake rather than a choice.
set -euo pipefail

platform=$1
shift
mode=${MODE:?MODE is not set}

missing=()
present=0
for name in "$@"; do
  if [ -n "${!name:-}" ]; then
    present=$((present + 1))
  else
    missing+=("$name")
  fi
done

say() {
  echo "$1"
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then echo "$1" >> "$GITHUB_STEP_SUMMARY"; fi
}

ready=false
if [ "$mode" = dry-run ]; then
  say "$platform: dry run, so nothing is signed or uploaded and no signing secrets are read."
elif [ "$present" -eq 0 ]; then
  say "$platform: not signed or uploaded, because none of these secrets is set: ${missing[*]}"
elif [ "$present" -lt "$#" ]; then
  echo "::error::$platform signing is only partly configured. Missing secrets: ${missing[*]}"
  exit 1
else
  ready=true
  say "$platform: signing secrets are present."
fi

echo "ready=$ready" >> "${GITHUB_OUTPUT:-/dev/stdout}"
