import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

/**
 * webpack's ts-loader compiles JSX with TypeScript, and with the `jsx` setting such apps have (`react`, `react-jsx`) an
 * element doesn't say where it is written, so on React 18 and older nothing on the page could be selected. TypeScript can
 * write it (`react-jsxdev`, its setting for development). This preload has ts-loader's TypeScript read the app's config as
 * if it said so; the config and the app's builds stay as they are. An app with its own JSX factory keeps it.
 */
const PRELOAD = `import Module from "node:module";
const load = Module._load;
const tellsWhere = new WeakMap();
Module._load = function (request, parent, ...rest) {
  const ts = load.call(this, request, parent, ...rest);
  if (!/[\\\\/]ts-loader[\\\\/]/.test(parent?.filename ?? "") || typeof ts?.parseJsonConfigFileContent !== "function" || !ts.JsxEmit?.ReactJSXDev) return ts;
  if (!tellsWhere.has(ts)) {
    const value = (...args) => {
      const config = ts.parseJsonConfigFileContent(...args);
      const { jsx, jsxFactory, reactNamespace } = config.options;
      if ((jsx === ts.JsxEmit.React && !jsxFactory && !reactNamespace) || jsx === ts.JsxEmit.ReactJSX) config.options.jsx = ts.JsxEmit.ReactJSXDev;
      return config;
    };
    tellsWhere.set(ts, Object.create(ts, { parseJsonConfigFileContent: { value, enumerable: true } }));
  }
  return tellsWhere.get(ts);
};`;

/** `NODE_OPTIONS` for the dev server of the app in `dir`, or nothing when it has no ts-loader or a React without `jsx-dev-runtime`. An existing NODE_OPTIONS is kept. */
export function tsJsxEnv(dir: string, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  try {
    const file = path.join(path.resolve(dir), "package.json");
    const p = JSON.parse(readFileSync(file, "utf8")) as Record<string, Record<string, string> | undefined>;
    if (!{ ...p.dependencies, ...p.devDependencies }["ts-loader"]) return {};
    createRequire(file).resolve("react/jsx-dev-runtime");
  } catch {
    return {};
  }
  return { NODE_OPTIONS: [env.NODE_OPTIONS?.trim(), `--import=data:text/javascript,${encodeURIComponent(PRELOAD)}`].filter(Boolean).join(" ") };
}
