/** #737: designer scope — glob matching, config parsing, deterministic refusals, agent revert, handoff section. */
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  assertInDesignerScope,
  designerScopeSection,
  globToRegExp,
  inDesignerScope,
  loadConfig,
  matchesGlob,
  OutOfScopeError,
  runEdit,
  scopeInstructions,
  sessionPrBody,
  setAttrOnDisk,
  type AgentAdapter,
  type EditTask,
} from "./index.js";

describe("matchesGlob", () => {
  it("matches ** across folders and * inside one", () => {
    expect(matchesGlob("src/components/Button.tsx", "src/components/**")).toBe(true);
    expect(matchesGlob("src/components/forms/Input.tsx", "src/components/**")).toBe(true);
    expect(matchesGlob("src/componentsX/Input.tsx", "src/components/**")).toBe(false);
    expect(matchesGlob("src/components/Button.tsx", "src/components/*")).toBe(true);
    expect(matchesGlob("src/components/forms/Input.tsx", "src/components/*")).toBe(false);
    expect(matchesGlob("src/a/b/c.css", "src/**/*.css")).toBe(true);
    expect(matchesGlob("src/c.css", "src/**/*.css")).toBe(true);
    expect(matchesGlob("src/c.tsx", "src/**/*.css")).toBe(false);
    expect(matchesGlob("deep/x/y.test.ts", "**/*.test.ts")).toBe(true);
  });

  it("supports ?, {a,b}, ./ prefixes, Windows slashes and escapes regex characters", () => {
    expect(matchesGlob("src/A1.tsx", "src/A?.tsx")).toBe(true);
    expect(matchesGlob("src/A12.tsx", "src/A?.tsx")).toBe(false);
    expect(matchesGlob("src/styles/a.scss", "src/styles/*.{css,scss}")).toBe(true);
    expect(matchesGlob("src/styles/a.ts", "src/styles/*.{css,scss}")).toBe(false);
    expect(matchesGlob("./src/x.tsx", "src/*.tsx")).toBe(true);
    expect(matchesGlob("src\\x.tsx", "./src/*.tsx")).toBe(true);
    expect(matchesGlob("src/a+b.tsx", "src/a+b.tsx")).toBe(true);
    expect(matchesGlob("src/aab.tsx", "src/a+b.tsx")).toBe(false);
    expect(globToRegExp("src/(x).tsx").test("src/(x).tsx")).toBe(true);
  });

  it("treats a plain folder as everything under it", () => {
    expect(matchesGlob("src/styles/a.css", "src/styles")).toBe(true);
    expect(matchesGlob("src/styles/a.css", "src/styles/")).toBe(true);
    expect(matchesGlob("src/styles.css", "src/styles")).toBe(false);
    expect(matchesGlob("src/Button.tsx", "src/Button.tsx")).toBe(true); // or that one file
  });
});

describe("inDesignerScope", () => {
  const scope = { allow: ["src/components/**", "src/styles/**"], deny: ["src/components/legacy/**"] };
  it("allows matches of allow that no deny matches", () => {
    expect(inDesignerScope(scope, "src/components/Button.tsx")).toBe(true);
    expect(inDesignerScope(scope, "src/styles/tokens.css")).toBe(true);
    expect(inDesignerScope(scope, "src/components/legacy/Old.tsx")).toBe(false);
    expect(inDesignerScope(scope, "src/api/billing.ts")).toBe(false);
  });
  it("without allow, everything not denied; without a scope, everything", () => {
    expect(inDesignerScope({ deny: ["src/api/**"] }, "src/App.tsx")).toBe(true);
    expect(inDesignerScope({ deny: ["src/api/**"] }, "src/api/x.ts")).toBe(false);
    expect(inDesignerScope(undefined, "anything.ts")).toBe(true);
  });
  it("always allows Inspa's own .inspa/ files and the drafts in inspa/drafts/ (#28)", () => {
    expect(inDesignerScope(scope, ".inspa/sessions/x.json")).toBe(true);
    expect(inDesignerScope(scope, "inspa/drafts/new-page/A.tsx")).toBe(true);
    expect(inDesignerScope(scope, "inspa/drafts/stat-card-dense/StatCardDense.tsx")).toBe(true);
    expect(inDesignerScope({ deny: ["inspa/**"] }, "inspa/drafts/new-page/A.tsx")).toBe(true);
    // The rest of the design workspace is not a draft.
    expect(inDesignerScope(scope, "inspa/rules.md")).toBe(false);
  });
});

describe("designerScope in inspa.config.json", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "inspa-scope-cfg-"));
  });
  afterEach(() => rm(root, { recursive: true, force: true }));
  const config = (v: unknown) => writeFile(join(root, "inspa.config.json"), JSON.stringify(v));

  it("parses allow and deny", async () => {
    await config({ designerScope: { allow: [" src/components/** "], deny: ["src/x/**"] } });
    expect(loadConfig(root).designerScope).toEqual({ allow: ["src/components/**"], deny: ["src/x/**"] });
  });
  it("rejects a malformed scope with a clear message", async () => {
    await config({ designerScope: ["src/**"] });
    expect(() => loadConfig(root)).toThrow(/"designerScope" must be an object/);
    await config({ designerScope: { allow: "src/**" } });
    expect(() => loadConfig(root)).toThrow(/"allow" must be an array of glob strings/);
    await config({ designerScope: { allowed: ["src/**"] } });
    expect(() => loadConfig(root)).toThrow(/unknown key "allowed"/);
  });

  it("assertInDesignerScope throws OutOfScopeError naming the files and the scope", async () => {
    await config({ designerScope: { allow: ["src/components/**"] } });
    expect(() => assertInDesignerScope(root, ["src/components/A.tsx", join(root, "src/components/B.tsx")])).not.toThrow();
    const err = (() => {
      try {
        assertInDesignerScope(root, ["src/api/pay.ts", join(root, "src/components/A.tsx")]);
      } catch (e) {
        return e;
      }
    })() as OutOfScopeError;
    expect(err).toBeInstanceOf(OutOfScopeError);
    expect(err.reason).toBe("out-of-scope");
    expect(err.files).toEqual(["src/api/pay.ts"]);
    expect(err.message).toBe(
      `src/api/pay.ts is outside the designer scope set in inspa.config.json (allow src/components/**). Ask an engineer to make this change, or to widen "designerScope".`,
    );
  });

  it("blocks a deterministic edit outside the scope and leaves the file untouched", async () => {
    const code = `export function Toolbar() {\n  return <button type="button" />;\n}\n`;
    await mkdir(join(root, "src", "pages"), { recursive: true });
    await writeFile(join(root, "src", "pages", "Toolbar.tsx"), code);
    await config({ designerScope: { allow: ["src/components/**"] } });
    const err = await setAttrOnDisk(root, { target: "src/pages/Toolbar.tsx:2:10", name: "aria-label", value: "Go" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OutOfScopeError);
    expect((err as Error).message).toContain("src/pages/Toolbar.tsx is outside the designer scope");
    expect(await readFile(join(root, "src", "pages", "Toolbar.tsx"), "utf8")).toBe(code);
    // Widen the scope: the same edit goes through.
    await config({ designerScope: { allow: ["src/**"] } });
    await setAttrOnDisk(root, { target: "src/pages/Toolbar.tsx:2:10", name: "aria-label", value: "Go" });
    expect(await readFile(join(root, "src", "pages", "Toolbar.tsx"), "utf8")).toContain(`aria-label="Go"`);
  });
});

describe("agent edits under a designer scope (revert path)", () => {
  const FIXTURE = fileURLToPath(new URL("../test/fixtures/basic", import.meta.url));
  let dir: string;
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString();

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "inspa-scope-edit-"));
    await cp(FIXTURE, dir, { recursive: true });
    await writeFile(join(dir, "inspa.config.json"), JSON.stringify({ designerScope: { allow: ["src/**"], deny: ["src/Button.tsx"] } }));
    git("init", "-q");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  /** Writes one file in scope and three outside it (a tracked file, a dirty one and a new one). */
  class WanderingAgent implements AgentAdapter {
    readonly name = "wandering";
    prompt = "";
    async run(task: EditTask) {
      this.prompt = task.prompt;
      const app = join(dir, "src/App.tsx");
      // Synchronously: the landing guard watches the selected file, and an async writeFile's truncate and write
      // can land > SETTLE_MS apart under load, so the guard read the empty file as a text of its own and took the
      // agent's change for someone else's (files: [], #322). That race is the guard's, tracked on #365; this test
      // is about the scope revert, so its silent agent writes the file in one tick.
      writeFileSync(app, (await readFile(app, "utf8")).replace("<section", `<section data-x="1"`));
      await writeFile(join(dir, "src/Button.tsx"), "// rewritten by the agent\n");
      await writeFile(join(dir, "package.json"), "{}\n");
      await mkdir(join(dir, "server"), { recursive: true });
      await writeFile(join(dir, "server/billing.ts"), "export const x = 1;\n");
      return { changedFiles: [], summary: "Done." };
    }
  }

  it("tells the agent the scope, reverts out-of-scope changes and reports them in the step", async () => {
    const buttonBefore = await readFile(join(dir, "src/Button.tsx"), "utf8");
    // package.json is already dirty before the edit: it goes back to that dirty content, not HEAD.
    await writeFile(join(dir, "package.json"), `{ "name": "dirty" }\n`);
    const agent = new WanderingAgent();
    const job = runEdit({ root: dir, selection: { src: "src/App.tsx:7:7", component: "App" }, prompt: "make it pop", agent });
    const done = await job.result;
    expect(agent.prompt).toContain("make it pop");
    expect(agent.prompt).toContain(scopeInstructions({ allow: ["src/**"], deny: ["src/Button.tsx"] }));
    expect(done.type).toBe("done");
    if (done.type !== "done") return;
    expect(done.files).toEqual(["src/App.tsx"]);
    expect(done.outOfScope).toEqual({ reverted: ["package.json", "server/billing.ts", "src/Button.tsx"], kept: [] });
    expect(done.summary).toBe("Done.\n\nReverted 3 changes outside the designer scope: package.json, server/billing.ts, src/Button.tsx.");
    expect(await readFile(join(dir, "src/App.tsx"), "utf8")).toContain(`data-x="1"`);
    expect(await readFile(join(dir, "src/Button.tsx"), "utf8")).toBe(buttonBefore);
    expect(await readFile(join(dir, "package.json"), "utf8")).toBe(`{ "name": "dirty" }\n`);
    expect(existsSync(join(dir, "server/billing.ts"))).toBe(false);
  });

  it("leaves edits alone when there is no scope", async () => {
    await rm(join(dir, "inspa.config.json"));
    const agent = new WanderingAgent();
    const done = await runEdit({ root: dir, selection: { src: "src/App.tsx:7:7" }, prompt: "go", agent }).result;
    expect(agent.prompt).toBe("go");
    expect(done.type === "done" && done.outOfScope).toBeUndefined();
    expect(done.files).toContain("src/Button.tsx");
  });
});

describe("handoff PR body", () => {
  it("lists the scope and confirms no out-of-scope files changed", () => {
    const scope = { allow: ["src/components/**"], deny: ["src/components/legacy/**"] };
    const md = designerScopeSection(scope, ["src/components/A.tsx", "src/components/B.tsx", "src/components/A.tsx"]).join("\n");
    expect(md).toContain("## Designer scope");
    expect(md).toContain("Allowed: `src/components/**`");
    expect(md).toContain("Denied: `src/components/legacy/**`");
    expect(md).toContain("Confirmed: all 2 changed files are inside the scope; no out-of-scope files changed.");
    expect(designerScopeSection(scope, ["src/api/x.ts"]).join("\n")).toContain("**Outside the scope:** `src/api/x.ts`");
    expect(designerScopeSection(undefined, ["x"])).toEqual([]);
  });

  it("goes into the session PR body when the project has a scope", () => {
    const base = {
      name: "S",
      steps: [{ n: 1, kind: "prompt", text: "Bigger", files: ["src/components/A.tsx"] }],
      excluded: [],
      shots: [],
      branch: "inspa/s",
      screenshots: [],
      screenshotsSkipped: "none",
      designCheck: { error: "n/a" },
    } as unknown as Parameters<typeof sessionPrBody>[0];
    expect(sessionPrBody(base)).not.toContain("## Designer scope");
    const body = sessionPrBody({ ...base, designerScope: { allow: ["src/components/**"] } });
    expect(body).toContain("## Designer scope");
    expect(body).toContain("Confirmed: all 1 changed file is inside the scope");
  });
});
