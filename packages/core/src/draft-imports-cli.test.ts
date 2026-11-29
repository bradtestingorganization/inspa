/** `node packages/core/dist/draft-imports-cli.js <root>` (#392): one line per finding, exit 1 on any, 0 clean, 2 usage. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { main, USAGE } from "./draft-imports-cli.js";

let root: string;
let out: string[];
let err: string[];
const io = () => ({ log: (l: string) => out.push(l), error: (l: string) => err.push(l) });

function write(rel: string, text: string): void {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-draft-imports-cli-"));
  out = [];
  err = [];
  write("package.json", JSON.stringify({ name: "app", dependencies: { react: "^19.0.0" } }));
  write("src/components/Button.tsx", "export function Button() { return null; }\n");
  write("src/App.tsx", 'import { Button } from "./components/Button";\nexport const App = Button;\n');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("draft-imports-cli", () => {
  it("exits 0 and prints nothing for a project with no inspa/ folder", () => {
    expect(main([root], io())).toBe(0);
    expect(out).toEqual([]);
    expect(err).toEqual([]);
  });

  it("exits 0 and prints nothing for clean drafts", () => {
    write(
      "inspa/drafts/welcome/A.tsx",
      'import { useState } from "react";\nimport { Button } from "../../../src/components/Button";\nexport default Button;\n',
    );
    expect(main([root], io())).toBe(0);
    expect(out).toEqual([]);
  });

  it("exits 1 and prints each finding on its own line, with file, line, specifier and rule", () => {
    write("inspa/drafts/welcome/A.tsx", 'import { useState } from "react";\nimport pad from "left-pad";\nexport default pad;\n');
    write("src/pages/Home.tsx", 'import W from "../../inspa/drafts/welcome/A";\nexport default W;\n');
    expect(main([root], io())).toBe(1);
    expect(out).toEqual([
      "inspa/drafts/welcome/A.tsx:2 left-pad (draft-imports-outside: a draft imports only what the app could: its own files and declared packages)",
      "src/pages/Home.tsx:1 ../../inspa/drafts/welcome/A (app-imports-draft: the app never imports a draft)",
    ]);
    expect(err).toEqual([]);
  });

  it("takes a root relative to the working folder", () => {
    write("inspa/drafts/welcome/A.tsx", 'import pad from "left-pad";\nexport default pad;\n');
    expect(main([path.relative(process.cwd(), root)], io())).toBe(1);
    expect(out).toHaveLength(1);
  });

  it("exits 2 with the usage when the root is missing, and 2 when it is not a folder", () => {
    expect(main([], io())).toBe(2);
    expect(err).toEqual([USAGE]);
    err = [];
    expect(main([path.join(root, "nope")], io())).toBe(2);
    expect(err[0]).toMatch(/^Not a folder: /);
    err = [];
    expect(main([path.join(root, "package.json")], io())).toBe(2);
    expect(main([root, root], io())).toBe(2);
    expect(out).toEqual([]);
  });

  it("--help prints the usage and exits 0", () => {
    expect(main(["--help"], io())).toBe(0);
    expect(out).toEqual([USAGE]);
  });
});
