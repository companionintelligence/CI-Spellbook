#!/usr/bin/env bash
# Decides whether a release job signs and uploads, without ever printing a secret value.
#
#   MODE=<dry-run|sign|upload> signing-gate.sh <platform> NAME... [--shared NAME...] [--upload NAME...]
#
# Each NAME is a secret, read from the environment. The names given first are the platform's own
# signing secrets. --shared names identifiers that another platform uses too (APPLE_TEAM_ID):
# signing needs them, but on their own they do not mean this platform is configured. --upload names
# the secrets that only an upload needs; they are looked at in upload mode only.
#
# Writes ready=true|false (sign) and upload=true|false (upload) to $GITHUB_OUTPUT, or to stdout where
# that is not set, and says why in the run summary:
#   - dry run, or none of the platform's own and upload secrets set: neither; the job builds
#     unsigned;
#   - upload mode with the signing secrets but none of the upload secrets: the job signs, keeps the
#     artifact and does not upload.
# Fails, naming the missing secrets, when the platform is only partly configured, because that is a
# configuration mistake rather than a choice: some signing secrets without the rest, upload secrets
# without the signing secrets, or only some of the upload secrets.
set -euo pipefail

platform=$1
shift
mode=${MODE:?MODE is not set}

group=own
ownSet=0
uploadSet=0
# Missing names, each preceded by a space.
signingMissing=
uploadMissing=
for name in "$@"; do
  case $name in
    --shared) group=shared ;;
    --upload) group=upload ;;
    *)
      if [ "$group" = upload ]; then
        if [ "$mode" != upload ]; then continue; fi
        if [ -n "${!name:-}" ]; then uploadSet=$((uploadSet + 1)); else uploadMissing="$uploadMissing $name"; fi
      elif [ -z "${!name:-}" ]; then
        signingMissing="$signingMissing $name"
      elif [ "$group" = own ]; then
        ownSet=$((ownSet + 1))
      fi
      ;;
  esac
done

say() {
  echo "$1"
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then echo "$1" >> "$GITHUB_STEP_SUMMARY"; fi
}

ready=false
upload=false
if [ "$mode" = dry-run ]; then
  say "$platform: dry run, so nothing is signed or uploaded and no signing secrets are read."
elif [ "$ownSet" -eq 0 ] && [ "$uploadSet" -eq 0 ]; then
  say "$platform: not signed or uploaded, because none of these secrets is set:$signingMissing$uploadMissing"
elif [ -n "$signingMissing" ]; then
  if [ "$uploadSet" -gt 0 ]; then signingMissing="$signingMissing$uploadMissing"; fi
  echo "::error::$platform signing is only partly configured. Missing secrets:$signingMissing"
  exit 1
elif [ "$uploadSet" -gt 0 ] && [ -n "$uploadMissing" ]; then
  echo "::error::$platform upload is only partly configured. Missing secrets:$uploadMissing"
  exit 1
else
  ready=true
  if [ "$uploadSet" -gt 0 ]; then
    upload=true
    say "$platform: signing and upload secrets are present."
  elif [ -n "$uploadMissing" ]; then
    say "$platform: signing secrets are present. Not uploading, because none of these secrets is set:$uploadMissing"
  else
    say "$platform: signing secrets are present."
  fi
fi

outputs() { printf 'ready=%s\nupload=%s\n' "$ready" "$upload"; }
# Outside Actions, print to the stdout we were given. Never reopen it as /dev/stdout: Linux cannot
# open a socket that way, and a socket is what Node gives a child process.
if [ -n "${GITHUB_OUTPUT:-}" ]; then outputs >> "$GITHUB_OUTPUT"; else outputs; fi
