# Who owns what

Each lane owns part of the tree. Edit only your lane's paths. If your slice needs a change in another lane's path, comment on that lane's area ticket instead (it becomes a checklist item there). New packages from `docs/architecture.md` belong to the lane listed here even before they exist.

| Lane | Owns |
| --- | --- |
| **platform** | `package.json`, `package-lock.json`, root configs (`tsconfig.base.json`, `eslint.config.js`, `vitest.config.ts`, `playwright.config.ts`), `.github/`, `scripts/`, `tools/`, `apps/desktop/`, `e2e/` helpers and fixtures (feature specs belong to the feature's lane) |
| **engine** | `packages/core/` (except the drafts files below), `packages/cli/` (except the drafts files below), `packages/vite-plugin/`, `packages/next/`, new `packages/protocol/`, `packages/engine/`, `packages/agents/`, `packages/daemon/`, `packages/overlay/` |
| **editor** | `packages/ui/src/` TypeScript and TSX, except what kit and drafts own; new `packages/editor/` |
| **kit** | every `*.css` file in `packages/ui/src/`, `packages/ui/src/kit/`, `packages/ui/src/assets/`, `brand/`, new `packages/kit/`, `docs/polish.md` follow-ups |
| **drafts** | `packages/core/src/{prototypes,proposals,scratch,scratch-images}.ts` and their tests, `packages/cli/src/{prototypes,proposals-api}.ts`, `packages/ui/src/{CanvasScratch,CanvasProposals,scratchModel}.*`, new `packages/ui/src/modes/`, the `inspa/` workspace format |

Dependencies: any lane may add a dependency to a package it owns (`npm install <dep> -w <package>`), which also changes `package-lock.json`. That is the one allowed lockfile edit outside platform. On a lockfile conflict, merge `origin/main` and re-run `npm install`; never hand-edit the lockfile.

Raw-colour allowlist: any lane may lower counts in `scripts/raw-hex.allow.json` by running `node scripts/lint-raw-hex.mjs --update` (it only lowers counts and drops files) and committing the result with its PR. Raising a count or `--update --force` is platform's. On a conflict in that file, merge `origin/main` and re-run `--update`.

Seams (edited only by their owner, one PR at a time): `package.json` and the lockfile (platform), `packages/ui/src/App.tsx` (editor), `packages/core/src/index.ts` (engine).

Founder-only, never edited by agents: `LICENSE`, `CLAUDE.md`, `docs/architecture.md`, `.claude/`.
