// A fresh React 19 development build per call (#1422 tests), loaded from the repo's own
// node_modules the way a page loads it: react-dom looks for the DevTools hook once, while it
// loads, so `hook` has to be given here. It is passed as the free variable
// `__REACT_DEVTOOLS_GLOBAL_HOOK__` of each module, so nothing is left on the shared test window.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import vm from "node:vm";

const require = createRequire(import.meta.url);
/** The folder of an installed package (its `exports` do not list the cjs files, its package.json is listed). */
const folder = (name) => dirname(require.resolve(`${name}/package.json`));
const FILES = {
  react: ["react", "cjs/react.development.js"],
  "react-dom": ["react-dom", "cjs/react-dom.development.js"],
  "react-dom/client": ["react-dom", "cjs/react-dom-client.development.js"],
  "react/jsx-dev-runtime": ["react", "cjs/react-jsx-dev-runtime.development.js"],
  scheduler: ["scheduler", "cjs/scheduler.development.js"],
};

/**
 * @param {unknown} [hook] the page's `__REACT_DEVTOOLS_GLOBAL_HOOK__` (undefined: none)
 * @returns {{ React: any, ReactDOM: any, client: any, runtime: any }} `runtime` is the `react/jsx-dev-runtime` exports object
 */
export function loadReact19(hook) {
  const cache = new Map();
  const load = (name) => {
    if (cache.has(name)) return cache.get(name).exports;
    const file = FILES[name];
    if (!file) throw new Error(`test/react19.mjs: unexpected require("${name}")`);
    const path = join(folder(file[0]), file[1]);
    const module = { exports: {} };
    cache.set(name, module);
    const fn = vm.runInThisContext(`(function (require, module, exports, __REACT_DEVTOOLS_GLOBAL_HOOK__) {${readFileSync(path, "utf8")}\n})`, { filename: path });
    fn(load, module, module.exports, hook);
    return module.exports;
  };
  return { React: load("react"), ReactDOM: load("react-dom"), client: load("react-dom/client"), runtime: load("react/jsx-dev-runtime") };
}
