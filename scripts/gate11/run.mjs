#!/usr/bin/env node
// Gate 11 (#513): the 50-prompt on-system test on examples/ledgerly, with the check pass off and on.
//
//   npm run build && INSPA_AGENT=fake node scripts/gate11/run.mjs [--only <id>] [--out <dir>] [--prompts <file>]
//
// For each prompt of prompts.json, twice (check pass off, then on), on a fresh temp copy of the app made a git repo:
// one edit through @inspa/core's public `runEdit` (the built package: run `npm run build` first) with the fake
// agent, on the prompt's target element. Off is `checkPass: { retry: false }`: the step is looked at and scored but
// never sent back, so both arms are measured the same way; on is `checkPass: true`. From each landed step it reads
// the check result (`check.marked`, `check.retried`) and the on-system score (RN-12).
//
// It prints the Markdown table and writes, with --out, `<dir>/report.md` and `<dir>/summary.json`: per arm the
// `onSystemRate` (the share of runs whose landed step has no blocking finding) and the summed on-system score
// (lib.mjs). Every number is a "fake agent: harness check, not the gate 11 rate": the real rate needs a real agent,
// which this never calls (INSPA_AGENT other than fake is refused).
//
// Exit code: 0 when the check-on rate is at or above prompts.json's threshold, 1 when it is below, 2 for a usage or
// configuration error (or a missing build).
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { armResult, ARMS, checkPassFor, promptText, renderReport, selectPrompts, summarize, validatePrompts } from "./lib.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, "..", "..");
const CORE = join(ROOT, "packages", "core", "dist", "index.js");
/** Left out of each copy of the app: installs, builds and caches. */
const SKIP = new Set(["node_modules", "dist", ".inspa", ".turbo", ".vite", ".git"]);
const USAGE = "usage: node scripts/gate11/run.mjs [--only <id>] [--out <dir>] [--prompts <file>]";

export class UsageError extends Error {}

export function parseArgs(argv) {
  const opts = { only: null, out: null, prompts: join(HERE, "prompts.json") };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      if (argv[i + 1] === undefined || argv[i + 1].startsWith("--")) throw new UsageError(`${arg} needs a value`);
      return argv[++i];
    };
    if (arg === "--only") opts.only = value();
    else if (arg === "--out") opts.out = resolve(value());
    else if (arg === "--prompts") opts.prompts = resolve(value());
    else if (arg === "-h" || arg === "--help") throw new UsageError(USAGE);
    else throw new UsageError(`unknown argument ${arg}\n${USAGE}`);
  }
  return opts;
}

/** The fake agent only: a real agent costs a key and money, and is the founder's call (#513). */
export function checkAgentEnv(env = process.env) {
  const name = env.INSPA_AGENT;
  if (name !== undefined && name !== "" && !/^fake(:|$)/.test(name))
    throw new UsageError(`gate 11's harness runs the fake agent only; INSPA_AGENT=${name} is refused (unset it or set INSPA_AGENT=fake)`);
}

/** A fresh copy of the app in a temp folder, committed as a git repo (runEdit needs a work tree). */
export function freshCopy(appDir) {
  const dir = mkdtempSync(join(tmpdir(), "inspa-gate11-"));
  cpSync(appDir, dir, {
    recursive: true,
    filter: (src) =>
      !relative(appDir, src)
        .split(/[\\/]/)
        .some((part) => SKIP.has(part)),
  });
  const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=gate11", "-c", "user.email=gate11@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "ledgerly");
  return dir;
}

/** One arm of one prompt: a fresh copy, one runEdit with the fake agent, the terminal event, the copy removed. */
export async function runArm(core, appDir, p, arm) {
  const dir = freshCopy(appDir);
  try {
    const job = core.runEdit({
      root: dir,
      selection: { src: p.target.element },
      prompt: promptText(p, core.FAKE_STUBBORN_HINT),
      agent: core.getAgent("fake"),
      checkPass: checkPassFor(arm),
      timeoutMs: 60_000,
    });
    return armResult(await job.result);
  } catch (err) {
    return armResult({ type: "error", error: err?.message ?? String(err) });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function main(argv, { log = (line) => process.stderr.write(`[gate11] ${line}\n`), env = process.env } = {}) {
  const opts = parseArgs(argv);
  checkAgentEnv(env);
  let cfg;
  let prompts;
  try {
    cfg = validatePrompts(JSON.parse(readFileSync(opts.prompts, "utf8")));
    prompts = selectPrompts(cfg, opts.only);
  } catch (err) {
    // A bad prompt set or an unknown --only id is a usage error: say what, without a stack.
    throw new UsageError(err?.message ?? String(err));
  }
  if (!existsSync(CORE)) throw new UsageError(`no build of @inspa/core at ${relative(ROOT, CORE)}: run \`npm run build\` first`);
  const core = await import(pathToFileURL(CORE).href);
  const appDir = resolve(ROOT, cfg.app);
  const rows = [];
  const t0 = Date.now();
  for (const [i, p] of prompts.entries()) {
    const row = { id: p.id, kind: p.kind, agent: p.agent, why: p.why, target: p.target.element };
    for (const arm of ARMS) row[arm] = await runArm(core, appDir, p, arm);
    rows.push(row);
    const say = (r) => (r.ok ? `${r.marked ? "marked" : "clean"}${r.retried ? " after a retry" : ""}` : `did not finish (${r.error})`);
    log(`${i + 1}/${prompts.length} ${p.id}: off ${say(row.off)}, on ${say(row.on)}`);
  }
  const summary = { ...summarize(rows, { threshold: cfg.threshold, only: opts.only }), durationMs: Date.now() - t0 };
  const report = renderReport(summary);
  process.stdout.write(`${report}\n`);
  if (opts.out) {
    mkdirSync(opts.out, { recursive: true });
    writeFileSync(join(opts.out, "report.md"), `${report}\n`);
    writeFileSync(join(opts.out, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
    log(`report and summary in ${opts.out}`);
  }
  return summary.pass ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      process.stderr.write(`${err instanceof UsageError ? err.message : (err?.stack ?? err)}\n`);
      process.exit(2);
    },
  );
}
