# Companion Spellbook desktop shell

Tauri 2 packages the Spellbook Vite app for macOS, Windows and Linux. The shelves
are bundled markdown, so the catalog works offline. This shell does not host or
modify the catalog content.

```sh
npm ci                      # at the repository root: the web app and its canon packages
cd apps/desktop
npm ci
npm run dev                 # generates the icons, then starts the Vite dev server (port 5173) and the shell
npm run build               # generates the icons and builds installers for this machine
npm run test:native
```

The icons are generated from [`../assets/icon-only.png`](../assets/icon-only.png), a
placeholder (the company mark on navy), not Spellbook artwork.

## Release builds

[`desktop-build.yml`](../../.github/workflows/desktop-build.yml), started by hand,
builds a universal macOS DMG, Windows x64 NSIS and MSI installers (optionally a
Microsoft Store MSI that carries the WebView2 offline installer) and Linux
packages (x64: deb, rpm, AppImage; arm64: deb, rpm). Its `mode` defaults to
`dry-run`; `sign` signs and notarizes macOS with a Developer ID certificate and
signs Windows with Azure Artifact Signing. The secrets are listed at the top of
the workflow. Nothing is released or submitted to a store.

## Before a store submission

The identifier `computer.ci.spellbook` is provisional: reserve the permanent bundle
ID first. Spellbook artwork, the publisher name the installers show (it currently
defaults from the identifier), privacy declarations and store listings are still to
be decided. This shell is not a submitted or store-ready store listing.
