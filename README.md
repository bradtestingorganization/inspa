# Inspa

Design in your running app.
Open your React project in Inspa, click any element on a live canvas of every screen, and describe the change:
your own coding agent edits the real code, with your real components and design tokens, and the app reloads in place.
Try options side by side as real branches, then hand the result to engineers as a pull request with before/after screenshots.

Website and docs: [inspa.app](https://inspa.app) ([quickstart](https://inspa.app/docs/quickstart.html)).

## Install

Download the app for macOS or Windows from the [Releases](../../releases) page.
It carries everything it needs: nothing to install in your project, no Node or npm on your machine.

Open Inspa, pick your project folder, and it starts your dev server and opens the canvas.
You can also open the same editor in a browser tab from the app.

## What it works with

- React apps built with Vite or Next.js.
- Your own coding agent (Claude Code first) on your own account.
  Inspa holds no API key and sends your code nowhere.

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
cd examples/invoices && node ../../packages/cli/bin/inspa.js
```

The desktop app (Rust and the Tauri CLI 2.12.4: `cargo install tauri-cli --version 2.12.4 --locked`):

```sh
cd apps/desktop/src-tauri && cargo run      # uses the repo's build and the node on PATH
```

## Layout

| Path | What |
| --- | --- |
| `packages/cli` | the local server, launcher and agent bridge |
| `packages/ui` | the editor (canvas, inspector, design system) |
| `packages/core` | code reading and editing, sessions, tokens |
| `packages/vite-plugin`, `packages/next` | click-to-source for Vite and Next.js |
| `apps/desktop` | the desktop app (Tauri) |
| `examples/invoices` | the demo app and end-to-end test target |
| `e2e` | Playwright tests |

## Security

See [SECURITY.md](SECURITY.md) for how to report a vulnerability.
