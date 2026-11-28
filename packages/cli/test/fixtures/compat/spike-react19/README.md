# Spike fixture: React 19 element source at runtime (#1421)

This folder is the throwaway fixture behind the runtime-source-react19 decision record.
It measures three ways to find the file, line and column of a DOM element in a React 19 dev build that has no Inspa build plugin:

- the fiber's `_debugStack`: the stack React 19.1+ keeps on every fiber, mapped through the bundler's source map;
- the `jsxDEV` source argument:
  the `{ fileName, lineNumber, columnNumber }` object that JSX transforms still pass to `jsxDEV`, kept by a wrapper;
- the element's `_debugStack`: the same wrapper keeps the element of the latest render and maps its stack.

Nothing here is part of the product, and no test suite runs it.

## Run it

```sh
cd product
npm ci
npm run build -w @inspa/vite-plugin   # the expected locations come from the built stampJsx
node packages/cli/test/fixtures/compat/spike-react19/run.mjs
```

The runner builds one small app per toolchain in a work folder outside the repo (the OS temp folder, or `--work <folder>`).
It runs `npm install` there, starts one dev server at a time, drives it with Playwright's Chromium, prints a table and stops the server.
All eleven toolchains need about 2.1 GB of disk, and about 8 minutes on the M1 CI Mac once the installs are done.
`--only vite8-oxc,next16-turbopack` runs a subset, `--runs 1` loads each page once instead of three times, and `--json <file>` chooses where the full results go.
`--record <folder>` also writes the raw `_debugStack` strings and the scripts and source maps they resolve through, which is how `recorded/` was made.

```sh
node packages/cli/test/fixtures/compat/spike-react19/hmr.mjs   # the hot-update check, same --work and --only
```

## What is in it

| File | What it is |
| --- | --- |
| `shared/Marked.jsx` | 20 marked JSX elements: 13 host elements (`data-mark`) and 7 component usages (`mark`) |
| `shared/Parts.tsx` | components in a TypeScript file, used by `Marked.jsx` |
| `shared/Big.jsx`, `shared/App.jsx` | the cost page: `window.__spikeRender(rows)` renders `rows * 5` host elements in one synchronous render |
| `toolchains.mjs` | the eleven toolchains: versions, config files, dev command |
| `probe.js` | the script injected into the page: the `jsxDEV` wrapper and its webpack and Turbopack hooks, the stack parser, the source-map decoder, and the switch that lifts React's cap on stacks |
| `run.mjs` | the runner and the table |
| `hmr.mjs` | edits the app's copy of `Marked.jsx` while the page is open and checks the located line follows |
| `recorded/` | raw fiber stacks, scripts and source maps from seven toolchains (one is React 19.0, which has no stacks), as input for the unit tests of #1422 |

## How a location is checked

`run.mjs` runs the build plugin's `stampJsx` over `shared/Marked.jsx` and reads the `data-inspa-src` and `data-inspa-usage` values it writes next to each mark.
A mechanism is exact for a mark when it returns the same `src/Marked.jsx:line:column`.
For a component usage the runner starts at the DOM element the component renders (`data-cmark`) and reads the nearest component fiber above it.

Local paths in `recorded/` are replaced by `/spike`.
On Vite the runner stands in for the proxy:
it answers the `react_jsx-dev-runtime.js` module with one that wraps `jsxDEV` (see `measure()` in `run.mjs`).
