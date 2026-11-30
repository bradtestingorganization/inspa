// Critics in the check pass (#444 RN-11 Look, #455): the adapter from `runCritics` to check findings, one source per
// problem, and a critic's blocking finding sending the agent back once through runEdit with the FakeAgent.
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CheckResultSchema, type Critic, type CriticFinding, StepCheckSchema } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent } from "../agent/fake.js";
import type { EditResult, EditTask, RunOptions } from "../agent/types.js";
import { checkFindingOf, criticMessage, criticsCheck, withoutTwins } from "./check-critics.js";
import { checkStep, retryNote } from "./check-pass.js";
import type { EditEvent } from "./events.js";
import { writeAgentControls } from "../controls.js";
import { landHeldRun } from "./held-runs.js";
import { runEdit, type RunEditOptions } from "./run.js";

const FIXTURE = fileURLToPath(new URL("../../test/fixtures/basic", import.meta.url));
const hex = (s: string) => `#${s}`;

describe("the critics adapter", () => {
  it("maps a critic finding onto one check-finding line", () => {
    const long = `Line one\n- color: red\n${"x".repeat(2000)}`;
    const f = checkFindingOf({ critic: "copy", severity: "advice", message: long, file: "src/A.tsx", line: 3, selector: "main > h1" });
    expect(f).toMatchObject({ kind: "critic", by: "copy", blocking: false, file: "src/A.tsx", line: 3 });
    expect(f.message.length).toBeLessThanOrEqual(500);
    expect(f.message).not.toMatch(/[\r\n]/);
    expect(f.message.startsWith("Line one - color: red x")).toBe(true);
    expect(checkFindingOf({ critic: "accessibility", severity: "blocking", message: "No name." }).blocking).toBe(true);
    expect(criticMessage({ message: "A button has no name.", selector: "#pay" })).toBe("A button has no name. (#pay)");
    // A message the retry prompt carries stays one numbered line per finding.
    const note = retryNote(
      CheckResultSchema.parse({
        attempt: 1,
        passed: false,
        findings: [f, { ...f, blocking: true }],
        rendered: false,
        score: { tokens: 0, components: 0, raw: 0 },
        durationMs: 1,
      }),
    );
    expect(note.split("\n").filter((l) => /^- /.test(l))).toEqual([]);
  });

  it("drops a critic's contrast finding on a line the check already flagged for contrast, and nothing else", () => {
    const found: CriticFinding[] = [
      { critic: "accessibility", severity: "blocking", rule: "contrast", message: "Low.", file: "src/A.tsx", line: 4 },
      { critic: "accessibility", severity: "blocking", rule: "contrast", message: "Low.", file: "src/A.tsx", line: 9 },
      { critic: "accessibility", severity: "blocking", rule: "missing-alt", message: "No alt.", file: "src/A.tsx", line: 4 },
    ];
    const kept = withoutTwins(found, [{ kind: "contrast", message: "x", file: "src/A.tsx", line: 4, blocking: true }]);
    expect(kept.map((f) => `${f.rule}:${f.line}`)).toEqual(["contrast:9", "missing-alt:4"]);
  });

  it("reports a raw hex and a low contrast once each, from the check's own findings", async () => {
    const before = { "src/A.tsx": "export const A = () => <p>Hi</p>;\n" };
    const after = { "src/A.tsx": `export const A = () => <p style={{ color: "${hex("eeeeee")}", background: "${hex("ffffff")}" }}>Hi</p>;\n` };
    const tokens = { "--color-text": hex("111111"), "--color-bg": hex("ffffff") };
    const findings = [{ kind: "color" as const, file: "src/A.tsx", line: 1, value: hex("eeeeee"), suggestion: "--color-bg", message: "raw" }];
    const r = await checkStep({ root: tmpdir(), attempt: 1, files: ["src/A.tsx"], before, after, findings, tokens, options: { critics: [criticsCheck()] } });
    CheckResultSchema.parse(r);
    expect(r.findings.filter((f) => f.kind === "off-token")).toHaveLength(1);
    expect(r.findings.filter((f) => f.kind === "contrast")).toHaveLength(1);
    expect(r.findings.filter((f) => f.by)).toEqual([]);
  });

  it("runs the accessibility and copy critics on the step, with inspa/style.md", async () => {
    const root = await mkdtemp(join(tmpdir(), "inspa-critics-"));
    try {
      await mkdir(join(root, "inspa"), { recursive: true });
      await writeFile(join(root, "inspa/style.md"), '# Voice\n\n- Never say "click here".\n', "utf8");
      const before = { "src/A.tsx": "export const A = () => <main></main>;\n" };
      const after = { "src/A.tsx": 'export const A = () => <main><img src="/logo.png" /><a href="/x">Click here</a></main>;\n' };
      const r = await checkStep({ root, attempt: 1, files: ["src/A.tsx"], before, after, findings: [], options: { critics: [criticsCheck()] } });
      CheckResultSchema.parse(r);
      expect(r.passed).toBe(false);
      expect(r.findings).toContainEqual(expect.objectContaining({ kind: "critic", by: "accessibility", blocking: true, file: "src/A.tsx", line: 1 }));
      expect(r.findings).toContainEqual(expect.objectContaining({ kind: "critic", by: "copy", blocking: true }));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("a critic that throws adds nothing and never blocks", async () => {
    const broken: Critic = { id: "broken", title: "Broken", review: () => Promise.reject(new Error("boom")) };
    const r = await checkStep({
      root: tmpdir(),
      attempt: 1,
      files: ["src/A.tsx"],
      before: {},
      after: { "src/A.tsx": "export const A = 1;\n" },
      findings: [],
      options: { critics: [criticsCheck({ critics: [broken] })] },
    });
    expect(r).toMatchObject({ passed: true, findings: [] });
  });
});

let dir: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString();

/** A FakeAgent that also adds a logo with no alt text inside the selected <h1>, and gives it one when sent back. */
class LogoAgent extends FakeAgent {
  readonly tasks: EditTask[] = [];
  constructor(private readonly stubborn = false) {
    super();
  }
  override async run(task: EditTask, opts: RunOptions): Promise<EditResult> {
    this.tasks.push(task);
    const result = await super.run(task, opts);
    const app = join(dir, "src/App.tsx");
    const text = await readFile(app, "utf8");
    const next =
      task.check && !this.stubborn
        ? text.replace('<img src="/logo.png" />', '<img src="/logo.png" alt="Ledgerly" />')
        : text.replace(/(<h1[^>]*>)Invoices/, '$1<img src="/logo.png" />Invoices');
    opts.beforeWrite?.(app);
    await writeFile(app, next, "utf8");
    opts.afterWrite?.(app);
    return result;
  }
}

async function edit(agent: FakeAgent, extra: Partial<RunEditOptions> = {}) {
  const job = runEdit({
    root: dir,
    selection: { src: "src/App.tsx:6:7", component: "App" },
    prompt: "add the logo to the title\n- color: var(--color-accent)",
    agent,
    checkPass: true,
    ...extra,
  });
  const events: EditEvent[] = [];
  for await (const e of job) events.push(e);
  const done = events.find((e) => e.type === "done");
  if (done?.type !== "done") throw new Error(JSON.stringify(events.at(-1)));
  return { done, app: await readFile(join(dir, "src/App.tsx"), "utf8") };
}

describe("runEdit with critics in the check pass", () => {
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "inspa-critics-run-"));
    await cp(FIXTURE, dir, { recursive: true });
    git("init", "-q");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("sends a step back once with a critic's blocking finding, and lands the fix", async () => {
    const agent = new LogoAgent();
    const { done, app } = await edit(agent);
    expect(agent.tasks).toHaveLength(2);
    expect(agent.tasks[1]!.check?.findings).toContainEqual(expect.objectContaining({ kind: "critic", by: "accessibility", blocking: true }));
    expect(agent.tasks[1]!.prompt).toMatch(/1\. src\/App\.tsx line 6: .*alt.*\(from accessibility\)/);
    expect(app).toContain('alt="Ledgerly"');
    const check = StepCheckSchema.parse(done.check);
    expect(check).toMatchObject({ retried: true, marked: false, first: { passed: false }, result: { attempt: 2, passed: true } });
    expect(done.summary).toContain("Check: Checked");
  });

  it("lands the second result marked when the critic still blocks", async () => {
    const agent = new LogoAgent(true);
    const { done } = await edit(agent);
    expect(agent.tasks).toHaveLength(2);
    expect(StepCheckSchema.parse(done.check)).toMatchObject({ retried: true, marked: true, result: { passed: false } });
    expect(done.summary).toContain("1 critic finding");
  });

  it("keeps the check on a step held by ask first, so the approved step carries it", async () => {
    writeAgentControls(dir, { approval: { maxFiles: 0 } });
    const agent = new LogoAgent();
    const { done } = await edit(agent, { askFirst: { step: { kind: "prompt", prompt: "add the logo" } } });
    expect(done.needsApproval?.id).toBeTruthy();
    const { info } = await landHeldRun(dir, done.needsApproval!.id);
    expect(StepCheckSchema.parse(info.step?.["check"])).toEqual(done.check);
    expect(info.step?.["check"]).toMatchObject({ retried: true, marked: false });
  });

  it("runs no critics when the caller passes none", async () => {
    const agent = new LogoAgent();
    const { done } = await edit(agent, { checkPass: { critics: [] } });
    expect(agent.tasks).toHaveLength(1);
    expect(StepCheckSchema.parse(done.check)).toMatchObject({ retried: false, marked: false });
  });
});
