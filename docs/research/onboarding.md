# Research: first-run onboarding in under 5 minutes

Queue question: "First-run onboarding: from install to the first accepted design change in under 5 minutes; what blocks a new user today on Next, Vite and plain React apps."

Research only. No source was changed. All refs are to `main` as of 11 Dec 2026 (after #1347 was filed). The master doc pages read were C02 Home, C10 Connections, E14 System (SY-3, SY-6), Decisions, ARCH-Today, AG-Runtime, PM-Roadmap, PM-Specs-DX and PM-Audit.

**Short answer:** the fastest first accepted change doesn't need an agent. Decisions says "lead with direct edits on the live app; the agent is the helper". A direct inspector edit already lands in source as a session step, with undo, and with no agent and no accept step (§1.5). So the 5-minute goal is mostly a **launcher and detection** problem, plus a **find-the-agent** problem for the second change. Today a new desktop user hits these blockers:

1. The desktop launcher rejects every app without a `vite.config` or a `next.config` (CRA, webpack, Vite with no config file), although the CLI opens them all.
2. Every hint says `npx inspa`, but no package is published.
3. The desktop bundle strips the Claude and Codex executables, and nothing finds or fetches one.
4. The sign-in line in the composer is garbled.
5. Next 16 (Turbopack by default) has no rows in the support matrix.

Fix those five, add a sample project and one first-edit hint, and put a time-to-first-change budget in e2e.

---

## 1. What exists today

### 1.1 The path a new user takes
- **Install.** README › Install: download the desktop app, pick a project folder, and it starts the dev server and opens the canvas. The Tauri shell spawns `inspa desktop --json --no-open` (`apps/desktop/src-tauri/src/launcher.rs:188-215`).
- **Launcher home** (`packages/ui/src/launcher/screens/*`, ordered by `order`):
  - open-pull (1)
  - running apps (5)
  - **Open a project** (10, `open-folder/index.tsx:33-40`, an EmptyState: "Choose the folder of a React app")
  - GitHub (15), recents (20), change app (22)
  - **new-project starters** (30: kit, shell, blank, html)
- **Open pipeline** (`packages/ui/src/launcher/open-project.ts`): choose app → git → install → env → dev server. Then a project session starts with `inspa --port 0 --no-open --url <dev>` (`packages/cli/src/launcher/session.ts:109-113`), with a 120 s start timeout (`session.ts:294`).
- **The canvas opens** on the app through the zero-config proxy, which injects the overlay (`packages/cli/src/app-proxy.ts`). Source is read from React fibers (`packages/overlay/src/runtime-source/`). ARCH-Today makes this the default path. The Vite and Next plugins are an optional precise mode (`inspa init`).

### 1.2 Detection: two answers to "can inspa open this?"
- **The CLI** uses `detectProject` (`packages/cli/src/detect/project.ts:208-360`). It knows vite, next, react-router, remix, astro, cra and webpack, plus the package manager, the dev script and the port. Anything else is `unknown`, with a what/why/fix message (`attach/connect.ts:135-148`).
- **The desktop launcher** uses `checkProjectFolder` (`packages/cli/src/launcher/session.ts:138-149`), which calls `detectFramework` (`packages/cli/src/devserver.ts:46-50`). That function returns only `"vite"` (a vite.config file) or `"next"` (a next.config file, or a `next` dependency). Every other folder gets a 422: "doesn't look like an app Inspa can open: it has no vite.config or next.config file, and no index.html". The same gate is used by `recents.ts` and `routes/devserver.ts`.
- **The support matrix** (`packages/cli/src/doctor-support.ts`) lists CRA and webpack as zero-config `supported`.

So the launcher, the primary install path, refuses setups the CLI and the matrix support.

### 1.3 Per stack

| Stack | What works | What blocks a new user |
| --- | --- | --- |
| **Vite + React** | Launcher accepts it (vite.config). Zero-config on React 18 and 19.1+. Fixtures `e2e/fixtures/react18-app`, `react19-app`, `react-router-app`. | React 19.0 is zero-config `unsupported` (`doctor-support.ts:42,46,52`: "React 19.0 does not record where an element was written"). A fresh app pinned to 19.0 opens, but every click finds no source, and the only fix is `inspa init`. A Vite app with no `vite.config` file (it is optional in Vite) is rejected by the launcher. |
| **Next.js** | Launcher accepts it (next.config file or `next` dependency). Pages Router on webpack is `supported` zero-config. App Router on webpack is `partial`: Server Components can't be selected. | Next 16 makes Turbopack the default for `next dev` ([Next 16 upgrade guide](https://nextjs.org/docs/app/guides/upgrading/version-16)). Detection knows this (`detect/project.ts:336-337`), but the matrix has **no turbopack rows**. The variant names exist (`doctor-support.ts:120-121`) with no rows, so every fresh `create-next-app` reports "untested". Every Next start also prints `NEXT_PREVIEW_NOTE` (`packages/cli/src/index.ts:341-342,384`: "until #600 lands"; #600 on this board is an unrelated closed CI ticket, so it is an inplace-era ref). `inspa init` says Next "needs" the integration (`init.ts:12-13`), which contradicts the zero-config default. SR-9 #1347 already adds Next fixtures for screens. |
| **Plain React (CRA, webpack, no bundler config)** | The CLI detects CRA and webpack and opens them zero-config through the proxy. `proxy-webpack-hmr.spec.ts` covers HMR. | **The desktop launcher rejects them** (§1.2). CRA has been deprecated for new apps since Feb 2025 ([react.dev](https://react.dev/blog/2025/02/14/sunsetting-create-react-app)), but existing CRA and webpack apps are exactly the "open your app" users C02 promises. There is no CRA or webpack fixture in `e2e/fixtures/`. |

### 1.4 Every stack: install, CLI and agent
- **Nothing is on npm.** Every package is `"private": true` (`packages/{cli,core,agents,ui,editor,kit,data}/package.json:4`). Even so:
  - 32 non-test strings in `packages/cli/src` tell users to run `npx inspa …`.
  - `init-agent.ts` writes `{command:"npx",args:["inspa","mcp"]}` into `.mcp.json`.
  - `init-plan.ts:48` waits "once the plugin is on npm (#34)". #34 here is an unrelated closed ticket, so this is an inplace ref.
  - C10 Connections and the README show `claude mcp add inspa -- inspa mcp`, which needs an `inspa` on PATH. Neither npm nor the desktop app provides one.
- **Stale paths.** `packages/cli/bin/inspa.js:18` and `src/index.ts:387` say "Run `npm run build` in product/ first", but there is no `product/` in this repo.
- **The agent binary.** `apps/desktop/scripts/bundle-runtime.mjs:11-13,393` installs with `--omit=optional`, which leaves out the Claude Code and Codex executables (713 MB). Its comment says "the app finds or fetches an agent when it is first used (ADR, Agents)". I found **no find or fetch code**. `packages/agents/src/claude.ts` calls the SDK's `query` with no `pathToClaudeCodeExecutable`. So the first prompt in a desktop build most likely fails with `not-installed`. Its hint says "Reinstall Inspa (`npm ci` in the Inspa folder)" (`packages/agents/src/errors.ts:20`), which is meaningless to a desktop user. I didn't run a signed desktop build to confirm the failure, so this is inferred from the bundle script and the adapter.
- **Sign-in.**
  - Detection is from files and env only: `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, Bedrock/Vertex, `~/.claude/.credentials.json`, `~/.claude.json` (`packages/core/src/doctor/index.ts:287-322`).
  - The composer's no-agent row renders `` `Not signed in. Run ${signInFix}, then try again.` `` (`packages/editor/src/composer/Composer.tsx:1202`). But `signInFix` is already a full sentence (`signInHint("claude")`, `errors.ts:21`). The user reads "Not signed in. Run Sign in to Claude Code: run `claude` and type /login …, then try again., then try again."
  - The e2e stub uses `"claude login"` (`e2e/editor-composer-core.spec.ts:69,131`), so the test never sees the real string.
  - There are three different sign-in instructions: core doctor, `errors.ts`, and the e2e stub.
  - C10 draws "No CLI? Sign in to Claude · Sign in" in Settings › Agents. Today the composer's "Sign in to Claude" button only opens Settings › Connections, and there is no in-app sign-in.
- **The launcher never checks the agent.** The user finds out at the first prompt.

### 1.5 The first change
- **Direct edit.** Inspector → `POST /api/style-edit` (`packages/cli/src/style-edit-api.ts`). Typed words like "bigger" become a token change with no agent (`packages/ui/src/directWrite.ts`). Each edit is written to source at once as a session step, with undo, and the check pass follows. There is **no accept step** unless the project's `.inspa/controls.json` asks for approval. So "first accepted change" today means "first change that lands and survives a reload".
- **Prompt.** composer → `POST /api/edit` → `runEdit`, which lands the same way. ×3 options are "accepted" by a Pick.

### 1.6 Onboarding UI, demo and measurement
- **No sample project in the launcher.** `examples/ledgerly` is used only for e2e and build-from-source. C02 draws a Home with Ledgerly in it.
- **No first-edit hint on the canvas.** There is no tour (good) and no hint (a gap).
- **No time-to-first-change measurement.**
  - `e2e/startup-perf.spec.ts` with `startup-budget.json` stops at "overlay ready" (boot 2.5 s, dev 2.1 s, listen 2.3 s, ui 1 s, overlay 3 s).
  - SY-6 budgets "first frame after opening Ledgerly" at 1.5 s and "daemon start" at under 1 s, but nothing budgets launch to first landed edit.
- **Every e2e runs `INSPA_AGENT=fake`** (`e2e/inspa-process.ts:86`, `e2e/launcher-helpers.ts:115`). That is right for CI, but it means real agent detection, install and sign-in are untested end to end, and no spec opens CRA or webpack through the launcher.

---

## 2. What the tools users compare us to do

| Tool | First run | Lesson for inspa |
| --- | --- | --- |
| **Builder.io Projects / Fusion** | `npx "@builder.io/dev-tools@latest" launch` in the repo root → confirm install → authorize in browser → Visual Editor opens. `--serverUrl` attaches to a running server, `--app` opens the desktop app. React, Vue, Svelte, Angular. ([docs](https://www.builder.io/c/docs/projects-local-repo)) | One command from the repo root, attach-or-start. inspa's CLI already does this, but it isn't installable. |
| **stagewise** | `npx stagewise` in the app root. It proxies the dev server on :3100 and injects a toolbar; `-a <port>` or `-- <dev command>` to wrap. The older path was a package plus a framework adapter. ([CLI announcement](https://stagewise.io/news/introducing-the-stagewise-cli)) | They moved from "install our package into your app" to a proxy with no config, which is the same move ARCH-Today made. The proxy has to be the default in the launcher too. |
| **Onlook** | Started as an Electron app that ran `npx onlook setup` and then opened localhost. It moved to the web, with import through GitHub. Next.js + Tailwind only. ([blog](https://onlook.com/blog/installing-onlook), [repo](https://github.com/onlook-dev/onlook)) | Narrow stack support was the main complaint. inspa's matrix is broader, but only if the launcher uses it. |
| **v0, Lovable, Bolt** | Start from a prompt in the browser: the first visible result arrives in under a minute, with no install. | The "From a prompt" and "Blank draft" starts on C02 are our answer for people with no app. A **sample app** is the answer for people who want to see the live-app canvas before pointing it at their own code. |
| **Cursor, Claude Code** | You install the agent and sign in once. Every tool that drives them asks for that sign-in up front, or finds an existing one. | Find the user's existing `claude` before asking for anything. |

The pattern across them: the first visible result comes **before** any account or agent step, and attach-or-start runs from the folder with no config edits.

---

## 3. Options

**A. Launcher as the CLI's front end (recommended).** The launcher's gate becomes `detectProject` plus the CLI's own `unknown` message, so the desktop and the CLI accept exactly the same apps. When detection fails, offer "Enter the URL your app runs on" (the CLI's `--url`). This is small, and it removes the biggest blocker.

**B. Make `inspa init` mandatory.** Write the Vite or Next plugin into every project on open. This is rejected: it contradicts ARCH-Today (the proxy is the default), it edits the user's config before they've seen value, and it still wouldn't cover CRA.

**C. Make sign-in step one.** Gate the canvas on a connected agent, as Builder gates on authorization. This is rejected: Decisions puts direct edits first, and it adds 1–3 minutes before any value.

**Agent: find, then fetch, then sign in.**
- **(i) Find.** Look for `claude` (and `codex`) on PATH and in the usual install places. Pass it as the SDK's `pathToClaudeCodeExecutable`. Most target users already have it: Decisions says "65% already use Claude Code".
- **(ii) Fetch.** If nothing is found, a one-click "Get Claude Code" downloads the official build into the app's data folder, with a progress bar. This is the fetch half of the existing ADR.
- **(iii) Sign in.** If the agent isn't signed in, use C10's "Sign in" button, which runs the agent's own login flow in a terminal-less window. Otherwise accept an API key, which is stored by the agent rather than by inspa.

inspa never holds OAuth tokens itself (see Risks).

**CLI on PATH (needs a founder call).** Two choices:
- Publish to npm, so `npx inspa` and `.mcp.json` work as written.
- Have the desktop app offer "Install the `inspa` command", like VS Code's `code` shim, which makes `claude mcp add inspa -- inspa mcp` (C10) true.

Publishing ties to the still-open public repo address (Decisions › Still open). I recommend the desktop shim now and npm when the repo address is decided. Product should label this `needs-human`.

---

## 4. Recommendation

The target, as one sentence for PM-Roadmap: **a new desktop user on a Vite, Next or existing React app lands a direct edit in under 5 minutes with no config edits and no agent, and lands a prompt edit in under 7 minutes if they already have Claude Code.**

Order:
1. **Launcher accepts what the CLI accepts** (T1). This unblocks plain React and config-less Vite.
2. **Next 16 / Turbopack and React 19.0 are honest** (T2): matrix rows, fixtures, and no stale preview note.
3. **Find or fetch the agent; one sign-in instruction** (T3, T4).
4. **Try it on a sample, and one first-edit hint** (T5). The first value comes in 30 seconds even before their own app is installed.
5. **Measure it** (T6): a time-to-first-change e2e per stack, through the launcher, with a budget.
6. **Terminal hygiene** (T7): no `npx inspa`, `product/` or inplace ticket refs in user-facing text; one install line that works.

---

## 5. Risks

- **Agent SDK authentication policy has moved twice this year.**
  - Anthropic's developer docs say products built on the Agent SDK should use API keys, and that subscription OAuth is for Anthropic's own apps ([legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)).
  - The Help Center says the announced change to third-party SDK usage was paused on 15 June 2026, and that such usage "still draw[s] from your subscription limits". On 7 Oct 2026 API credits were added that apply only with a linked Console key ([help center](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)).
  - So inspa should drive the **user's own installed Claude Code** with its own login, or the user's API key. It should never mint, store or proxy OAuth tokens. Re-check before any copy promises "use your Claude plan".
- **Fetching a 300+ MB agent on first use** is slow on poor networks. Show the size and progress, allow cancel, and keep direct edits working meanwhile. Signing and notarization of a fetched binary is the vendor's; inspa only verifies the vendor's checksum.
- **Widening the launcher gate** lets in apps that detect but then fail to start (monorepos, odd scripts). The CLI's what/why/fix failure path (`attach/failure.ts`) already covers these, so the launcher must show that text, not a generic 422.
- **React 19.0 can't be fixed zero-config.** The best we can do is say so on open and offer `inspa init` with its diff.
- **A sample project in the desktop bundle** adds size (Ledgerly plus `node_modules`). Serve a prebuilt copy, or install on first use, and keep within the 280 MiB bundle budget (`bundle-runtime.mjs`).

---

## 6. Proposed tickets

Lanes follow `docs/ownership.md`. Every ticket's e2e runs with `INSPA_AGENT=fake`, except where it says a stub on PATH.

### T1. Launcher opens every app the CLI can open (engine, P1)
`checkProjectFolder` uses `detectProject` instead of `detectFramework`, and the same change applies in `recents.ts` and `routes/devserver.ts`. An `unknown` project shows the CLI's what/why/fix text and offers "Enter the URL it runs on".

Acceptance:
- A CRA folder, a webpack folder and a Vite folder with no `vite.config` each open from the launcher to the canvas.
- An unknown folder shows the CLI's message, and entering a running URL opens it.
- A unit test pins `checkProjectFolder` to the same verdict as `detectProject` for every detected framework.
- e2e (`launcher-open-*.spec.ts` style) on new CRA and webpack fixtures. The fixtures are platform's: comment on a platform ticket, or ride SR-9 #1347.
- The open-folder copy says "the folder of your web app", not "a React app" (editor, `packages/ui/src/launcher/`; a one-line follow-up there).

### T2. Next 16 and React 19.0 told straight (engine, P2; fixtures platform via #1347)
Acceptance:
- Add `pages-turbopack` and `app-turbopack` rows to the support matrix, each with a fixture and an honest status after running it.
- `doctor` on a fresh `create-next-app@16` reports a verdict, not "untested".
- `NEXT_PREVIEW_NOTE` and `NEXT_NEEDS_INTEGRATION` are derived from the matrix row, so there is no fixed "until #600" text.
- A React 19.0 project shows one sentence on open: "React 19.0 doesn't record where elements are written; upgrade to 19.1, or let inspa add its plugin", with a button that opens the `inspa init` diff.

### T3. Find or fetch the agent (engine, P1; desktop bundling platform)
`@inspa/agents` resolves the Claude Code executable: PATH and the usual install folders first, then a fetched copy in the app's data folder. It passes the result as `pathToClaudeCodeExecutable`. Codex works the same way.

Acceptance:
- With a stub `claude` on PATH, the desktop runtime uses it. The e2e uses a stub binary, not the real agent.
- With none, `GET /api/setup` says `not-installed` with an action, and "Get Claude Code" downloads with progress and cancel, then verifies the checksum.
- The `not-installed` hint never says `npm ci` in the desktop build.
- Direct edits keep working throughout.
- Platform: `bundle-runtime.mjs`'s comment and ADR reference point at the new code.

### T4. One sign-in instruction, shown right (editor P1 for the composer; engine for the hint)
Acceptance:
- The composer renders the agent's hint verbatim, with no "Run … then try again." wrapper.
- One source for the text (`signInHint`). Core doctor and the e2e stubs import it instead of copying it.
- `editor-composer-core.spec.ts` asserts the real string.
- The "Sign in to Claude" button opens Settings › Agents at C10's "Sign in" row, which runs the agent's own login, or takes an API key that the agent stores.
- "Check again" picks up a new sign-in without a reload.
- Polish evidence for the no-agent row in both themes.

### T5. Try it on a sample, and one first-edit hint (editor P2; sample bundling platform)
Acceptance:
- The launcher home has "Try it on a sample app", which opens Ledgerly (prebuilt, no install step) in under 10 s on the CI runner.
- On a project's first open, one dismissible hint on the canvas: "Click anything in your app, then change it in the inspector." It goes away after the first landed edit and never comes back for that project.
- No tour, no modal.
- e2e: sample opens → click → inspector edit → the source file changed → hint gone.
- Polish evidence (POL-Feel).

### T6. Time to first change, measured (platform for the harness; each stack's lane owns its row)
A new e2e, `first-change.spec.ts`, runs launcher → open → first direct edit landed, on the Vite, Next 16 and CRA/webpack fixtures. It records each phase and fails over a budget in `first-change-budget.json`, in the style of `startup-budget.json`: median + 25%.

Acceptance:
- Green on all three stacks.
- The budget's total is under 60 s of machine time per stack on the CI runner. The other four minutes of the 5 are the human's.
- The spec is listed in PM-Audit's gate list.

### T7. Terminal and MCP setup lines that work (engine P2; needs-human for the npm question)
Acceptance:
- No user-facing string says `product/`, `npx inspa` (until published), or an inplace ticket number (#34, #600).
- The desktop app offers "Install the `inspa` command" (a shim on PATH) in Settings › Connections. After that, `claude mcp add inspa -- inspa mcp` from C10 works, and `.mcp.json` written by `init-agent.ts` uses the shim's path.
- Product: label `needs-human` on whether to publish to npm now. The recommendation is to wait for the public repo address and use the shim until then.

---

## Sources
- Builder.io, connect a local repo: https://www.builder.io/c/docs/projects-local-repo
- stagewise CLI: https://stagewise.io/news/introducing-the-stagewise-cli
- Onlook: https://onlook.com/blog/installing-onlook, https://github.com/onlook-dev/onlook
- React, sunsetting Create React App: https://react.dev/blog/2025/02/14/sunsetting-create-react-app
- Next.js 16 upgrade (Turbopack default): https://nextjs.org/docs/app/guides/upgrading/version-16
- Agent SDK with a Claude plan: https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan
- Claude Code legal and compliance (auth): https://code.claude.com/docs/en/legal-and-compliance
