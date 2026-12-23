#!/usr/bin/env node
// Measure where the time of small edits goes, warm agent off and on (#1701).
//
//   node scripts/edit-timings.mjs --app <folder> --src <file:line:col> [--component <Name>] [options] [-- <inspa args>]
//
// For each condition (`cold`: INSPA_WARM_AGENT off, `warm`: INSPA_WARM_AGENT=1) it starts the built
// `inspa` in the app's folder, selects the element the way the UI does (PUT /api/selection), sends the
// same small edits one after the other (POST /api/edit), reads the timings Inspa recorded for them
// (the ones `inspa doctor --timings` prints), takes the app's files back to where they were
// (POST /api/session/goto 0) and stops Inspa. Then it prints, per condition, the median and the spread
// of every part of an edit, the Start part broken down, and whether the edits ran on one agent session.
//
// The agent is the fake one unless `--agent` names another. A real agent (`--agent claude --model haiku`)
// uses that agent's own login on this machine: the script never reads, asks for or passes on a credential.
// Numbers from the fake agent say how Inspa itself behaves; they say nothing about a model.
//
// Driven over HTTP with no browser, so no hot reload is ever reported: the Reload column is Inspa
// recording the step. The app's folder must have no uncommitted changes when it starts. Whatever ends
// the run (its own end, an error, Ctrl+C, a hang-up, a closed output) it stops every process it started
// and puts back the files its own edits changed, and only those: a file someone else changed meanwhile,
// or one it cannot be sure about, is left as it is and named (edit-timings-ledger.mjs).
import { spawn, spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, lstatSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { cleanEnv, PRODUCT } from "./compat/lib/prepare.mjs";
import { dirtyState, Ledger } from "./edit-timings-ledger.mjs";

/** The four small edits of #1701, in the order the founder made them. */
export const DEFAULT_PROMPTS = ["slightly larger", "a little bolder", "more space below", "slightly darker"];
export const CONDITIONS = ["cold", "warm"];
const AGENTS = ["fake", "claude", "openai", "cursor"];

export const USAGE = `Usage: node scripts/edit-timings.mjs --app <folder> --src <file:line:col> [options] [-- <inspa args>]

  --app <folder>         the app to edit (a git repo, or a folder inside one, with no uncommitted changes)
  --src <file:line:col>  the element, as the overlay names it (file relative to the app)
  --component <Name>     the element's component, as the UI would send it
  --agent <name>         ${AGENTS.join(" | ")} (default fake). A real agent uses its own login on this machine
  --model <id>           the model for the agent, e.g. haiku
  --edits <n>            edits per condition (default 10)
  --prompts "a|b|c"      the requests, used in turn (default: ${DEFAULT_PROMPTS.join(" | ")})
  --conditions <list>    cold,warm (default both; warm sets INSPA_WARM_AGENT=1)
  --think <ms>           wait after the selection and between edits, as a designer would (default 3000)
  --fake-delay <ms>      INSPA_FAKE_DELAY_MS for the fake agent (stands in for the model's first answer)
  --json <file>          also write every edit's timing as JSON, to a new file outside the app
  --inspa <inspa.js>     the inspa to start (default: this repo's build)
  -- <inspa args>        passed on to inspa, e.g. --url http://localhost:5173
`;

export class UsageError extends Error {}

/** Parse the command line. Throws `UsageError` with a message that says what to fix. */
export function parseArgs(argv) {
  const o = { agent: "fake", edits: 10, prompts: DEFAULT_PROMPTS, conditions: CONDITIONS, thinkMs: 3000, inspaArgs: [] };
  const rest = [...argv];
  const split = rest.indexOf("--");
  if (split !== -1) o.inspaArgs = rest.splice(split).slice(1);
  const value = (flag) => {
    const v = rest.shift();
    if (v === undefined || v.startsWith("--")) throw new UsageError(`${flag} needs a value`);
    return v;
  };
  const count = (flag, min) => {
    const n = Number(value(flag));
    if (!Number.isInteger(n) || n < min) throw new UsageError(`${flag} must be a whole number of at least ${min}`);
    return n;
  };
  while (rest.length) {
    const flag = rest.shift();
    if (flag === "--help" || flag === "-h") o.help = true;
    else if (flag === "--app") o.app = value(flag);
    else if (flag === "--src") o.src = value(flag);
    else if (flag === "--component") o.component = value(flag);
    else if (flag === "--agent") o.agent = value(flag);
    else if (flag === "--model") o.model = value(flag);
    else if (flag === "--edits") o.edits = count(flag, 1);
    else if (flag === "--think") o.thinkMs = count(flag, 0);
    else if (flag === "--fake-delay") o.fakeDelayMs = count(flag, 0);
    else if (flag === "--json") o.json = value(flag);
    else if (flag === "--inspa") o.inspa = value(flag);
    else if (flag === "--prompts")
      o.prompts = value(flag)
        .split("|")
        .map((p) => p.trim())
        .filter(Boolean);
    else if (flag === "--conditions")
      o.conditions = value(flag)
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean);
    else throw new UsageError(`Unknown option ${flag}`);
  }
  if (o.help) return o;
  if (!o.app) throw new UsageError("--app is required: the folder of the app to edit");
  if (!o.src || !/^.+:\d+:\d+$/.test(o.src)) throw new UsageError("--src is required, like src/components/Hero.tsx:29:9");
  if (!AGENTS.includes(o.agent)) throw new UsageError(`--agent must be one of ${AGENTS.join(", ")}`);
  if (!o.prompts.length) throw new UsageError("--prompts needs at least one request");
  const unknown = o.conditions.filter((c) => !CONDITIONS.includes(c));
  if (unknown.length || !o.conditions.length)
    throw new UsageError(`--conditions takes ${CONDITIONS.join(",")}${unknown.length ? `; not ${unknown.join(", ")}` : ""}`);
  if (o.fakeDelayMs !== undefined && o.agent !== "fake") throw new UsageError("--fake-delay only applies to --agent fake");
  return o;
}

/** The env the condition adds to Inspa's. `INSPA_WARM_AGENT` is always set, so a value in the caller's env never leaks in. */
export function conditionEnv(condition, o) {
  return {
    INSPA_AGENT: o.agent,
    INSPA_WARM_AGENT: condition === "warm" ? "1" : "0",
    ...(o.model ? { INSPA_MODEL: o.model } : {}),
    ...(o.fakeDelayMs !== undefined ? { INSPA_FAKE_DELAY_MS: String(o.fakeDelayMs) } : {}),
  };
}

const finite = (v) => typeof v === "number" && Number.isFinite(v);

/** Median, lowest and highest of the numbers that were measured; undefined when none was. */
export function spread(values) {
  const xs = values.filter(finite).sort((a, b) => a - b);
  if (!xs.length) return undefined;
  const mid = xs.length >> 1;
  return { n: xs.length, median: xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2, min: xs[0], max: xs[xs.length - 1] };
}

/** The rows of the report: a label, and how to read the number off one edit. `core` is the built @inspa/core. */
export function measures(core) {
  const part = (key) => (t) => core.timingParts(t).find((p) => p.key === key)?.ms;
  const start = (key) => (t) => core.startParts(t)?.find((p) => p.key === key)?.ms;
  return [
    { label: "Total", ms: (t) => core.timingTotalMs(t) },
    { label: "Start", ms: part("start") },
    { label: "  Setup", ms: start("setup") },
    { label: "  Agent start", ms: start("agent") },
    { label: "  First answer", ms: start("answer") },
    { label: "  To tool", ms: (t) => core.startParts(t)?.find((p) => p.key === "tool" && !p.noTool)?.ms }, // only edits that made a tool call
    { label: "Reading", ms: part("reading") },
    { label: "Writing", ms: part("writing") },
    { label: "Reload (step recorded)", ms: part("reload") },
    { label: "Inspa's own part", ms: (t) => core.inspaOverheadMs(t) },
    { label: "Agent says: to first request", ms: (t) => t.start?.requestMs },
    { label: "Agent says: first token", ms: (t) => t.start?.ttftMs },
    { label: "Prompt (characters)", count: (t) => t.start?.promptChars },
    { label: "Context of first model call (tokens)", count: (t) => t.start?.contextTokens },
    { label: "  read from the prompt cache (tokens)", count: (t) => t.start?.cacheReadTokens },
  ];
}

/**
 * Were the edits served by one kept-alive agent? From what each edit recorded: its agent's session
 * and its number in that session. Says "not reported" rather than guessing when the agent told nothing.
 */
export function sessionSummary(timings) {
  const told = timings.filter((t) => t.start?.session);
  const marked = timings.filter((t) => t.warm).length;
  if (!told.length) return { sessions: undefined, marked, text: `the agent reported no session; ${marked} of ${timings.length} edits are marked warm` };
  const bySession = new Map();
  for (const t of told) bySession.set(t.start.session, [...(bySession.get(t.start.session) ?? []), t.start.turn]);
  const reused = [...bySession.values()].filter((turns) => turns.length > 1).length;
  const lists = [...bySession].map(([s, turns]) => `${s} (turn ${turns.map((n) => n ?? "?").join(", ")})`).join("; ");
  const rising = (turns) => turns.every((n, i) => finite(n) && (i === 0 || n > turns[i - 1]));
  const verdict =
    bySession.size === 1 && told.length > 1 && told.length === timings.length && rising([...bySession.values()][0])
      ? "one agent session served every edit"
      : reused === 0
        ? "every edit ran on a new agent session"
        : `${bySession.size} agent session${bySession.size === 1 ? "" : "s"} for ${told.length} of ${timings.length} edits`;
  return { sessions: bySession.size, marked, text: `${verdict}; ${marked} of ${timings.length} marked warm. Sessions: ${lists}` };
}

function cell(s, format) {
  return s ? `${format(s.median)} (${format(s.min)} to ${format(s.max)}, n=${s.n})` : "-";
}

/** The report: one column per condition, median (lowest to highest, how many edits had the number). */
export function formatReport(results, core) {
  const head = ["", ...results.map((r) => `${r.condition} (${r.timings.length} edits)`)];
  const body = measures(core).map((m) => [
    m.label,
    ...results.map((r) => (m.ms ? cell(spread(r.timings.map(m.ms)), core.formatSeconds) : cell(spread(r.timings.map(m.count)), (n) => String(Math.round(n))))),
  ]);
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((row) => row[i].length)));
  const line = (cells) =>
    cells
      .map((c, i) => (i === cells.length - 1 ? c : c.padEnd(widths[i])))
      .join("  ")
      .trimEnd();
  const out = [line(head), line(widths.map((w) => "-".repeat(w))), ...body.map(line), ""];
  for (const r of results) {
    out.push(`${r.condition}: ${sessionSummary(r.timings).text}`);
    const failed = r.edits.filter((e) => !e.ok);
    const unchanged = r.edits.filter((e) => e.ok && !e.files).length;
    if (unchanged) out.push(`${r.condition}: ${unchanged} of ${r.edits.length} edits changed no file (they are counted)`);
    for (const f of failed) out.push(`${r.condition}: edit ${f.n} ("${f.prompt}") failed: ${f.error}`);
  }
  out.push("", "Each cell: median (lowest to highest, number of edits that have the number). - means it was not reported.");
  out.push("Start = Setup + Agent start + First answer + To tool. Reload is Inspa recording the step: no browser is open, so no hot reload is seen.");
  return out.join("\n") + "\n";
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function git(app, args) {
  return spawnSync("git", args, { cwd: app, encoding: "utf8" });
}

/**
 * Check everything the run depends on before anything is started. Throws `UsageError` with one
 * sentence that names the argument. Returns the app's absolute folder.
 */
export function checkApp(o) {
  const app = resolve(o.app);
  let stat;
  try {
    stat = statSync(app);
  } catch {
    throw new UsageError(`--app ${o.app}: there is no such folder (${app}).`);
  }
  if (!stat.isDirectory()) throw new UsageError(`--app ${o.app}: that is a file, not the app's folder.`);
  const inside = git(app, ["rev-parse", "--is-inside-work-tree"]);
  if (inside.error) throw new UsageError(`--app ${o.app}: git could not be run (${inside.error.message}); the run needs git to know what its edits changed.`);
  if (inside.status !== 0 || inside.stdout.trim() !== "true")
    throw new UsageError(
      `--app ${o.app}: ${app} is not inside a git repo. Run \`git init\` and commit there first: the run needs git to know what its edits changed.`,
    );
  const file = o.src.replace(/:\d+:\d+$/, "");
  if (!existsSync(join(app, file))) throw new UsageError(`--src ${o.src}: there is no file ${file} in ${app} (the path is relative to --app).`);
  const dirty = [...dirtyState(app).keys()];
  if (dirty.length) {
    throw new UsageError(
      `--app ${o.app}: it has uncommitted changes (${dirty[0]}${dirty.length > 1 ? `, and ${dirty.length - 1} more` : ""}). Commit or stash them first, so the timings are of the committed app.`,
    );
  }
  if (o.inspa && !existsSync(o.inspa)) throw new UsageError(`--inspa ${o.inspa}: there is no such file.`);
  if (o.json !== undefined) {
    const out = resolve(o.json);
    const folder = dirname(out);
    const inApp = relative(app, out);
    if (!inApp.startsWith("..") && !isAbsolute(inApp))
      throw new UsageError(`--json ${o.json}: that is inside --app; name a file outside the app, so the run adds nothing to it.`);
    let there;
    try {
      there = lstatSync(out); // not followed: a dangling link is there too, and would refuse the write at the end
    } catch {
      there = undefined;
    }
    if (there?.isSymbolicLink())
      throw new UsageError(`--json ${o.json}: that is a symbolic link; name a new file (the run never writes through a link or over a file).`);
    if (there) throw new UsageError(`--json ${o.json}: that file exists already; name a new file (the run never writes over one).`);
    try {
      if (!statSync(folder).isDirectory()) throw new Error("not a folder");
      accessSync(folder, constants.W_OK);
    } catch {
      throw new UsageError(`--json ${o.json}: its folder ${folder} does not exist or cannot be written to.`);
    }
  }
  return app;
}

async function api(base, token, method, path, body, timeoutMs) {
  const res = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", "x-inspa-token": token },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
  });
  let json;
  try {
    json = await res.json();
  } catch {
    json = undefined;
  }
  return { status: res.status, json };
}

/**
 * Start `inspa --no-open --port 0` in the app's folder, in a process group of its own so that it and
 * everything it starts (the dev server, an agent) can be stopped together. The child is returned at
 * once, so an interrupt during start-up can stop it too; `ready` resolves with its URL.
 */
export function launchInspa(app, { bin, env, args }) {
  let out = "";
  const child = spawn(process.execPath, [bin, "canvas", "--no-open", "--port", "0", ...args], {
    cwd: app,
    env: cleanEnv({ NO_COLOR: "1", FORCE_COLOR: "0", INSPA_SKIP_BROWSER_CHECK: "1", ...env }),
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
    windowsHide: true,
  });
  const ready = new Promise((done, fail) => {
    const failed = (message) => {
      clearTimeout(timer);
      fail(new Error(`${message}\n${out.slice(-2000)}`));
    };
    const timer = setTimeout(() => failed("inspa did not print its URL in 120 s"), 120_000);
    const onData = (buf) => {
      out += buf.toString();
      const m = /is running at (http:\/\/\S+)/.exec(out);
      if (m) {
        clearTimeout(timer);
        done(m[1]);
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.once("error", (err) => failed(`inspa could not start: ${err.message}`));
    child.once("exit", (code, signal) => failed(`inspa stopped (${signal ?? `code ${code}`}) before the run was over`));
  });
  ready.catch(() => undefined); // read by the run, or abandoned when it is interrupted
  return { child, ready };
}

/** Stop a process started by `launchInspa` and everything in its group: its own shutdown first, then the whole group. */
export async function stopTree(child) {
  if (!child || child.pid === undefined) return;
  const killGroup = () => {
    try {
      if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      else process.kill(-child.pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  };
  if (child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((r) => child.once("exit", r));
    if (process.platform === "win32") killGroup();
    else child.kill("SIGTERM");
    await Promise.race([exited, sleep(5000)]);
  }
  killGroup(); // a dev server or an agent that outlived it
}

/** Stop the group at once, without waiting: for a process `exit` handler, where nothing can be awaited. */
function killTreeNow(child) {
  if (!child || child.pid === undefined) return;
  try {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    else process.kill(-child.pid, "SIGKILL");
  } catch {
    /* already gone */
  }
}

/** Thrown inside a run when it was interrupted: the run stops where it is and `main` cleans up. */
class Interrupted extends Error {}

/** One condition: start Inspa, select, edit `o.edits` times, read the timings, put the files back, stop Inspa. */
async function runCondition(condition, o, run) {
  const { app, core, log, ledger } = run;
  const check = () => {
    if (run.interrupted) throw new Interrupted(run.interrupted);
  };
  const since = new Date().toISOString();
  run.server = undefined;
  run.rewind = undefined;
  let startStep;
  let othersSaved = false;
  const inspa = launchInspa(app, { bin: run.bin, env: conditionEnv(condition, o), args: o.inspaArgs });
  run.child = inspa.child;
  log(`\n[${condition}] starting inspa in ${app} (agent ${o.agent}${o.model ? `, model ${o.model}` : ""}), process ${inspa.child.pid}`);
  const edits = [];
  const asked = [o.src.replace(/:\d+:\d+$/, "")];
  try {
    const url = await inspa.ready;
    check();
    const info = JSON.parse(readFileSync(join(app, ".inspa", "server.json"), "utf8"));
    const base = (info.url ?? url).replace(/\/$/, "");
    run.server = { base, token: info.token };
    const selection = { src: o.src, ...(o.component ? { component: o.component } : {}) };
    const selected = await api(base, info.token, "PUT", "/api/selection", selection);
    if (selected.status !== 200) throw new Error(`PUT /api/selection answered ${selected.status}: ${JSON.stringify(selected.json)}`);
    // What Inspa's own design session says about the run, read after every edit that finished. The session may
    // be one it resumed, with steps from before: this run's are the ones recorded since it started.
    //  - `startStep`: the step the app was at when the run's first edit began: the one before that edit, which
    //    is a `manual` step when Inspa found the files different from its last step and recorded them first.
    //  - A `manual` step after that is a save someone else made, between two edits or while one ran: Inspa
    //    records it as a step of its own. Its files are theirs from then on (`ledger.byOthers`).
    const stepsRead = new Set();
    const readSteps = async () => {
      const session = await api(base, info.token, "GET", "/api/session", undefined, 5000).catch(() => undefined);
      const steps = Array.isArray(session?.json?.session?.steps) ? session.json.session.steps : [];
      const mine = steps.filter((s) => s && s.n > 0 && (typeof s.at !== "string" || s.at >= since));
      const first = mine.find((s) => s.kind === "prompt");
      if (!first) return;
      if (startStep === undefined) {
        // The step before the first edit, unless that one is a save made while the edit ran (recorded after the
        // agent was started, where the step says when): then the app's start is the step before it.
        const before = mine.find((s) => s.n === first.n - 1 && s.kind === "manual");
        const agentStarted = Date.parse(first.timing?.queuedAt) + (first.timing?.agentStartedMs ?? Number.NaN);
        const foundAtStart = before && typeof before.at === "string" && Date.parse(before.at) <= agentStarted;
        startStep = before && !foundAtStart ? first.n - 2 : first.n - 1;
      }
      for (const s of mine) {
        if (s.kind !== "manual" || s.n <= startStep || stepsRead.has(s.n)) continue;
        stepsRead.add(s.n);
        othersSaved = true;
        ledger.byOthers(s.files);
      }
    };
    // Inspa's own way back, so its session agrees with the files again: to the step the run started from, and
    // only when every step since is the run's. Going back would also take out a save someone else made meanwhile
    // (Inspa keeps it as a step); then it is not asked, and `finish` puts back file by file what is still the run's.
    // It also refuses by itself when a file was changed by hand since the last step.
    run.rewind = async () => {
      if (othersSaved || startStep === undefined) return;
      await api(base, info.token, "POST", "/api/session/goto", { n: startStep }, 8000).catch(() => undefined);
    };
    for (let n = 1; n <= o.edits; n++) {
      await sleep(o.thinkMs);
      check();
      const prompt = o.prompts[(n - 1) % o.prompts.length];
      const at = Date.now();
      // What the app holds now, then the edit, then (whatever it answered) the files it says it changed:
      // only those go into the ledger of what this run may put back.
      ledger.begin(asked);
      const answered = api(base, info.token, "POST", "/api/edit", { selection, prompt }).then(async (r) => {
        const finished = r.status === 200 && r.json?.ok === true;
        ledger.record(r.json?.files, { finished });
        if (finished) await readSteps();
        return r;
      });
      run.inFlight = answered.catch(() => undefined);
      const { status, json } = await answered;
      run.inFlight = undefined;
      check();
      const ok = status === 200 && json?.ok === true;
      edits.push({
        n,
        prompt,
        ok,
        files: ok ? (json.files?.length ?? 0) : 0,
        wallMs: Date.now() - at,
        ...(ok ? {} : { error: json?.error ?? `HTTP ${status}` }),
      });
      log(
        `[${condition}] edit ${n}/${o.edits} "${prompt}": ${ok ? `${json.files?.length ?? 0} file(s)` : `failed (${json?.error ?? status})`} in ${core.formatSeconds(Date.now() - at)}`,
      );
    }
    await sleep(500); // the last step's own time is written just after the edit answers
    check();
    await run.rewind();
  } catch (err) {
    if (run.interrupted) throw new Interrupted(run.interrupted);
    throw err;
  } finally {
    await run.finish();
  }
  const rows = (await core.recentEditTimings(app, 500)).filter((r) => r.timing.queuedAt >= since).reverse();
  return { condition, edits, timings: rows.map((r) => r.timing), rows };
}

/** What the run did to the app's files when it ended, as lines for the person. Empty when there is nothing to say. */
export function restoreNotes(app, done, others) {
  const lines = [];
  if (done.restored.length) lines.push(`Put back as it was before this run's edits: ${done.restored.join(", ")}`);
  if (done.removed.length) lines.push(`Removed (this run's edits created ${done.removed.length === 1 ? "it" : "them"}): ${done.removed.join(", ")}`);
  for (const l of done.left) lines.push(`LEFT AS IT IS: ${l.file}: ${l.why}.`);
  if (done.commands.length) lines.push("To look at what was left and undo it yourself:", ...done.commands.map((c) => `  ${c}`));
  if (others.length) lines.push(`Not touched, not this run's as far as it can tell: ${others.join(", ")}`);
  return lines;
}

const EXIT_CODES = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };

/**
 * Exit codes: 0 every edit succeeded; 1 an edit or the run failed, or its output could no longer be
 * written; 2 a bad command line; 130 / 143 / 129 interrupted (SIGINT / SIGTERM / SIGHUP).
 */
export async function main(argv, io) {
  // Output that can no longer be written (the reader closed the pipe) must never stop the clean-up.
  let muted = false;
  const write = (stream, text) => {
    if (muted) return;
    try {
      stream.write(text);
    } catch {
      muted = true;
    }
  };
  io ??= { out: (s) => write(process.stdout, s), err: (s) => write(process.stderr, s) };
  let o;
  let app;
  try {
    o = parseArgs(argv);
    if (!o.help) app = checkApp(o);
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    io.err(`${err.message}\n\n${USAGE}`);
    return 2;
  }
  if (o.help) {
    io.out(USAGE);
    return 0;
  }
  const coreEntry = join(PRODUCT, "packages", "core", "dist", "index.js");
  const bin = o.inspa ? resolve(o.inspa) : join(PRODUCT, "packages", "cli", "bin", "inspa.js");
  if (!existsSync(coreEntry) || (!o.inspa && !existsSync(join(PRODUCT, "packages", "cli", "dist", "index.js")))) {
    io.err("Inspa is not built. Run `npm run build` in product/ first: the script starts the built CLI.\n");
    return 2;
  }
  const core = await import(pathToFileURL(coreEntry).href);
  const log = (s) => io.err(`${s}\n`);

  const run = {
    app,
    core,
    log,
    bin,
    ledger: new Ledger(app),
    child: undefined,
    server: undefined,
    inFlight: undefined,
    interrupted: undefined,
    finishing: undefined,
    rewind: undefined,
  };
  /** Put back what is still this run's (see edit-timings-ledger.mjs) and say what was done. Synchronous. */
  const said = new Set();
  const restore = () => {
    try {
      const notes = restoreNotes(app, run.ledger.restore(), run.ledger.others());
      for (const line of notes) {
        if (!said.has(line)) log(line); // `finish` can run more than once: each thing is said once
        said.add(line);
      }
      return notes.some((l) => l.startsWith("LEFT AS IT IS"));
    } catch (err) {
      log(`WARNING: could not check the app's files (${err instanceof Error ? err.message : String(err)}). Look at \`git status\` in ${app}.`);
      return true;
    }
  };
  let somethingLeft = false;
  // Whatever ends the run (its own end, an error, a signal, a closed output), `finish` stops every process
  // it started and puts the run's own changes back. It runs once at a time and is safe to call again.
  run.finish = () => {
    run.finishing ??= (async () => {
      const child = run.child;
      run.child = undefined;
      await stopTree(child);
      if (restore()) somethingLeft = true;
    })().finally(() => {
      run.finishing = undefined;
    });
    return run.finishing;
  };
  // The last line of defence, for an exit that went round `finish` (nothing can be awaited here).
  const onExit = () => {
    if (!run.child) return;
    killTreeNow(run.child);
    run.child = undefined;
    restore();
  };
  let wake;
  const interrupted = new Promise((r) => (wake = r));
  const stop = (why) => {
    if (run.interrupted) return; // already stopping
    run.interrupted = why;
    log(`\n${why}: stopping Inspa and everything it started, and putting this run's edits back...`);
    wake(why);
  };
  let crash;
  const onCrash = (err) => {
    crash ??= err;
    stop("an unexpected error");
  };
  const onPipe = (err) => {
    if (err?.code !== "EPIPE" && err?.code !== "ERR_STREAM_DESTROYED") return onCrash(err);
    muted = true; // nobody reads the output any more: clean up without a word
    stop("output closed");
  };
  const signals = Object.keys(EXIT_CODES);
  for (const s of signals) process.on(s, stop);
  process.on("uncaughtException", onCrash);
  process.on("unhandledRejection", onCrash);
  process.on("exit", onExit);
  process.stdout.on("error", onPipe);
  process.stderr.on("error", onPipe);

  const results = [];
  let failure;
  const work = (async () => {
    for (const condition of o.conditions) {
      if (run.interrupted) break;
      results.push(await runCondition(condition, o, run));
    }
  })().catch((err) => {
    if (!(err instanceof Interrupted)) failure = err;
  });
  try {
    await Promise.race([work, interrupted]);
    if (run.interrupted) {
      // An edit is running: ask Inspa to stop it, so the edit answers with the files it changed and they can
      // be put back. A product that does not answer is not waited for: what that edit wrote is then left, and named.
      if (run.inFlight && run.server) {
        await api(run.server.base, run.server.token, "POST", "/api/edit/cancel", {}, 3000).catch(() => undefined);
        await Promise.race([run.inFlight, sleep(5000)]);
      }
      if (run.child && run.rewind) await Promise.race([run.rewind().catch(() => undefined), sleep(8000)]);
      await run.finish();
      await Promise.race([work, sleep(3000)]); // the run notices its server is gone and unwinds
      await run.finish();
      if (crash) io.err(`${crash instanceof Error ? (crash.stack ?? crash.message) : String(crash)}\n`);
      io.err(
        `Interrupted (${run.interrupted}): nothing was measured. No process of this run is left${somethingLeft ? "; see above for what was left in the app" : ", and the files this run changed are as they were"}.\n`,
      );
      return EXIT_CODES[run.interrupted] ?? 1;
    }
    await run.finish();
  } finally {
    for (const s of signals) process.off(s, stop);
    process.off("uncaughtException", onCrash);
    process.off("unhandledRejection", onCrash);
    process.off("exit", onExit);
    process.stdout.off("error", onPipe);
    process.stderr.off("error", onPipe);
  }
  if (failure) {
    io.err(
      `${failure instanceof Error ? failure.message : String(failure)}\nInspa was stopped${somethingLeft ? "; see above for what was left in the app" : " and the files this run changed are as they were"}.\n`,
    );
    return 1;
  }
  const real = o.agent !== "fake";
  io.out(
    `\nEdit timings, ${o.edits} edits per condition, agent ${o.agent}${o.model ? ` (${o.model})` : ""}${real ? "" : " - the FAKE agent: these numbers are Inspa's own, not a model's"}\n\n`,
  );
  io.out(formatReport(results, core));
  for (const r of results) io.out(`\n[${r.condition}] as inspa doctor --timings prints them:\n\n${core.formatTimingTable([...r.rows].reverse())}`);
  if (o.json) {
    const data = {
      agent: o.agent,
      model: o.model ?? null,
      src: o.src,
      prompts: o.prompts,
      results: results.map(({ condition, edits, timings }) => ({ condition, edits, timings })),
    };
    try {
      writeFileSync(resolve(o.json), JSON.stringify(data, null, 2) + "\n", { flag: "wx" }); // a new file only: never over an existing one
      io.err(`\nWrote ${o.json}\n`);
    } catch (err) {
      io.err(`\n--json ${o.json}: could not be written (${err instanceof Error ? err.message : String(err)}). The report above is complete.\n`);
      return 1;
    }
  }
  return results.some((r) => r.edits.some((e) => !e.ok)) ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      try {
        process.stderr.write(`${err?.stack ?? err}\n`);
      } catch {
        /* the output is closed */
      }
      process.exit(1);
    },
  );
}
