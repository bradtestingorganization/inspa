// Playwright projects derived from e2e/*.spec.ts (#544).
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { oneProjectRun, playwrightProjects, specProjects } from "./projects.mjs";

const e2e = fileURLToPath(new URL(".", import.meta.url));

describe("e2e/projects.mjs", () => {
  it("one project per spec file, named after it (overrides aside)", () => {
    const specs = readdirSync(e2e).filter((f) => f.endsWith(".spec.ts")).sort();
    const projects = playwrightProjects({ devPort: 1, prodPort: 2, env: {} });
    expect(projects.map((p) => p.testMatch)).toEqual(specs.map((f) => `**/${f}`));
    const names = projects.map((p) => p.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain("box-model");
  });

  it("a new spec becomes a project with no config edit", () => {
    expect(specProjects(["new-thing.spec.ts", "helpers.ts", "box-model.spec.ts"])).toEqual([
      { name: "box-model", spec: "e2e/box-model.spec.ts", base: "box-model" },
      { name: "new-thing", spec: "e2e/new-thing.spec.ts", base: "new-thing" },
    ]);
  });

  it("dev/prod get their servers' base URLs, full-loop records video only when asked", () => {
    const by = (env) => Object.fromEntries(playwrightProjects({ devPort: 1, prodPort: 2, env }).map((p) => [p.name, p]));
    expect(by({}).dev.use).toEqual({ baseURL: "http://127.0.0.1:1" });
    expect(by({}).prod.use).toEqual({ baseURL: "http://127.0.0.1:2" });
    expect(by({})["full-loop"].use).toEqual({});
    expect(by({ INSPA_E2E_VIDEO: "1" })["full-loop"].use.video.mode).toBe("on");
  });

  it("a run that names no --project shares one project, except specs with their own use (#977)", () => {
    expect(oneProjectRun(["node", "playwright", "test", "--workers=2"])).toBe(true);
    expect(oneProjectRun(["node", "playwright", "test", "--project=edit-loop"])).toBe(false);
    expect(oneProjectRun(["node", "playwright", "test", "--project", "edit-loop"])).toBe(false);
    const all = playwrightProjects({ devPort: 1, prodPort: 2, env: {} });
    const one = playwrightProjects({ devPort: 1, prodPort: 2, env: {}, oneProject: true });
    // perf keeps its own project: it turns trace off so recording does not land in the measured window (#794).
    expect(one.map((p) => p.name)).toEqual(["full-loop", "dev", "perf", "prod", "e2e"]);
    const shared = one.find((p) => p.name === "e2e").testMatch;
    // Every spec still runs exactly once.
    expect([...shared, ...one.filter((p) => p.name !== "e2e").map((p) => p.testMatch)].sort()).toEqual(
      all.map((p) => p.testMatch).sort(),
    );
  });

  it("playwright.config.ts has no hand-written project list", () => {
    const config = readFileSync(new URL("../playwright.config.ts", import.meta.url), "utf8");
    expect(config).not.toMatch(/testMatch:\s*"\*\*\/[a-z0-9-]+\.spec\.ts"/);
  });
});
