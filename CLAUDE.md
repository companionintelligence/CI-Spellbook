# CLAUDE.md — CI-Spellbook

> **This repository is public and licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE.md). Copyright LifeScope INC, DBA Companion Intelligence.**

## Platform role

**CI-Spellbook** sits in the **Client** layer of the Companion Intelligence platform.

Architecture: `CI-Engineering/architecture/architecture.md`
Roadmap: `CI-Engineering/architecture/roadmap.md`
Issues: <https://github.com/companionintelligence/CI-Engineering/issues>

## What this repo does

Vite + React card-driven markdown explorer — a front-end for browsing and interacting with CI knowledge cards.

## Stack

- Vite + React
- Playwright (e2e), Vitest (units)
- npm

## Key commands

```bash
# Install dependencies
npm install

# Start development server / service
npm run dev

# Run tests
npm run test:unit   # vitest units
npm test            # Playwright smoke

# Build for production
npm run build
```

## Error reporting

Opt-out Sentry: on by default once a DSN is baked in, off via `CI_TELEMETRY=off`
/ `CI_LOCAL_ONLY=true`. A DSN-less build has the SDK tree-shaken out entirely.
Do not change the module-scope `const DSN = import.meta.env.VITE_SENTRY_DSN` in
`src/lib/telemetry.js` — `npm run assert:no-sentry-without-dsn` (and CI) will
fail if you do. See `docs/operations/error-reporting.md`.

## Package manager

**npm** — use exclusively; do not mix with npm/yarn/pnpm/bun unless the repo explicitly requires it.

## Deno

As of the `deno-migration/ci-spellbook` branch/PR, the same app also runs
under Deno: `deno.json` mirrors the npm scripts as `deno task`s (`dev`,
`build`, `test:unit`, `test`, `check`, ...) using Deno's npm compat against
the same `package.json` — no source fork, no rewritten imports. This is part
of an org-wide Node-to-Deno migration initiative and is still under review;
npm stays the primary, documented path above until that lands. See the
README's "Deno" section for commands and known gaps (in particular,
`deno task test` / Playwright's e2e suite does not run under Deno yet — a
Deno `node:module.register()` compat gap, not an app bug).

## Cross-repo connections

- Reads data from CI-Server
- Dev server at http://localhost:5500 (see vite.config.js)
- Deployed to Cloudflare Pages on main (GitHub Actions)

## Testing

Playwright runs against the dev server via webServer config. First run on a new machine: `npx playwright install`.

## Multi-agent safety

Multiple AI agents work these repos in parallel. Never use `git reset --hard`, `git clean -f`, or any destructive git command without explicit confirmation from the user.

## License and visibility

This repository is public and licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE.md). Copyright LifeScope INC, DBA Companion Intelligence.
