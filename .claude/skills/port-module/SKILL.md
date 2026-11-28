---
name: port-module
description: Move or split an inspa module into its target package from docs/architecture.md, tests first, with no behaviour change. Use for any ticket that says port, move, split or extract.
---

# Port a module

The code was imported from inplace at dc533b1 and already lives in this repo. "Porting" means moving it to its target package and shape from `docs/architecture.md`. `../inplace` (read-only) is there to compare history and intent, not to copy from again.

**PR 1: the move (this ticket, unless it says otherwise)**
1. List the files and their tests (`*.test.ts` next to them, specs in `e2e/` that cover them).
2. Create the target package if it doesn't exist: `packages/<name>/package.json` (`"name": "@inspa/<name>"`, `"type": "module"`, `"private": true`, build and typecheck scripts like `packages/core`), `tsconfig.json` extending `../../tsconfig.base.json`. The root `package.json` workspaces already include `packages/*`; regenerate the lockfile with `npm install` only if the ticket is platform's, otherwise ask on the platform ticket.
3. `git mv` the files and their tests together. Keep the public API: re-export from the old entry point so callers keep working, with a `// moved to @inspa/<name>` comment.
4. Fix imports. No deep imports into another package's `src/`.
5. Delete any legacy shim you meet (`legacy-names`, `legacy-env`, old folder names) and update its callers.
6. Build, lint, typecheck, run the moved tests and `npx vitest related` for the callers. Everything is green with no test changed except import paths.

**PR 2: the change** (a separate ticket): change the code toward the target design, against the same tests plus new ones.
