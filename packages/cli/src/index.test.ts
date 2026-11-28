import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HELP, run } from "./index.js";

async function capture(argv: string[]) {
  let out = "";
  let err = "";
  const code = await run(argv, { out: (t) => (out += t), err: (t) => (err += t) });
  return { code, out, err };
}

describe("inspa CLI", () => {
  it("prints the package version for --version", async () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(await capture(["--version"])).toEqual({ code: 0, out: `${pkg.version}\n`, err: "" });
  });

  it("prints help for --help", async () => {
    expect(await capture(["--help"])).toEqual({ code: 0, out: HELP, err: "" });
    expect(HELP).toMatch(/^ {2}mcp {2,}/m);
  });

  it("fails on unknown options", async () => {
    const r = await capture(["--nope"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("Unknown option: --nope");
  });
});
