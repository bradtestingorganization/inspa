# @inspa/next

Copyright (c) 2026 Bradley Huang.
All rights reserved.
Proprietary and confidential.
Use is governed by the licence in [LICENSE](LICENSE).

Stamps every JSX element in a Next.js app with its source location (`data-inspa-src="app/page.tsx:5:5"`) and loads the Inspa overlay in development, so a click in the app maps back to code and reaches the Inspa UI.
Same attributes and overlay as [`@inspa/vite-plugin`](../vite-plugin/README.md).

## Setup

1. Stamp source locations:

```js
// next.config.mjs
import withInspa from "@inspa/next";
export default withInspa({ /* your existing Next config */ });
```

Or run `npx inspa init` in the app folder to make that edit, and the one in step 2, for you (the [CLI reference](https://inspa.app/docs/cli.html) docs page).
CommonJS configs: `const { withInspa } = require("@inspa/next")` (Node 20.19+).

Function configs work too: `export default withInspa((phase, ctx) => ({ ... }))`.

2. Load the overlay, once, in your root layout or custom App:

```tsx
// app/layout.tsx (App Router)
import { InspaScript } from "@inspa/next/client";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <InspaScript />
      </body>
    </html>
  );
}
```

```tsx
// pages/_app.tsx (Pages Router)
import type { AppProps } from "next/app";
import { InspaScript } from "@inspa/next/client";

export default function App({ Component, pageProps }: AppProps) {
  return (
    <>
      <Component {...pageProps} />
      <InspaScript />
    </>
  );
}
```

An app that uses both routers puts it in both files; it loads once per page either way.
On Next >= 15.3 you can skip the component and call it from `instrumentation-client.ts` instead:

```ts
// instrumentation-client.ts
import { loadInspaOverlay } from "@inspa/next/client";
loadInspaOverlay();
```

`npx inspa init` makes both edits (the config and the layout or custom App) from the file's syntax tree, shows them as one diff and asks first (the [CLI reference](https://inspa.app/docs/cli.html) docs page).

### Installing

`npm i -D inspa @inspa/next` once 0.2.0 is published.
It depends on `@inspa/vite-plugin` for the transform and the overlay;
that package's `vite` peer dependency is optional, so nothing asks for Vite in a Next.js app.

Until the package is on npm, `inspa init` run from a checkout prints the install that works for the app's bundler:

- **webpack** (`next dev` on Next 14 and 15): `npm install -D <checkout>/packages/next`, which links the folder into `node_modules`.
  `@inspa/next/client` imports nothing from `react`, so the link cannot bring a second copy of React into the page.
- **Turbopack** (`--turbopack`, `--turbo`, or Next 16):
  Turbopack does not follow a link that points outside the project (`Module not found: Can't resolve '@inspa/next/client'`), so `init` prints two commands instead:
  `npm pack <checkout>/packages/vite-plugin <checkout>/packages/next`, then `npm install -D ./inspa-vite-plugin-0.0.0.tgz ./inspa-next-0.0.0.tgz`.
  The packed copies are real folders in `node_modules`. pnpm, yarn and bun resolve `@inspa/next`'s own dependency from the registry, so there `init` also names the override to add to `package.json` first.

`node scripts/compat/follow-init.mjs <fixture> [--bundler turbopack]` runs exactly what `init` prints against a Next fixture and measures the result (the [Testing and CI](https://inspa.app/docs/testing.html) docs page).

### Why a client component

`<InspaScript />` is a `"use client"` component that renders nothing.
After hydration, in development only, it dynamically imports `@inspa/vite-plugin/overlay` (the same hover/select overlay the Vite plugin injects) and installs it once.
It is the default because it works on every Next version we support (14+), in both routers and with webpack and Turbopack;
`instrumentation-client.ts` only exists from 15.3, so it is offered as an alternative rather than the default.
A `<Script>` tag would need the overlay served as a static file, which Next has no dev hook for.

In production `process.env.NODE_ENV` is inlined as `"production"`, so the import is dead code:
`next build` output contains no overlay module (only the few-hundred-byte inert component).
`withInspa` also publishes the project root to the overlay in dev (`process.env.INSPA_ROOT` → `window.__INSPA__.root`, as the Vite plugin does).

## What it does

- **Development, and preview builds.**
  With an object config it is on when `NODE_ENV !== "production"` (`next dev`);
  with a function config, when the phase is `phase-development-server`.
  Force it with `withInspa(config, { dev: true })`.
  `next build` output is untouched, except in **preview mode**, which is opt-in only:
  `INSPA_PREVIEW=1`, or `withInspa(config, { preview: true })`.
  Hosts' preview builds (Vercel, Netlify, Render) no longer turn it on:
  Inspa no longer hosts or reads whole app previews (the [No project hosting](https://inspa.app/docs/no-project-hosting.html) docs page).
  Then the production build is stamped too, `<InspaScript />` loads the overlay, and `next build` prints one `[inspa] Preview mode on: …` line (never `next start` or `next dev`):
  why it is on, what the build ships to anyone who can open its URL, and the setting that turns it off.
  The `preview` option is read first, then `INSPA_PREVIEW`:
  `preview: false` turns it off anywhere, and `INSPA_PREVIEW=0` does too unless the config says `preview: true`.
  A preview build carries project-relative paths with line and column, and component names, never the absolute project root (`INSPA_ROOT` is dev-only) and no source text;
  the overlay adds about 170 KB (55 KB gzipped).
  `withInspa` always defines `process.env.INSPA_PREVIEW_BUILD` for client code (`"1"` or `"0"`), so a normal production build drops the overlay import entirely.
  What a preview build exposes: the [Security and data](https://inspa.app/docs/security.html) docs page.
- **Which files.**
  Project `.jsx`/`.tsx` files, plus `.js`/`.mjs` files that contain JSX (Next allows JSX in plain `.js`, as in `create-next-app --js` and most Pages Router apps), never anything under `node_modules`.
  App Router (`app/`, `src/app/`) and Pages Router (`pages/`, `src/pages/`, `pages/_app.js`) layouts are all covered;
  the recorded path keeps `src/`.
  A `.js`/`.mjs` file with no JSX is returned byte-identical with its source map (a cheap text check skips parsing when there is no `<tag` or `<>` at all),
  and a file that does not parse is passed through untouched so Next's compiler shows its usual syntax error.
- **webpack** (`next dev --webpack`):
  pushes a `enforce: "pre"` rule for `.jsx`/`.tsx`/`.js`/`.mjs` outside `node_modules` running `@inspa/next/loader`, after calling your own `webpack` function if you have one.
- **Turbopack** (`next dev`, the default since Next 16): adds `turbopack.rules` for `*.tsx` / `*.jsx` / `*.js` / `*.mjs` with the same loader.
  The new rules carry no `as` (from Next 15.3, renaming a `.tsx` file "as `*.tsx`" makes Turbopack look for `file.tsx.tsx`, which fails the build with "Module not found");
  on Next 14 – 15.2 the new `*.tsx` / `*.jsx` rules do carry it, because that Turbopack otherwise parses the loader's output as plain JavaScript;
  the loader passes `.js`/`.mjs` files without JSX, including dependencies, through untouched.
  Your existing rules are kept;
  if you already have a plain rule for one of those globs, the loader is appended to its `loaders` (so it still runs first, on the original source).
  Conditional rule arrays are left alone.
  Next 14 – 15.2 read `experimental.turbo` instead and report `turbopack` as an unrecognized key, so `withInspa` reads the installed `next` version to pick the key:
  on those versions it writes no `turbopack` key, and writes `experimental.turbo.rules` only when Turbopack is running (`next dev --turbo`), so a webpack run prints no config warning.
  A Turbopack key your own config already has is merged into on any version.
  If the version cannot be found (an unusual install), pass it: `withInspa(config, { nextVersion: "14.2.35" })`.
- Paths are relative to the Next project root with POSIX slashes; line and column are 1-based.
  The loader returns a source map.
- Server components are fine:
  the stamps are plain string props on host elements, so they render into the RSC payload and HTML like any attribute.

Options (`withInspa`'s second argument):
`stampComposites` (default `true`, adds `data-inspa-usage` on `<Button>` call sites), `root` (default: the Next project root), `dev`,
`preview` (default: `INSPA_PREVIEW`, else off), `nextVersion` (default: the installed `next`).

`<InspaScript dev={true|false} root="..." />` and `loadInspaOverlay({ dev, root })` override the defaults.

Verified against Next 14.2.35 (Pages Router on React 18), 15.5.29 (Pages and App Router) and 16.0.1 (App Router), each with webpack and Turbopack, installed from the packed tarball:
the page renders stamped with no error and the overlay loads;
on webpack, 14.2.35 and 15.5.29 also select 20 of 20 elements and apply an edit through Inspa (the compat fixtures).
`@inspa/next/client` is built to `dist/overlay-client.js`, not `dist/client.js`:
Next 14 takes any path containing `next/dist/client` for its own runtime and compiled that file to CommonJS, which threw `exports is not defined` in the browser.

Verified against Next 16.0.1 (`next dev --webpack`, `next dev --turbopack`, App Router and Pages Router (including a Pages Router app written in `.js`): clicking an element posts `inspa:select` with its `src` to the parent frame; `next build` producing no stamps and no overlay).

Not yet: a Next example app (follow-up ticket under #30).

## Test

```sh
cd product && npm ci && npm run build && npx vitest run packages/next
```
