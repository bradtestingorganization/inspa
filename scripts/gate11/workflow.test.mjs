// Gate 11's workflow (.github/workflows/gate11.yml, #513): its triggers, the fake agent, what notifies, and the input
// check (run under bash, as the runner runs it).
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ROOT } from "./run.mjs";

const yml = readFileSync(join(ROOT, ".github", "workflows", "gate11.yml"), "utf8").replaceAll("\r\n", "\n");
const tmp = mkdtempSync(join(tmpdir(), "gate11-workflow-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** One step's script, as the runner gets it. */
const stepScript = (name) => {
  const lines = yml.split("\n");
  let i = lines.findIndex((l) => l.trim() === `- name: ${name}`);
  expect(i, `no step "${name}"`).toBeGreaterThan(-1);
  while (!/^\s+run: \|$/.test(lines[i])) i++;
  const indent = lines[i].indexOf("run:") + 2;
  const out = [];
  for (i++; i < lines.length && (lines[i].trim() === "" || lines[i].search(/\S/) >= indent); i++) out.push(lines[i].slice(indent));
  return out.join("\n");
};

/** Runs the input check with these variables; returns its exit code and what it wrote to GITHUB_OUTPUT / GITHUB_ENV. */
const plan = (env) => {
  const output = join(tmp, `out-${Math.random().toString(36).slice(2)}`);
  const ghEnv = `${output}.env`;
  writeFileSync(output, "");
  writeFileSync(ghEnv, "");
  const r = spawnSync("bash", ["-e", "-c", stepScript("check the inputs")], {
    env: {
      PATH: process.env.PATH,
      RUNNER_TEMP: tmp,
      GITHUB_OUTPUT: output,
      GITHUB_ENV: ghEnv,
      GITHUB_REF: "refs/heads/main",
      GITHUB_EVENT_NAME: "schedule",
      ONLY: "",
      ...env,
    },
    encoding: "utf8",
  });
  return { code: r.status, stderr: r.stderr, output: readFileSync(output, "utf8"), env: readFileSync(ghEnv, "utf8") };
};

describe("gate11.yml", () => {
  it("runs nightly, on demand with one prompt or all, and on a PR that changes the harness", () => {
    expect(yml).toMatch(/schedule:\n\s+- cron: "47 3 \* \* \*"/);
    expect(yml).toMatch(/workflow_dispatch:\n\s+inputs:\n\s+only:/);
    expect(yml).toMatch(/pull_request:\n\s+paths:\n\s+- "scripts\/gate11\/\*\*"\n\s+- "\.github\/workflows\/gate11\.yml"/);
  });
  it("runs the fake agent only, builds core, and puts the table in the summary and the JSON in an artifact", () => {
    expect(yml).toContain("INSPA_AGENT: fake");
    expect(yml).toContain("npx turbo run build --output-logs=new-only --filter=@inspa/core");
    expect(stepScript("the prompts")).toContain('node scripts/gate11/run.mjs --out "$OUT"');
    expect(stepScript("the table")).toContain('cat "$OUT/report.md" >> "$GITHUB_STEP_SUMMARY"');
    expect(yml).toMatch(/name: gate11-summary\n\s+path: \$\{\{ runner\.temp \}\}\/gate11/);
  });
  it("gives only the notify job, which checks nothing out, the right to write issues", () => {
    const notify = yml.slice(yml.indexOf("\n  notify:\n"));
    expect(notify).toContain("issues: write");
    expect(notify).not.toContain("actions/checkout");
    expect(yml.slice(0, yml.indexOf("\n  notify:\n"))).not.toContain("issues: write");
    expect(notify).toContain("github.event_name == 'schedule' || (needs.prompts.outputs.full == 'true'");
  });

  it("calls a run full (one that may open the issue) only for every prompt on main, never on a PR", () => {
    expect(plan({})).toMatchObject({ code: 0, output: "full=true\n" });
    expect(plan({ GITHUB_EVENT_NAME: "workflow_dispatch" }).output).toBe("full=true\n");
    expect(plan({ GITHUB_EVENT_NAME: "workflow_dispatch", ONLY: "colour-title-danger" }).output).toBe("full=false\n");
    expect(plan({ GITHUB_REF: "refs/heads/agent/513-x", GITHUB_EVENT_NAME: "workflow_dispatch" }).output).toBe("full=false\n");
    expect(plan({ GITHUB_EVENT_NAME: "pull_request", GITHUB_REF: "refs/heads/main" }).output).toBe("full=false\n");
    expect(plan({}).env).toBe(`OUT=${tmp}/gate11\n`);
  });
  it("refuses an `only` that is not one prompt id", () => {
    for (const bad of ["a b", "a;rm -rf /", "-x", "a\nb"]) expect(plan({ ONLY: bad, GITHUB_EVENT_NAME: "workflow_dispatch" }).code, bad).toBe(2);
  });
});
