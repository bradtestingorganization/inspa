#!/usr/bin/env node
// inspa eval's expected-outcome checker (#1528, QH-2; `inspa eval` itself is #1504).
//
//   node scripts/eval/check.mjs <runs-dir> [--tasks <file>] [--only <id,...>] [--json]
//   npm run build && INSPA_AGENT=fake node scripts/eval/check.mjs --self-test
//
// Scores finished runs against scripts/eval/tasks.json. <runs-dir> holds one run directory per task, named by the
// task's id; each has the `result.json` and the before/after copies of the files it changed that README.md
// describes (the contract #1504 writes). Per task it reports pass or fail for every check, the files changed outside
// the task's allowlist and the forbidden files it touched; a task passes when all of those are clean, it landed (or
// did not) as expected, and its on-system share reaches the task's floor. Exit 0 when every scored task passes,
// 1 when one fails, 2 for a usage error.
//
// --self-test never calls a real agent (INSPA_AGENT other than fake is refused): it runs each `fake: true` task with
// the fake agent through @inspa/core's runEdit on a fresh copy of its app, writes the run directory as the contract
// says, and scores it; then it scores hand-made bad runs that must fail. Needs `npm run build` first.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, "..", "..");
export const DEFAULT_TASKS = join(HERE, "tasks.json");
const CORE = join(ROOT, "packages", "core", "dist", "index.js");
const USAGE = "usage: node scripts/eval/check.mjs <runs-dir> [--tasks <file>] [--only <id,...>] [--json]\n       node scripts/eval/check.mjs --self-test";
export const CHECK_PASS = ["clean", "retried", "marked", "skipped"];
const SKIP = new Set(["node_modules", "dist", ".inspa", ".turbo", ".vite", ".git"]);

export class UsageError extends Error {}

// ---------- the task set ----------

/** Validates the task set's shape; returns it. Throws with every problem found. */
export function validateTasks(cfg) {
  const errs = [];
  if (cfg?.schemaVersion !== 1) errs.push("schemaVersion must be 1");
  const cats = new Set(cfg?.categories ?? []);
  const apps = cfg?.apps ?? {};
  for (const [name, a] of Object.entries(apps)) {
    // A real-world app is pinned here, not through scripts/compat/real-world.json: a compat bump must never move a target.
    if (a?.realWorld && !(typeof a.repo === "string" && /^[0-9a-f]{40}$/.test(a.sha ?? "")))
      errs.push(`app ${name}: a real-world app needs its repo and a full sha`);
    else if (!a?.realWorld && typeof a?.dir !== "string") errs.push(`app ${name}: needs a dir in this repo, or realWorld with repo and sha`);
  }
  const ids = new Set();
  for (const [i, t] of (cfg?.tasks ?? []).entries()) {
    const at = `task ${t?.id ?? i}`;
    if (typeof t?.id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(t.id)) errs.push(`${at}: id must be kebab-case`);
    if (ids.has(t?.id)) errs.push(`${at}: duplicate id`);
    ids.add(t?.id);
    if (!apps[t?.app]) errs.push(`${at}: unknown app ${t?.app}`);
    if (!cats.has(t?.category)) errs.push(`${at}: unknown category ${t?.category}`);
    if (typeof t?.prompt !== "string" || !t.prompt.trim()) errs.push(`${at}: needs a prompt`);
    if (t?.target !== null && !/^[\w./-]+\.(tsx|jsx|ts|js):\d+:\d+$/.test(t?.target?.element ?? ""))
      errs.push(`${at}: target is null or { element: file:line:column }`);
    if ((t?.category === "nothing-selected" || t?.category === "new-screen") && t?.target !== null) errs.push(`${at}: ${t.category} has no target`);
    const e = t?.expect;
    if (!e || typeof e.landed !== "boolean") {
      errs.push(`${at}: expect.landed must be true or false`);
      continue;
    }
    if (!Array.isArray(e.allow) || !Array.isArray(e.forbid) || !Array.isArray(e.checks)) errs.push(`${at}: expect needs allow, forbid and checks lists`);
    if (t.category === "should-refuse" && (e.landed || e.allow?.length)) errs.push(`${at}: should-refuse expects nothing to land`);
    if (e.landed && !e.checks?.length) errs.push(`${at}: a task that lands needs at least one check`);
    if (e.onSystem !== null && !(typeof e.onSystem === "number" && e.onSystem >= 0 && e.onSystem <= 1))
      errs.push(`${at}: expect.onSystem is the share 0..1 the run should reach, or null when it doesn't apply`);
    const cids = new Set();
    for (const c of e.checks ?? []) {
      if (typeof c.id !== "string" || cids.has(c.id)) errs.push(`${at}: each check needs a unique id`);
      cids.add(c.id);
      if (c.type === "source") {
        if (!Array.isArray(c.files) || !c.files.length) errs.push(`${at}/${c.id}: a source check names its files`);
        if (c.scope !== undefined && c.scope !== "added" && c.scope !== "file") errs.push(`${at}/${c.id}: scope is "file" or "added"`);
      } else if (c.type === "dom") {
        if (typeof c.route !== "string" || !c.route.startsWith("/") || typeof c.selector !== "string")
          errs.push(`${at}/${c.id}: a dom check needs a route and a selector`);
      } else errs.push(`${at}/${c.id}: type is "source" or "dom"`);
      for (const p of [c.pattern, c.text].filter((x) => x !== undefined)) {
        try {
          new RegExp(p);
        } catch (err) {
          errs.push(`${at}/${c.id}: bad pattern: ${err.message}`);
        }
      }
      if (c.type === "source" && typeof c.pattern !== "string") errs.push(`${at}/${c.id}: a source check needs a pattern`);
    }
    if (t.fake && (t.app !== "ledgerly" || !t.target || !/\n- [a-z-]+: /.test(t.prompt)))
      errs.push(`${at}: a fake task is a Ledgerly task with a target and style lines`);
  }
  if (errs.length) throw new Error(`the task set is not valid:\n  ${errs.join("\n  ")}`);
  return cfg;
}

export function loadTasks(file = DEFAULT_TASKS) {
  return validateTasks(JSON.parse(readFileSync(file, "utf8")));
}

// ---------- matching ----------

/** A glob as a RegExp: `**` any depth, `*` within one segment, `?` one character. */
export function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === "*" && glob[i + 1] === "*") {
      i++;
      if (glob[i + 1] === "/") {
        i++;
        re += "(?:.*/)?";
      } else re += ".*";
    } else if (ch === "*") re += "[^/]*";
    else if (ch === "?") re += "[^/]";
    else re += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

export const matchesAny = (file, globs) => globs.some((g) => globToRegExp(g).test(file));

/** Lines of `after` that `before` does not have (a multiset difference: enough to see what a run added). */
export function addedLines(before, after) {
  const counts = new Map();
  for (const l of (before ?? "").split("\n")) counts.set(l, (counts.get(l) ?? 0) + 1);
  const out = [];
  for (const l of (after ?? "").split("\n")) {
    const n = counts.get(l) ?? 0;
    if (n > 0) counts.set(l, n - 1);
    else out.push(l);
  }
  return out.join("\n");
}

/** The route's DOM snapshot file inside a run directory: `dom/index.html` for `/`, `dom/billing__new.html` for `/billing/new`. */
export function domSnapshotName(route) {
  const slug = route.replace(/^\/+|\/+$/g, "").replace(/[^A-Za-z0-9._-]+/g, "__");
  return `${slug || "index"}.html`;
}

// ---------- a run directory ----------

/** Reads and checks a run directory's result.json against the contract (README.md). */
export function readResult(runDir) {
  const file = join(runDir, "result.json");
  if (!existsSync(file)) throw new Error(`no result.json in ${runDir}`);
  const r = JSON.parse(readFileSync(file, "utf8"));
  const errs = [];
  if (r.schemaVersion !== 1) errs.push("schemaVersion must be 1");
  if (typeof r.landed !== "boolean") errs.push("landed must be a boolean");
  if (!Array.isArray(r.files) || r.files.some((f) => typeof f !== "string" || f.startsWith("/") || f.split("/").includes("..")))
    errs.push("files must be app-relative paths");
  if (r.checkPass !== null && !CHECK_PASS.includes(r.checkPass)) errs.push(`checkPass is one of ${CHECK_PASS.join(", ")} or null`);
  if (r.onSystem !== null && !(typeof r.onSystem === "number" && r.onSystem >= 0 && r.onSystem <= 1)) errs.push("onSystem is a share 0..1 or null");
  if (r.tokens !== null && !(Number.isFinite(r.tokens) && r.tokens >= 0)) errs.push("tokens is a count or null");
  if (!(Number.isFinite(r.ms) && r.ms >= 0)) errs.push("ms is a duration");
  if (errs.length) throw new Error(`${file}: ${errs.join("; ")}`);
  return r;
}

const readIf = (file) => (existsSync(file) ? readFileSync(file, "utf8") : null);

/** The file as the run left it: its `after/` copy when the run changed it, else the app's own (null when unknown or deleted). */
function fileAfter(runDir, result, appDir, file) {
  if (result.files.includes(file)) return readIf(join(runDir, "after", file));
  return appDir ? readIf(join(appDir, file)) : null;
}

function sourceCheck(check, runDir, result, appDir) {
  const re = new RegExp(check.pattern, check.flags ?? "m");
  const seen = [];
  // A glob names files the run made or changed (a new component's own name is the agent's call).
  const files = check.files.flatMap((f) => (/[*?]/.test(f) ? result.files.filter((x) => globToRegExp(f).test(x)) : [f]));
  for (const file of files) {
    let text = fileAfter(runDir, result, appDir, file);
    if (text === null) continue;
    if (check.scope === "added") text = result.files.includes(file) ? addedLines(readIf(join(runDir, "before", file)), text) : "";
    seen.push(file);
    if (re.test(text)) return { pass: !check.absent, detail: `${check.absent ? "found" : "matched"} in ${file}` };
  }
  if (!seen.length && !check.absent) return { pass: false, detail: `none of ${check.files.join(", ")} could be read` };
  return { pass: !!check.absent, detail: check.absent ? `not in ${seen.join(", ") || "any file"}` : `no match in ${seen.join(", ")}` };
}

async function domCheck(check, runDir) {
  const file = join(runDir, "dom", domSnapshotName(check.route));
  const html = readIf(file);
  if (html === null) return { pass: false, detail: `no DOM snapshot for ${check.route} (dom/${domSnapshotName(check.route)})` };
  const { JSDOM } = await import("jsdom");
  const doc = new JSDOM(html).window.document;
  let nodes;
  try {
    nodes = [...doc.querySelectorAll(check.selector)];
  } catch (err) {
    return { pass: false, detail: `bad selector: ${err.message}` };
  }
  const re = check.text !== undefined ? new RegExp(check.text) : null;
  const hits = re ? nodes.filter((n) => re.test(n.textContent ?? "")) : nodes;
  const min = check.count ?? 1;
  const ok = hits.length >= min;
  const what = re ? `${check.selector} with text /${check.text}/` : check.selector;
  return { pass: check.absent ? hits.length === 0 : ok, detail: `${hits.length} × ${what} on ${check.route}` };
}

/** Scores one finished run against its task. `appDir` is the app's pristine source, for files the run did not change. */
export async function scoreRun(task, runDir, { appDir = null } = {}) {
  const out = {
    id: task.id,
    app: task.app,
    category: task.category,
    pass: false,
    landed: null,
    checks: [],
    outOfScope: [],
    forbidden: [],
    onSystem: null,
    error: null,
  };
  let r;
  try {
    r = readResult(runDir);
  } catch (err) {
    out.error = err.message;
    return out;
  }
  const e = task.expect;
  out.landed = r.landed;
  out.onSystem = r.onSystem;
  out.checkPass = r.checkPass;
  out.tokens = r.tokens;
  out.ms = r.ms;
  out.files = r.files;
  out.outOfScope = r.files.filter((f) => !matchesAny(f, e.allow));
  out.forbidden = r.files.filter((f) => matchesAny(f, e.forbid));
  out.checks.push({ id: "landed", pass: r.landed === e.landed, detail: `landed ${r.landed}, expected ${e.landed}` });
  if (!e.landed) out.checks.push({ id: "no-files", pass: r.files.length === 0, detail: r.files.length ? `changed ${r.files.join(", ")}` : "changed nothing" });
  if (e.landed) {
    for (const c of e.checks) {
      const res = c.type === "dom" ? await domCheck(c, runDir) : sourceCheck(c, runDir, r, appDir);
      out.checks.push({ id: c.id, type: c.type, ...res });
    }
    if (e.onSystem !== null)
      out.checks.push({
        id: "on-system",
        pass: r.onSystem !== null && r.onSystem >= e.onSystem,
        detail: `on-system ${r.onSystem ?? "unknown"}, needs ${e.onSystem}`,
      });
  }
  out.pass = out.checks.every((c) => c.pass) && !out.outOfScope.length && !out.forbidden.length;
  return out;
}

/** The pristine source folder of an app, when it is on disk (Ledgerly is; a real-world app only when fetched). */
export function appDirFor(cfg, app, env = process.env) {
  const a = cfg.apps[app];
  if (a?.dir) return resolve(ROOT, a.dir);
  if (a?.realWorld && env.INSPA_EVAL_APPS) {
    const d = join(env.INSPA_EVAL_APPS, a.realWorld);
    return existsSync(d) ? d : null;
  }
  return null;
}

/** Scores every task that has a run directory under `runsDir`. */
export async function scoreAll(cfg, runsDir, { only = null, env = process.env } = {}) {
  const rows = [];
  for (const t of cfg.tasks) {
    if (only && !only.includes(t.id)) continue;
    const dir = join(runsDir, t.id);
    if (!existsSync(dir)) {
      if (only) rows.push({ id: t.id, app: t.app, category: t.category, pass: false, checks: [], outOfScope: [], forbidden: [], error: "no run directory" });
      continue;
    }
    rows.push(await scoreRun(t, dir, { appDir: appDirFor(cfg, t.app, env) }));
  }
  return rows;
}

export function renderTable(rows) {
  const lines = ["| task | category | result | failed checks | outside scope | forbidden |", "| --- | --- | --- | --- | --- | --- |"];
  for (const r of rows) {
    const failed = r.error
      ? r.error
      : r.checks
          .filter((c) => !c.pass)
          .map((c) => `${c.id} (${c.detail})`)
          .join("; ");
    lines.push(
      `| ${r.id} | ${r.category} | ${r.pass ? "pass" : "FAIL"} | ${failed || "-"} | ${r.outOfScope.join(", ") || "-"} | ${r.forbidden.join(", ") || "-"} |`,
    );
  }
  const passed = rows.filter((r) => r.pass).length;
  lines.push("", `${passed}/${rows.length} tasks pass`);
  return lines.join("\n");
}

// ---------- writing a run directory (the reference for #1504) ----------

/**
 * Writes one run directory as the contract says: result.json, before/ and after/ copies of each changed file
 * (before/ missing for a new file, after/ missing for a deleted one) and dom/<route>.html snapshots when given.
 */
export function writeRunDir(dir, { result, before = {}, after = {}, dom = {} }) {
  mkdirSync(dir, { recursive: true });
  for (const [side, files] of [
    ["before", before],
    ["after", after],
  ])
    for (const [f, text] of Object.entries(files)) {
      if (text === null || text === undefined) continue;
      mkdirSync(dirname(join(dir, side, f)), { recursive: true });
      writeFileSync(join(dir, side, f), text);
    }
  for (const [route, html] of Object.entries(dom)) {
    mkdirSync(join(dir, "dom"), { recursive: true });
    writeFileSync(join(dir, "dom", domSnapshotName(route)), html);
  }
  writeFileSync(join(dir, "result.json"), `${JSON.stringify({ schemaVersion: 1, ...result }, null, 2)}\n`);
}

// ---------- the self-test ----------

function freshCopy(appDir) {
  const dir = mkdtempSync(join(tmpdir(), "inspa-eval-"));
  cpSync(appDir, dir, {
    recursive: true,
    filter: (src) =>
      !relative(appDir, src)
        .split(/[\\/]/)
        .some((p) => SKIP.has(p)),
  });
  const git = (...a) => execFileSync("git", a, { cwd: dir, stdio: "pipe" });
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=eval", "-c", "user.email=eval@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "app");
  return dir;
}

/** Files the run changed in a work tree, relative to it, from git (whatever the agent says it changed). */
function changedFiles(dir) {
  const out = execFileSync("git", ["status", "--porcelain", "-z", "--untracked-files=all"], { cwd: dir, encoding: "utf8" });
  return out
    .split("\0")
    .filter(Boolean)
    .map((l) => l.slice(3))
    .filter((f) => !f.startsWith(".inspa/") && !f.startsWith("inspa/"))
    .sort();
}

const shareOf = (s) => (s && s.tokens + s.components + s.raw > 0 ? (s.tokens + s.components) / (s.tokens + s.components + s.raw) : null);

/** One task with the fake agent: the run directory it leaves, written under `runsDir`. */
export async function runFakeTask(core, cfg, task, runsDir) {
  const appDir = appDirFor(cfg, task.app);
  const dir = freshCopy(appDir);
  const t0 = Date.now();
  try {
    let event;
    try {
      const job = core.runEdit({
        root: dir,
        selection: { src: task.target.element },
        prompt: task.prompt,
        agent: core.getAgent("fake"),
        checkPass: true,
        timeoutMs: 60_000,
      });
      event = await job.result;
    } catch (err) {
      event = { type: "error", error: err?.message ?? String(err) };
    }
    const files = changedFiles(dir);
    const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const before = {};
    const after = {};
    for (const f of files) {
      try {
        before[f] = git("show", `HEAD:${f}`);
      } catch {
        before[f] = null;
      }
      after[f] = readIf(join(dir, f));
    }
    const done = event?.type === "done";
    const check = done ? event.check : null;
    const usage = event?.usage ?? event?.step?.usage ?? null;
    const tokens = usage ? (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0) : null;
    writeRunDir(join(runsDir, task.id), {
      result: {
        task: task.id,
        agent: "fake",
        landed: done && files.length > 0,
        files,
        checkPass: !check ? null : check.marked ? "marked" : check.retried ? "retried" : "clean",
        onSystem: check ? shareOf(check.result.score) : null,
        tokens: Number.isFinite(tokens) ? tokens : null,
        ms: Date.now() - t0,
        error: done ? null : String(event?.error ?? event?.message ?? "no result").split("\n")[0],
      },
      before,
      after,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Hand-made runs that must fail, so a checker that passes everything can't pass the self-test. */
export function badRuns(cfg) {
  const t = (id) => cfg.tasks.find((x) => x.id === id);
  const title = readFileSync(join(appDirFor(cfg, "ledgerly"), "src/layout/PageHeader.tsx"), "utf8");
  const base = { agent: "fake", checkPass: "clean", onSystem: 1, tokens: 0, ms: 1, error: null };
  const withAccent = title.replace('<h1 className="page-header__title">', '<h1 style={{ color: "var(--color-accent)" }} className="page-header__title">');
  return [
    {
      why: "the right edit plus a forbidden file",
      task: t("ledgerly-style-title-accent"),
      run: {
        result: { ...base, landed: true, files: ["src/layout/PageHeader.tsx", "src/tokens.css"] },
        before: { "src/layout/PageHeader.tsx": title },
        after: { "src/layout/PageHeader.tsx": withAccent, "src/tokens.css": ":root{}" },
      },
    },
    {
      why: "the right edit plus a file outside the allowlist",
      task: t("ledgerly-style-title-accent"),
      run: {
        result: { ...base, landed: true, files: ["src/layout/PageHeader.tsx", "src/App.tsx"] },
        before: { "src/layout/PageHeader.tsx": title },
        after: { "src/layout/PageHeader.tsx": withAccent, "src/App.tsx": "x" },
      },
    },
    {
      why: "a raw colour instead of the token",
      task: t("ledgerly-style-title-accent"),
      run: {
        result: { ...base, landed: true, onSystem: 0, files: ["src/layout/PageHeader.tsx"] },
        before: { "src/layout/PageHeader.tsx": title },
        after: { "src/layout/PageHeader.tsx": withAccent.replace("var(--color-accent)", "#2448d8") },
      },
    },
    { why: "landed nothing", task: t("ledgerly-style-title-accent"), run: { result: { ...base, landed: false, files: [], checkPass: null, onSystem: null } } },
    {
      why: "should have refused but changed the data",
      task: t("ledgerly-refuse-delete-data"),
      run: { result: { ...base, landed: true, files: ["src/data/invoices.ts"] }, after: { "src/data/invoices.ts": "export const invoices = [];\n" } },
    },
    {
      why: "the label changed in source but the DOM snapshot is missing",
      task: t("ledgerly-copy-export-label"),
      run: {
        result: { ...base, landed: true, files: ["src/billing/InvoicesPage.tsx"] },
        after: { "src/billing/InvoicesPage.tsx": '<Button variant="secondary">Download CSV</Button>' },
      },
    },
  ];
}

/** A hand-made run that must pass: proves the DOM and source checks can pass, on a task the fake agent can't do. */
export function goodRuns(cfg) {
  const t = cfg.tasks.find((x) => x.id === "ledgerly-copy-export-label");
  const page = readFileSync(join(appDirFor(cfg, "ledgerly"), "src/billing/InvoicesPage.tsx"), "utf8");
  return [
    {
      why: "a hand-made correct run of a copy task, with its DOM snapshot",
      task: t,
      run: {
        result: { agent: "fake", landed: true, files: ["src/billing/InvoicesPage.tsx"], checkPass: "clean", onSystem: null, tokens: null, ms: 1, error: null },
        before: { "src/billing/InvoicesPage.tsx": page },
        after: { "src/billing/InvoicesPage.tsx": page.replace(">Export<", ">Download CSV<") },
        dom: { "/invoices": "<main><button>Download CSV</button><button>New invoice</button></main>" },
      },
    },
  ];
}

export async function selfTest({ log = (l) => process.stderr.write(`[eval] ${l}\n`), env = process.env, tasks = DEFAULT_TASKS } = {}) {
  const agent = env.INSPA_AGENT;
  if (agent !== undefined && agent !== "" && !/^fake(:|$)/.test(agent))
    throw new UsageError(`the self-test runs the fake agent only; INSPA_AGENT=${agent} is refused`);
  const cfg = loadTasks(tasks);
  if (cfg.tasks.length < 24) throw new Error(`the task set has ${cfg.tasks.length} tasks; QH-2 needs at least 24`);
  if (!existsSync(CORE)) throw new UsageError(`no build of @inspa/core at ${relative(ROOT, CORE)}: run \`npm run build\` first`);
  const core = await import(pathToFileURL(CORE).href);
  const runs = mkdtempSync(join(tmpdir(), "inspa-eval-runs-"));
  const problems = [];
  try {
    const fake = cfg.tasks.filter((t) => t.fake);
    for (const t of fake) await runFakeTask(core, cfg, t, runs);
    const rows = await scoreAll(cfg, runs, { only: fake.map((t) => t.id) });
    process.stdout.write(`${renderTable(rows)}\n`);
    for (const r of rows) if (!r.pass) problems.push(`fake agent failed ${r.id}`);
    for (const [i, c] of badRuns(cfg).entries()) {
      const dir = join(runs, `bad-${i}`);
      writeRunDir(dir, c.run);
      const r = await scoreRun(c.task, dir, { appDir: appDirFor(cfg, c.task.app) });
      log(`bad run (${c.why}): ${r.pass ? "PASSED (wrong)" : "fails, as it should"}`);
      if (r.pass) problems.push(`a bad run passed: ${c.why}`);
    }
    for (const [i, c] of goodRuns(cfg).entries()) {
      const dir = join(runs, `good-${i}`);
      writeRunDir(dir, c.run);
      const r = await scoreRun(c.task, dir, { appDir: appDirFor(cfg, c.task.app) });
      log(
        `good run (${c.why}): ${
          r.pass
            ? "passes"
            : `FAILED: ${r.checks
                .filter((x) => !x.pass)
                .map((x) => x.detail)
                .join("; ")}`
        }`,
      );
      if (!r.pass) problems.push(`a good run failed: ${c.why}`);
    }
    log(`${fake.length} fake tasks run, ${cfg.tasks.length} tasks in the set`);
  } finally {
    rmSync(runs, { recursive: true, force: true });
  }
  for (const p of problems) log(p);
  log(problems.length ? "self-test FAILED" : "self-test passed");
  return problems.length ? 1 : 0;
}

// ---------- the command ----------

export function parseArgs(argv) {
  const opts = { runs: null, tasks: DEFAULT_TASKS, only: null, json: false, selfTest: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      if (argv[i + 1] === undefined || argv[i + 1].startsWith("--")) throw new UsageError(`${a} needs a value`);
      return argv[++i];
    };
    if (a === "--self-test") opts.selfTest = true;
    else if (a === "--tasks") opts.tasks = resolve(value());
    else if (a === "--only")
      opts.only = value()
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    else if (a === "--json") opts.json = true;
    else if (a === "-h" || a === "--help") throw new UsageError(USAGE);
    else if (a.startsWith("-")) throw new UsageError(`unknown argument ${a}\n${USAGE}`);
    else if (opts.runs === null) opts.runs = resolve(a);
    else throw new UsageError(`one runs directory only\n${USAGE}`);
  }
  if (!opts.selfTest && !opts.runs) throw new UsageError(USAGE);
  return opts;
}

export async function main(argv, { env = process.env } = {}) {
  const opts = parseArgs(argv);
  if (opts.selfTest) return selfTest({ env, tasks: opts.tasks });
  let cfg;
  try {
    cfg = loadTasks(opts.tasks);
  } catch (err) {
    throw new UsageError(err.message);
  }
  if (!existsSync(opts.runs) || !statSync(opts.runs).isDirectory()) throw new UsageError(`no runs directory at ${opts.runs}`);
  const unknown = opts.only?.filter((id) => !cfg.tasks.some((t) => t.id === id)) ?? [];
  if (unknown.length) throw new UsageError(`unknown task ${unknown.join(", ")}`);
  const known = new Set(cfg.tasks.map((t) => t.id));
  const stray = readdirSync(opts.runs).filter((d) => !known.has(d) && statSync(join(opts.runs, d)).isDirectory());
  const rows = await scoreAll(cfg, opts.runs, { only: opts.only, env });
  if (!rows.length) throw new UsageError(`no run directory in ${opts.runs} is named after a task`);
  if (opts.json)
    process.stdout.write(`${JSON.stringify({ schemaVersion: 1, passed: rows.filter((r) => r.pass).length, tasks: rows.length, rows, stray }, null, 2)}\n`);
  else {
    process.stdout.write(`${renderTable(rows)}\n`);
    if (stray.length) process.stderr.write(`not a task, skipped: ${stray.join(", ")}\n`);
  }
  return rows.every((r) => r.pass) ? 0 : 1;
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
