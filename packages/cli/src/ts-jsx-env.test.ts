import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
import { tsJsxEnv } from "./ts-jsx-env.js";

const app = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa ts-jsx-")));
afterAll(() => rmSync(app, { recursive: true, force: true }));

const write = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(app, file)), { recursive: true });
  writeFileSync(path.join(app, file), text);
};

it("TypeScript as ts-loader loads it writes where each element is; for anyone else the app's setting stays", () => {
  write("package.json", JSON.stringify({ devDependencies: { "ts-loader": "9" } }));
  expect(tsJsxEnv(app, {})).toEqual({}); // no React here
  write("node_modules/react/package.json", JSON.stringify({ name: "react" }));
  write("node_modules/react/jsx-dev-runtime.js", "");
  const typescript = JSON.stringify(path.join(import.meta.dirname, "../../../node_modules/typescript/lib/typescript.js"));
  const compile = `const ts = require(${typescript});
    const at = (jsx, more) => {
      const { options } = ts.parseJsonConfigFileContent({ compilerOptions: { jsx, ...more } }, { ...ts.sys, readDirectory: () => [] }, __dirname);
      return ts.transpileModule("export const a = <b>hi</b>;", { compilerOptions: options, fileName: "a.tsx" }).outputText.includes("lineNumber: 1");
    };
    module.exports = [at("react"), at("react-jsx"), at("react", { jsxFactory: "h" }), at("preserve")];`;
  write("node_modules/ts-loader/dist/index.js", compile);
  write("own.js", compile);
  const env = { ...process.env, ...tsJsxEnv(app, {}) };
  const out = execFileSync(process.execPath, ["-p", 'JSON.stringify([require("./node_modules/ts-loader/dist/index.js"), require("./own.js")])'], {
    cwd: app,
    env,
  });
  expect(JSON.parse(String(out))).toEqual([
    [true, true, false, false],
    [false, false, false, false],
  ]);
  expect(tsJsxEnv(app, { NODE_OPTIONS: "--no-warnings" }).NODE_OPTIONS).toMatch(/^--no-warnings --import=data:/);
});
