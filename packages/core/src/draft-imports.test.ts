/** The draft import boundary (#135): the app never imports a draft; a draft imports only what the app could. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkDraftImports, resolveDraftImport } from "./draft-imports.js";

let root: string;

function write(rel: string, text: string): void {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** A small app: a declared React dependency, a Button in src/, and a draft that uses it. */
function app(): void {
  write("package.json", JSON.stringify({ name: "app", dependencies: { react: "^19.0.0" }, devDependencies: { "@types/react": "^19.0.0" } }));
  write("src/components/Button.tsx", "export function Button() { return null; }\n");
  write("src/tokens.css", ":root { --space-4: 16px; }\n");
  write("src/App.tsx", 'import { Button } from "./components/Button";\nexport const App = Button;\n');
  write("inspa/drafts/welcome/A.tsx", 'import { Button } from "../../../src/components/Button";\nexport default Button;\n');
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-draft-imports-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("checkDraftImports", () => {
  it("finds nothing, and writes nothing, in a project with no inspa/ folder", () => {
    write("package.json", "{}");
    write("src/App.tsx", 'import x from "../inspa/drafts/welcome/A";\nimport y from "left-pad";\n');
    expect(checkDraftImports(root)).toEqual([]);
    expect(existsSync(path.join(root, "inspa"))).toBe(false);
    expect(existsSync(path.join(root, ".inspa"))).toBe(false);
    expect(readdirSync(root).sort()).toEqual(["package.json", "src"]);
  });

  it("passes a draft that imports the app's own components and tokens", () => {
    app();
    write(
      "inspa/drafts/welcome/B.tsx",
      'import "../../../src/tokens.css";\nimport { Button } from "../../../src/components/Button";\nimport { useState } from "react";\nimport type { FC } from "@types/react";\nexport default Button;\n',
    );
    expect(checkDraftImports(root)).toEqual([]);
  });

  it("flags the app importing a draft (one finding, with file and line)", () => {
    app();
    write(
      "src/pages/Home.tsx",
      'import { Button } from "../components/Button";\nimport Welcome from "../../inspa/drafts/welcome/A";\nexport default Welcome;\n',
    );
    expect(checkDraftImports(root)).toEqual([{ file: "src/pages/Home.tsx", line: 2, specifier: "../../inspa/drafts/welcome/A", rule: "app-imports-draft" }]);
  });

  it("flags a draft importing a package the app does not declare (one finding)", () => {
    app();
    write("inspa/drafts/welcome/C.tsx", 'import { useState } from "react";\nimport pad from "left-pad";\nimport fs from "node:fs";\nexport default pad;\n');
    expect(checkDraftImports(root)).toEqual([{ file: "inspa/drafts/welcome/C.tsx", line: 2, specifier: "left-pad", rule: "draft-imports-outside" }]);
  });

  it("flags a draft importing from .inspa/ (one finding)", () => {
    app();
    write(".inspa/x.ts", "export const x = 1;\n");
    write("inspa/drafts/welcome/C.tsx", 'import { useState } from "react";\nimport { x } from "../../.inspa/x";\nexport default x;\n');
    expect(checkDraftImports(root)).toEqual([{ file: "inspa/drafts/welcome/C.tsx", line: 2, specifier: "../../.inspa/x", rule: "draft-imports-outside" }]);
  });

  it("flags any path through a .inspa/ folder, the project root's included", () => {
    app();
    write(".inspa/x.ts", "export const x = 1;\n");
    write("inspa/drafts/welcome/D.tsx", 'export { x } from "../../../.inspa/x";\n');
    expect(checkDraftImports(root)).toEqual([{ file: "inspa/drafts/welcome/D.tsx", line: 1, specifier: "../../../.inspa/x", rule: "draft-imports-outside" }]);
  });

  it("flags a draft importing a path that leaves the project root", () => {
    app();
    write("inspa/drafts/welcome/C.tsx", 'const secret = await import("../../../../outside/secret");\nexport default secret;\n');
    expect(checkDraftImports(root)).toEqual([
      { file: "inspa/drafts/welcome/C.tsx", line: 1, specifier: "../../../../outside/secret", rule: "draft-imports-outside" },
    ]);
  });

  it("allows a draft to import another draft and files of its own draft", () => {
    app();
    write("inspa/drafts/stat-card-dense/StatCardDense.tsx", "export function StatCardDense() { return null; }\n");
    write("inspa/drafts/welcome/parts.tsx", "export const Hero = () => null;\n");
    write(
      "inspa/drafts/welcome/B.tsx",
      'import { StatCardDense } from "../stat-card-dense/StatCardDense";\nimport { Hero } from "./parts";\nexport default [StatCardDense, Hero];\n',
    );
    expect(checkDraftImports(root)).toEqual([]);
  });

  it("follows tsconfig paths aliases in both directions", () => {
    app();
    write("tsconfig.json", JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@/*": ["src/*"], "@drafts/*": ["inspa/drafts/*"] } } }));
    write("src/pages/Home.tsx", 'import Welcome from "@drafts/welcome/A";\nexport default Welcome;\n');
    write("inspa/drafts/welcome/B.tsx", 'import { Button } from "@/components/Button";\nimport { App } from "src/App";\nexport default [Button, App];\n');
    expect(checkDraftImports(root)).toEqual([{ file: "src/pages/Home.tsx", line: 1, specifier: "@drafts/welcome/A", rule: "app-imports-draft" }]);
  });

  it("skips node_modules, dist, .inspa and git-ignored build output", () => {
    app();
    const bad = 'import x from "../inspa/drafts/welcome/A";\nexport default x;\n';
    write("node_modules/pkg/index.js", 'import x from "../../inspa/drafts/welcome/A";\n');
    write("dist/index.js", bad);
    write(".inspa/worktrees/v1/index.ts", 'import x from "../../../inspa/drafts/welcome/A";\n');
    write("generated/index.js", bad);
    write(".gitignore", "generated/\n");
    git("init", "-q");
    write("src/Uncommitted.tsx", 'import x from "../inspa/drafts/welcome/A";\nexport default x;\n');
    expect(checkDraftImports(root)).toEqual([{ file: "src/Uncommitted.tsx", line: 1, specifier: "../inspa/drafts/welcome/A", rule: "app-imports-draft" }]);
  });
});

describe("checkDraftImports with { draft } (#392: the on-write check)", () => {
  beforeEach(() => {
    app();
    write("inspa/drafts/welcome/B.tsx", 'import pad from "left-pad";\nexport default pad;\n');
    write("inspa/drafts/pricing/A.tsx", 'import chalk from "chalk";\nexport default chalk;\n');
    write("src/pages/Home.tsx", 'import W from "../../inspa/drafts/welcome/A";\nimport P from "../../inspa/drafts/pricing/A";\nexport default [W, P];\n');
  });

  it("keeps only that draft's own files and the app's imports into its folder", () => {
    expect(checkDraftImports(root, { draft: "welcome" })).toEqual([
      { file: "inspa/drafts/welcome/B.tsx", line: 1, specifier: "left-pad", rule: "draft-imports-outside" },
      { file: "src/pages/Home.tsx", line: 1, specifier: "../../inspa/drafts/welcome/A", rule: "app-imports-draft" },
    ]);
    expect(checkDraftImports(root, { draft: "pricing" })).toEqual([
      { file: "inspa/drafts/pricing/A.tsx", line: 1, specifier: "chalk", rule: "draft-imports-outside" },
      { file: "src/pages/Home.tsx", line: 2, specifier: "../../inspa/drafts/pricing/A", rule: "app-imports-draft" },
    ]);
    // Unfiltered, it is both drafts' findings.
    expect(checkDraftImports(root)).toHaveLength(4);
  });

  it("a draft with no findings, or a name that isn't a draft name, finds nothing", () => {
    expect(checkDraftImports(root, { draft: "missing" })).toEqual([]);
    expect(checkDraftImports(root, { draft: "../.." })).toEqual([]);
    expect(checkDraftImports(root, { draft: "" })).toEqual([]);
  });
});

function git(...args: string[]): void {
  execFileSync("git", args, { cwd: root, stdio: "ignore" });
}

describe("resolveDraftImport", () => {
  it("follows package.json's own `#` names, through conditions, and leaves one that names a package", () => {
    app();
    const imports = {
      "#components/*": "./src/components/*.tsx",
      "#tokens": { types: "./none.d.ts", default: "./src/tokens.css" },
      "#icon": "some-icons",
    };
    write("package.json", JSON.stringify({ name: "app", imports }));
    expect(resolveDraftImport(root, "#components/Button", root)).toBe(path.join(root, "src/components/Button.tsx"));
    expect(resolveDraftImport(root, "#tokens", root)).toBe(path.join(root, "src/tokens.css"));
    expect(resolveDraftImport(root, "#icon", root)).toBeUndefined();
    write("inspa/drafts/welcome/A.tsx", 'import { Button } from "#components/Button";\nexport default Button;\n');
    expect(checkDraftImports(root)).toEqual([]);
  });
});
