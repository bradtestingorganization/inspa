// The packed app (slim-app.mjs). The whole pack is checked where it is built: bundle-runtime.mjs starts it outside the repo.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain .mjs script, no declarations
import { ENTRIES, KEPT, loadTypeScriptLate } from "../scripts/slim-app.mjs";

const PACKAGES = fileURLToPath(new URL("../../../packages/", import.meta.url));

describe("slim-app.mjs", () => {
  it("loads TypeScript at its first use, not when the module loads", () => {
    const code = loadTypeScriptLate(
      ['const ts = __require("typescript");', "export const parse = (x) => new ts.Thing(ts.isNode(x), { ts: 1 }.ts, x.ts);"].join("\n"),
    );
    const loads: string[] = [];
    const ts = {
      isNode: (x: unknown) => x === 1,
      Thing: class {
        constructor(...args: unknown[]) {
          Object.assign(this, { args });
        }
      },
    };
    const parse = new Function("__require", `${code.replace("export ", "")}; return parse;`)((name: string) => (loads.push(name), ts));
    expect(loads).toEqual([]);
    expect(parse({ ts: 2 }).args).toEqual([false, 1, 2]);
    parse(1);
    expect(loads).toEqual(["typescript"]);
  });

  it("stops at a use it can't load late, and leaves other modules alone", () => {
    expect(() => loadTypeScriptLate('const ts = __require("typescript");\nexport const all = { ts };')).toThrow(/can't be loaded late/);
    expect(loadTypeScriptLate("const ts = 1;")).toBe("const ts = 1;");
  });

  it("names inspa files that exist", () => {
    for (const file of [...ENTRIES, ...KEPT] as string[]) {
      const ours = /^(?:@inspa\/([^/]+)|inspa)\/dist\/(.+)$/.exec(file);
      if (!ours || /^(?:overlay|kit|sw\.bundle\.js)$/.test(ours[2]!)) continue;
      const src = join(PACKAGES, ours[1] ?? "cli", "src", ours[2]!.replace(/js$/, "ts"));
      expect(existsSync(src), file).toBe(true);
    }
  });
});
