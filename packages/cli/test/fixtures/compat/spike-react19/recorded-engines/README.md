# Stacks recorded per JavaScript engine (#1688)

`../recorded/` holds `_debugStack` strings recorded in Chromium only.
These are the same kind of recording from other engines, for `frameOfStack` (`packages/vite-plugin/src/overlay/runtime-source/react19/stack.ts`) and the React 19 reader.
The format is `../recorded/`'s (`toolchain`, `expected`, `stacks`, `scripts`) plus `engine`.
The folder is separate so that `viteRecordings()` does not pick the files up before the reader handles them.
A file's name starts with its engine (`jsc-`, `chromium-`, `firefox-`):
`engines.test.ts` picks recordings by that prefix, so a new one is checked with the others of its engine.

| File | Engine | What ran |
| --- | --- | --- |
| `jsc-vite8-oxc-data-router.json` | JavaScriptCore | 47 elements of the fixture `scripts/compat/test/fixtures/vite-react19-data-router` (see below) |
| `jsc-react19.3-element-makers.json` | JavaScriptCore | one element each from `jsx`, `jsxs`, `createElement`, `jsxDEV` and `cloneElement` of React 19.3.1 |
| `firefox-vite8-oxc-data-router.json` | Firefox 155 | 14 elements of the same fixture, read in the page (the Inspa editor's app frame, through the proxy) |
| `chromium-vite8-oxc-data-router.json` | Chromium 153 | the same 14 elements, as the baseline |

## How the JavaScriptCore stacks were made

Playwright's WebKit could not be launched where these were recorded (a Linux container without WebKitGTK's system libraries), so they do not come from a browser page.
They come from the JavaScriptCore library inside that same WebKit download (`libjavascriptcoregtk-6.0`, Playwright 1.63, WebKit build 2359), driven through its C API (`JSEvaluateScript`), running:

1. React 19.3.1's own development build, and `react_jsx-dev-runtime.js` exactly as Vite 8.3.8 prebundled it and the Inspa proxy served it (`&inspa-raw`);
2. Inspa's early script (`/__inspa/early.js`) as the proxy served it, then `__INSPA_R19__.wrap(runtime, "vite")` as the proxy's runtime module does;
3. the fixture's modules as the dev server sent them through the proxy (`scripts` in the file), each under its own URL.
   `JSEvaluateScript` runs classic scripts, so each module's `import` statements and hot-update glue were replaced on their own lines (no line of JSX moved) and the code was run in strict mode, as a module is.
   Three modules ran inside a function, and `router.tsx` at the top level of its script, as a module's body does.
4. A stand-in for `react-dom`'s call of a component with the same shape as `callComponent.react_stack_bottom_frame` in react-dom 19.3.1 (a `try`/`finally` around `Component(props, secondArg)`);
   the frames from there down are the stand-in's, not react-dom's.

So the first frames of each stack (React's, the wrapper's, the JSX call site's) are what JavaScriptCore prints for this code;
the frames below them, and the name of a module's top-level frame (`global code` here, `module code` in a page),
are not a page's. They still have to be recorded again in a real WebKit page (the desktop app's window is WKWebView) once WebKit can be launched.
Playwright's WebKit has since run on a Mac (build 2359, #1688's head `36f5aca0`: `vite-react19` both modes and `vite-react19-data-router` zero-config, every expected element exact, edit landed),
but no stack was recorded there:
this file is still the library's.

`expected.where` is the `jsxDEV` source argument of the same call, which is exact on this toolchain (the 14 Chromium and Firefox stamps agree with it).

## What they show

- **The first frame has no name.**
  React assigns its element makers as `exports.jsxDEV = function (...) {}`.
  V8 prints `at exports.jsxDEV (url:196:25)` and Firefox `require_react_jsx_dev_runtime_development</exports.jsxDEV@url:196:30`;
  JavaScriptCore prints `@url:196:30`.
  `frameOfStack` knows React's frame by its name, so it returns null for all 47 stacks, and the reader reports `no-stack`.
  The same holds for `jsx`, `jsxs`, `createElement` and `cloneElement`.
- **A JSX call in tail position has no frame of its own** (`noCallSiteFrame`: 8 of the 47).
  JavaScriptCore makes proper tail calls in strict code, and a module is strict:
  `return jsxDEV("div", ...)` at the end of a component, and `(row) => jsxDEV("li", ...)` in a `.map()`, leave no frame of the function that wrote the JSX.
  The frame after the wrapper is then React's (`react_stack_bottom_frame`), `map@[native code]`, or whoever called the function.
  For such an element the stack cannot give the location at all;
  taking "the next frame in the project" would give a wrong one (`e22`: the `<li>` at `DashboardPage.tsx:15:11` would be placed at the `.map(` call).
- **Where a call-site frame exists it is right** (the other 39):
  its column is the `(` of the call where V8 gives the callee's first character, and `originalPosition` maps all 39 through the modules' own source maps to exactly `expected.where`.
