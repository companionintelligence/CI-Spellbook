#!/usr/bin/env bash
# Bundles the Windows installers from an app already built with `tauri build --no-bundle` into
# <out>/installers and, with WINDOWS_STORE=true, a Microsoft Store MSI that carries the WebView2
# offline installer into <out>/store. Run from apps/desktop. --no-binary-patching keeps a signature
# already on the app executable intact.
#
#   desktop-windows-bundle.sh <out> <version-config.json>
set -euo pipefail

out=$1
config=$2
bundle=src-tauri/target/release/bundle

# Tauri downloads WiX and NSIS while bundling, which now and then fails with a server error.
bundle_with_retry() {
  local attempt
  for attempt in 1 2 3; do
    if ./node_modules/.bin/tauri bundle --no-binary-patching --config "$config" "$@"; then return 0; fi
    echo "::warning::Bundling failed (attempt $attempt of 3)"
    if [ "$attempt" -lt 3 ]; then sleep $((attempt * 20)); fi
  done
  return 1
}

if [ "${WINDOWS_STORE:-false}" = true ]; then
  mkdir -p "$out/store"
  printf '%s\n' '{"bundle":{"windows":{"webviewInstallMode":{"type":"offlineInstaller"}}}}' > "$out/store-config.json"
  rm -rf "$bundle"
  bundle_with_retry --bundles msi --config "$out/store-config.json"
  for msi in "$bundle"/msi/*.msi; do
    cp "$msi" "$out/store/$(basename "${msi%.msi}")-store.msi"
  done
  rm "$out/store-config.json"
fi

rm -rf "$bundle"
bundle_with_retry --bundles nsis,msi
mkdir -p "$out/installers"
cp "$bundle"/nsis/*.exe "$bundle"/msi/*.msi "$out/installers/"
