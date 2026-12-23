/**
 * #1715: a project with no .gitignore whose dev server keeps writing (Next 16 appends to
 * `.next/dev/logs/next-development.log`). That output is never part of a run's files, so the prompt lands, and a run
 * held for another reason can be allowed: the log moving on is not a conflict.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { holdRun, landHeldRun, listHeldRuns, runEdit, writeAgentControls, type AgentAdapter } from "../index.js";

const FIXTURE = fileURLToPath(new URL("../../test/fixtures/basic", import.meta.url));
const LOG = ".next/dev/logs/next-development.log";

let dir = "";
let devServer: ReturnType<typeof setInterval> | undefined;
let lines = 0;
const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString().trim();
const selection = { src: "src/App.tsx:12:9", component: "App" };
/** What the dev server writes on every request: a log line, a cache file and a bundle. */
const tick = () => {
  lines++;
  appendFileSync(path.join(dir, LOG), `[${lines}] GET / 200\n`);
  writeFileSync(path.join(dir, ".next/cache/fetch-cache.json"), JSON.stringify({ lines }));
  writeFileSync(path.join(dir, "dist/index.js"), `// build ${lines}\n`);
};
/** An agent that writes `files` (root-relative); the dev server logs while it works. */
const writer = (files: Record<string, string>): AgentAdapter => ({
  name: "writer",
  run: async () => {
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      writeFileSync(path.join(dir, f), text);
      tick();
    }
    return { changedFiles: Object.keys(files), summary: `wrote ${Object.keys(files).length}` };
  },
});
const six = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`src/gen/F${i}.tsx`, `export const F${i} = ${i};\n`]));

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-dev-output-"));
  cpSync(FIXTURE, dir, { recursive: true });
  // No .gitignore at all: the dev server's output is untracked and not ignored.
  expect(existsSync(path.join(dir, ".gitignore"))).toBe(false);
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
  mkdirSync(path.join(dir, ".next/dev/logs"), { recursive: true });
  mkdirSync(path.join(dir, ".next/cache"), { recursive: true });
  mkdirSync(path.join(dir, "dist"), { recursive: true });
  lines = 0;
  tick();
  devServer = setInterval(tick, 5);
});
afterEach(() => {
  clearInterval(devServer);
  rmSync(dir, { recursive: true, force: true });
});

describe("dev-server output is not part of a run (#1715)", () => {
  it("a small prompt lands with no approval while the dev server keeps logging", async () => {
    const app = readFileSync(path.join(dir, "src/App.tsx"), "utf8");
    const done = await runEdit({
      root: dir,
      selection,
      prompt: "title",
      agent: writer({ "src/App.tsx": app.replace("<h1>Invoices", "<h1>Bills") }),
      askFirst: {},
    }).result;
    expect(done.type).toBe("done");
    if (done.type !== "done") return;
    expect(done.files).toEqual(["src/App.tsx"]);
    expect(done.needsApproval).toBeUndefined();
    expect(readFileSync(path.join(dir, "src/App.tsx"), "utf8")).toContain("<h1>Bills");
  });

  it("a run held for another reason (6 files) holds only its own files, and Allow lands after the log moved on", async () => {
    writeAgentControls(dir, { approval: { maxFiles: 5 } });
    const done = await runEdit({
      root: dir,
      selection,
      prompt: "make six files",
      agent: writer(six),
      askFirst: { step: { kind: "prompt", prompt: "make six files" } },
    }).result;
    if (done.type !== "done") throw new Error(JSON.stringify(done));
    expect(done.files).toEqual(Object.keys(six).sort());
    expect(done.needsApproval?.reasons).toContain("files");
    const [held] = await listHeldRuns(dir);
    expect(held?.files).toEqual(Object.keys(six).sort());
    const linesAtHold = lines;
    // The dev server keeps writing between the hold and the click.
    await new Promise((r) => setTimeout(r, 40));
    expect(lines).toBeGreaterThan(linesAtHold);

    const landed = await landHeldRun(dir, done.jobId);
    expect(landed.files).toEqual(Object.keys(six).sort());
    for (const [f, text] of Object.entries(six)) expect(readFileSync(path.join(dir, f), "utf8")).toBe(text);
    expect(await listHeldRuns(dir)).toEqual([]);
  });

  it("a run held before this fix, with the log among its files, still lands and leaves the log alone", async () => {
    clearInterval(devServer);
    const app = readFileSync(path.join(dir, "src/App.tsx"), "utf8");
    const logBefore = readFileSync(path.join(dir, LOG));
    const edited = app.replace("<h1>Invoices", "<h1>Bills");
    writeFileSync(path.join(dir, "src/App.tsx"), edited);
    appendFileSync(path.join(dir, LOG), "[run] compiled\n");
    await holdRun(dir, { id: "old-run", at: "2026-12-11T00:00:00.000Z", prompt: "title", reasons: ["behaviour"], files: [LOG, "src/App.tsx"] }, async () => {
      writeFileSync(path.join(dir, "src/App.tsx"), app);
      writeFileSync(path.join(dir, LOG), logBefore);
      return [];
    });
    tick(); // the log moves on before Allow
    const logNow = readFileSync(path.join(dir, LOG), "utf8");

    const landed = await landHeldRun(dir, "old-run");
    expect(landed.files).toEqual(["src/App.tsx"]);
    expect(readFileSync(path.join(dir, "src/App.tsx"), "utf8")).toBe(edited);
    expect(readFileSync(path.join(dir, LOG), "utf8")).toBe(logNow);
  });
});
