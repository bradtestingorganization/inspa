import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Linter } from "eslint";
import tseslint from "typescript-eslint";
import { describe, expect, it } from "vitest";
import config from "../eslint.config.js";
import inspa, { deepSourceImport, packageFolder, ROOT, workspaceParents, workspaces } from "./eslint-boundaries.mjs";

const RULE = "inspa/package-boundaries";

function lint(file, code, allow = []) {
  const linter = new Linter({ configType: "flat", cwd: ROOT });
  const messages = linter.verify(
    code,
    [
      {
        files: ["**/*.ts", "**/*.mjs"],
        languageOptions: { parser: tseslint.parser, ecmaVersion: 2022, sourceType: "module" },
        plugins: { inspa },
        rules: { [RULE]: ["error", { allow }] },
      },
    ],
    { filename: join(ROOT, file) },
  );
  const fatal = messages.filter((m) => m.fatal);
  if (fatal.length) throw new Error(fatal.map((m) => m.message).join("\n"));
  return messages.map((m) => m.message);
}

describe("package boundaries lint (#5)", () => {
  it("reads the workspace folders from the root package.json", () => {
    expect(workspaceParents()).toEqual(expect.arrayContaining(["packages", "apps", "examples"]));
    const folders = workspaces();
    expect(folders.get("packages/core")).toBe("@inspa/core");
    expect(folders.get("packages/cli")).toBe("inspa");
  });

  it("finds the package folder of a path", () => {
    const parents = ["packages", "apps", "examples"];
    expect(packageFolder("packages/core/src/index.ts", parents)).toBe("packages/core");
    expect(packageFolder("apps/desktop/src-tauri/x.rs", parents)).toBe("apps/desktop");
    expect(packageFolder("e2e/a.spec.ts", parents)).toBe("");
    expect(packageFolder("vitest.config.ts", parents)).toBe("");
    expect(packageFolder("../elsewhere/x.ts", parents)).toBe("");
  });

  it("spots bare imports into a package's source", () => {
    const names = new Set(["@inspa/core", "inspa", "invoices"]);
    expect(deepSourceImport("@inspa/core/src/edit/index.js", names)).toBe("@inspa/core");
    expect(deepSourceImport("@inspa/protocol/src", names)).toBe("@inspa/protocol");
    expect(deepSourceImport("inspa/src/proxy/index.js", names)).toBe("inspa");
    expect(deepSourceImport("@inspa/core", names)).toBeNull();
    expect(deepSourceImport("@inspa/core/guardrails", names)).toBeNull();
    expect(deepSourceImport("@inspa/core/srcmaps", names)).toBeNull();
    expect(deepSourceImport("react/src/x", names)).toBeNull();
  });

  it("fails relative imports that leave the package, in every form", () => {
    const into = "../../vite-plugin/src/transform.js";
    const file = "packages/cli/src/a.ts";
    for (const code of [
      `import { x } from "${into}";`,
      `import "${into}";`,
      `import type { X } from "${into}";`,
      `export * from "${into}";`,
      `export { x } from "${into}";`,
      `await import("${into}");`,
      `await import(\`${into}\`);`,
      `require("${into}");`,
      `vi.mock("${into}", () => ({}));`,
      `await vi.importActual("${into}");`,
      `type T = typeof import("${into}");`,
      `import x = require("${into}");`,
    ]) {
      const msgs = lint(file, code);
      expect(msgs, code).toHaveLength(1);
      expect(msgs[0]).toContain("crosses from packages/cli into packages/vite-plugin");
      expect(msgs[0]).toContain("`@inspa/vite-plugin`");
    }
  });

  it("fails root files (e2e, scripts) reaching into a package, and names folders without a package.json", () => {
    expect(lint("e2e/a.spec.ts", `import { startProxy } from "../packages/cli/src/proxy/index";`)[0]).toContain(
      "crosses from the repo root into packages/cli",
    );
    expect(lint("scripts/a.mjs", `import "../apps/nothing-here/src/main.js";`)[0]).toContain(
      "into apps/nothing-here",
    );
  });

  it("fails deep bare imports", () => {
    expect(lint("packages/ui/src/a.ts", `import { x } from "@inspa/core/src/edit/index.js";`)[0]).toContain(
      "reaches into the source of @inspa/core",
    );
    expect(lint("e2e/a.spec.ts", `import "inspa/src/proxy/index.js";`)).toHaveLength(1);
  });

  it("allows public entry points, imports inside a package, root-to-root imports and plain strings", () => {
    const ok = [
      `import { x } from "@inspa/core";`,
      `import { y } from "@inspa/core/guardrails";`,
      `import { z } from "./local.js";`,
      `import { w } from "../proxy/index.js";`,
      `import { v } from "../test/helpers.js";`,
      `const s = "import x from '../../vite-plugin/src/transform.js'";`,
      `const t = \`\${dir}/../../core/src/a.ts\`;`,
      `foo.mock("../../core/src/a.js");`,
    ];
    for (const code of ok) expect(lint("packages/cli/src/a.ts", code), code).toEqual([]);
    expect(lint("e2e/a.spec.ts", `import { h } from "./helpers/app";`)).toEqual([]);
    expect(lint("e2e/a.spec.ts", `import { h } from "../scripts/edit-timings.mjs";`)).toEqual([]);
  });

  it("allow-lists one exact import in one file, not the file", () => {
    const allow = [{ file: "packages/cli/src/a.ts", import: "../../core/src/a.js" }];
    expect(lint("packages/cli/src/a.ts", `import "../../core/src/a.js";`, allow)).toEqual([]);
    expect(lint("packages/cli/src/a.ts", `import "../../core/src/b.js";`, allow)).toHaveLength(1);
    expect(lint("packages/cli/src/other.ts", `import "../../core/src/a.js";`, allow)).toHaveLength(1);
  });

  it("every allow-list entry in eslint.config.js is still a real import (the list only shrinks)", () => {
    const entry = config.find((c) => c.rules?.[RULE]);
    expect(entry, "eslint.config.js turns the rule on").toBeTruthy();
    const allow = entry.rules[RULE][1].allow;
    expect(allow.length).toBeGreaterThan(0);
    const stale = allow.filter(({ file, import: spec }) => {
      const abs = join(ROOT, file);
      if (!existsSync(abs)) return true;
      const src = readFileSync(abs, "utf8");
      return ![`"${spec}"`, `'${spec}'`, `\`${spec}\``].some((q) => src.includes(q));
    });
    expect(stale, "remove these entries from BOUNDARY_ALLOW in eslint.config.js").toEqual([]);
  });
});
