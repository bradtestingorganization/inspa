<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/inspa-logo-on-dark.svg">
    <img src="brand/inspa-logo.svg" alt="inspa" width="220">
  </picture>
</p>

**Design on the real product.**

inspa is a free, source-available desktop app where your running app is the canvas.
Select anything in your real product, change it directly or through your own AI agent, and hand off a pull request.
No design file in between, and no picture of the product that drifts from the code.

It's made for product designers who already prompt Claude Code, Cursor or v0, and want a real design tool on top of the code instead of a chat box.

Website and docs: [bradtestingorganization.github.io/inspa](https://bradtestingorganization.github.io/inspa/) ([quickstart](https://bradtestingorganization.github.io/inspa/docs/quickstart.html)). They are built from [`site`](site).

## How it works

1. **Open** your running app, or a folder of HTML and CSS. Every route appears as a live frame on the canvas: clickable, with real data, laid out by flow.
2. **Explore.** Sketch on it, describe a change in the omnibar (⌘K), or ask for three options. Options are real branches, shown next to the original.
3. **Decide.** Compare options in the real flow, with real data.
4. **Refine by hand.** Layout, spacing, type, colour, radius and effects write straight to your source: Tailwind classes, CSS Modules or plain CSS. No agent, no wait.
5. **Review** every change the session made: screens, tokens, components, before and after, and the diff.
6. **Hand off** one pull request with screenshots, a summary and the diff. inspa never merges; an engineer does.

Every step is a commit and every edit is one undo, so nothing is lost.

## Your agent, not ours

inspa ships no model and holds no API key.
It is an MCP server, so your coding agent can see and change the canvas, and it drives the agent you already use (Claude Code first) on your own account.
Your code goes nowhere: the only network calls are to your own agent and your own dev server.

```sh
claude mcp add inspa -- inspa mcp
```

Guardrails apply to every agent run: scope (element, component or screen), locked elements, house rules, and "ask first" for big changes.

## What it works with

- React apps on Vite or Next.js, including React Router, Remix and Astro projects on Vite.
- HTML and CSS projects: pages and one stylesheet, no framework, where every `:root` variable is a token.
- Your repo's own tokens and components. inspa reads what the repo already has and writes changes back in the same style.

Besides its own test fixtures, the compatibility harness runs these open-source apps, at least one per framework.
Each is pinned to a commit in [`scripts/compat/real-world.json`](scripts/compat/real-world.json), and none is copied into this repo.
Every night the harness installs and starts each app, opens it on the canvas, checks that it can be edited and that every page shows something (excalidraw is only started).

| App | Framework | Licence |
| --- | --- | --- |
| [excalidraw](https://github.com/excalidraw/excalidraw) | Vite + React | MIT |
| [epic-stack](https://github.com/epicweb-dev/epic-stack) | React Router 7 | MIT |
| [tanstack-start-basic](https://github.com/TanStack/router) (`examples/react/start-basic`) | TanStack Start | MIT |
| [astro-framework-react](https://github.com/withastro/astro) (`examples/framework-react`) | Astro with React islands | MIT |
| [tailwind-nextjs-blog](https://github.com/timlrx/tailwind-nextjs-starter-blog) | Next.js app router | MIT |
| [react-hook-form-docs](https://github.com/react-hook-form/documentation) | Next.js pages router | MIT |
| [tailwind-landing-page](https://github.com/tailwindtoolbox/Landing-Page) | HTML and CSS | MIT |
| [shadcn-admin](https://github.com/satnaing/shadcn-admin) | Vite + React | MIT |
| [forge42-base-stack](https://github.com/forge42dev/base-stack) | React Router 7 | MIT |
| [next-app-router-playground](https://github.com/vercel/next-app-router-playground) | Next.js app router | MIT |
| [patternfly-seed](https://github.com/patternfly/patternfly-react-seed) | webpack + React | MIT |
| [bulletproof-react-vite](https://github.com/alan2207/bulletproof-react) (`apps/react-vite`) | Vite + React | MIT |
| [tailadmin](https://github.com/TailAdmin/free-react-tailwind-admin-dashboard) | Vite + React | MIT |
| [horizon-ui-chakra](https://github.com/horizon-ui/horizon-ui-chakra) | webpack + React | MIT |
| [saas-starter](https://github.com/nextjs/saas-starter) | Next.js app router | MIT |

## Install

There is no release to download yet: for now, [build it from source](#build-from-source).
The desktop app for macOS and Windows will carry everything it needs: nothing to install in your project, no Node or npm on your machine.

Open inspa, pick your project folder, and it starts your dev server and opens the canvas.

## Free and source-available

The desktop app, the canvas, the MCP server and the CLI are free and public under the [Functional Source License](LICENSE) (FSL-1.1-ALv2).
You can use, read, change and run them for any purpose except building a product that competes with inspa, and each release becomes Apache 2.0 two years after it ships.

inspa Cloud is a separate, optional paid service for teams: multiplayer sessions, browser sessions, review links on the real product, voting on options, and hosting for HTML/CSS projects.
It is $16 per editor a month; reviewers, viewers and developers are always free.
Nothing local ever needs it.

## Build from source

Node 22 and npm:

```sh
npm ci
npm run build
npx vitest run           # unit tests
npx playwright test      # end-to-end tests (installs browsers on first run: npx playwright install)
```

Run the editor against the demo app:

```sh
cd examples/ledgerly && node ../../packages/cli/bin/inspa.js
```

The desktop app (Rust and the Tauri CLI 2.12.4: `cargo install tauri-cli --version 2.12.4 --locked`):

```sh
cd apps/desktop/src-tauri && cargo run      # uses the repo's build and the node on PATH
```

## Layout

| Path | What |
| --- | --- |
| `packages/cli` | the local server, launcher, MCP server and agent bridge |
| `packages/ui` | the editor: canvas, inspector, panels |
| `packages/kit` | the inspa design system: tokens, fonts and components |
| `packages/protocol` | the messages and commands between the editor, the overlay and the server, as schemas |
| `packages/core` | code reading and editing, sessions, tokens |
| `packages/vite-plugin`, `packages/next` | click-to-source for Vite and Next.js |
| `apps/desktop` | the desktop app (Tauri) |
| `templates/html-css` | the starter for HTML and CSS projects |
| `examples/ledgerly` | the demo app and end-to-end test target |
| `e2e` | Playwright tests |
| `brand` | the logo files and how to use them |
| `site` | the website and docs, published to GitHub Pages |
| `docs` | the architecture, the motion and polish rules, and who owns what |

## Security

See [SECURITY.md](SECURITY.md) for what inspa can touch, what leaves your machine, and how to report a vulnerability.
