# Who owns what

Each lane owns part of the tree. Edit only your lane's paths. If your slice needs a change in another lane's path, comment on that lane's area ticket instead (it becomes a checklist item there). New packages from the master doc's ARCH-Target and ARCH-Today pages belong to the lane listed here even before they exist.

| Lane | Owns |
| --- | --- |
| **platform** | `package.json`, `package-lock.json`, root configs (`tsconfig.base.json`, `eslint.config.js`, `vitest.config.ts`, `playwright.config.ts`), `.github/`, `scripts/`, `tools/`, `apps/desktop/`, `e2e/` helpers and fixtures (feature specs belong to the feature's lane) |
| **engine** | `packages/core/` (except the drafts files below), `packages/cli/` (except the drafts files below), `packages/vite-plugin/`, `packages/next/`, new `packages/protocol/`, `packages/engine/`, `packages/agents/`, `packages/daemon/`, `packages/overlay/` |
| **editor** | `packages/ui/src/` TypeScript and TSX, except what kit and drafts own; new `packages/editor/` |
| **kit** | every `*.css` file in `packages/ui/src/`, `packages/ui/src/kit/`, `packages/ui/src/assets/`, `brand/`, new `packages/kit/`, the master doc's POL-Motion and POL-Feel pages follow-ups |
| **drafts** | `packages/core/src/{prototypes,proposals,scratch,scratch-images}.ts` and their tests, `packages/cli/src/{prototypes,proposals-api}.ts`, `packages/ui/src/{CanvasScratch,CanvasProposals,scratchModel}.*`, new `packages/ui/src/modes/`, the `inspa/` workspace format |
| **product** (role) | the master doc (only writer; `docs/company.md` › Master doc rules), tickets in every lane |
| **research** (role) | `docs/research/` |
| **ops** (role) | `docs/CHANGELOG.md`, the digest at the top of #1 |
| **audit, tech-lead, security** (roles) | tickets only, no files |

**Kit is paused (founder, 29 Nov).** While the kit lane's scheduled run is off, the editor lane may edit the kit's paths (`*.css` in `packages/ui/src/`, `packages/ui/src/kit/`, `packages/ui/src/assets/`, `packages/kit/`) when an editor feature needs a kit part that is missing or wrong. Follow `packages/kit`'s rules: tokens only, no raw colours, light and dark key for key (`tokens-dark.test.ts`, `tokens-neutral.test.ts`), and `kit-css --check`. Say on the ticket which kit files you changed. This ends when the kit lane runs again.

Dependencies: any lane may add a dependency to a package it owns (`npm install <dep> -w <package>`), which also changes `package-lock.json`. That is the one allowed lockfile edit outside platform. On a lockfile conflict, merge `origin/main` and re-run `npm install`; never hand-edit the lockfile.

Raw-colour allowlist: any lane may lower counts in `scripts/raw-hex.allow.json` by running `node scripts/lint-raw-hex.mjs --update` (it only lowers counts and drops files) and committing the result with its PR. Raising a count or `--update --force` is platform's. On a conflict in that file, merge `origin/main` and re-run `--update`.

Seams (edited only by their owner, one PR at a time): `package.json` and the lockfile (platform), `packages/ui/src/App.tsx` (editor), `packages/core/src/index.ts` (engine).

Founder-only, never edited by agents: `LICENSE`, `CLAUDE.md`, `docs/company.md`, `docs/ownership.md`, `.claude/`, and the master doc's founder pages (Decisions, Directions, Terms, Overview, Main).
