// The monthly bump of the real-world pins (#229): lib/real-world-bump.mjs, bump-real-world.mjs and
// .github/workflows/compat-real-world-bump.yml. Upstreams are local git repositories and gh is a
// stand-in: nothing here reaches GitHub.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { main, parseArgs, UsageError } from "./compat/bump-real-world.mjs";
import { applyBumps, inspectApp, renderBumpReport, upstreamHead } from "./compat/lib/real-world-bump.mjs";
import { REAL_WORLD_FILE } from "./compat/lib/real-world.mjs";

const PRODUCT = fileURLToPath(new URL("..", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "compat-real-world-bump-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const fresh = () => {
  const dir = join(tmp, `d${n++}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

const app = (over = {}) => ({
  name: "demo",
  repo: "https://github.com/example/demo",
  sha: "a".repeat(40),
  licence: "MIT",
  framework: "vite-react",
  packageManager: "npm",
  lockfile: "package-lock.json",
  install: ["npm", "ci"],
  dev: ["npm", "run", "dev"],
  routes: ["/"],
  verified: false,
  ...over,
});

/** A local upstream: `commit(files)` writes (or, for null, deletes) files and commits; returns the sha. */
function upstream() {
  const dir = fresh();
  const git = (...args) => {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, encoding: "utf8" });
    if (r.status !== 0) throw new Error(r.stderr);
    return r.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  // A server lets a client fetch a commit by its sha only with this set (GitHub does), and filter its blobs.
  git("config", "uploadpack.allowAnySHA1InWant", "true");
  git("config", "uploadpack.allowFilter", "true");
  const commit = (files) => {
    for (const [path, text] of Object.entries(files)) {
      if (text === null) rmSync(join(dir, path), { recursive: true, force: true });
      else {
        mkdirSync(join(dir, path, ".."), { recursive: true });
        writeFileSync(join(dir, path), text);
      }
    }
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", "c");
    return git("rev-parse", "HEAD");
  };
  return { url: pathToFileURL(dir).href, commit };
}

const base = {
  LICENSE: "MIT License\n",
  "package-lock.json": "{}\n",
  "examples/app/package.json": "{}\n",
  "examples/app/package-lock.json": "{}\n",
  "README.md": "one\n",
};

describe("inspectApp", () => {
  it("calls an app at upstream's head current, without fetching anything", () => {
    const up = upstream();
    const head = up.commit(base);
    const calls = [];
    const git = (cwd, args) => {
      calls.push(args[0]);
      return `${head}\tHEAD\n`;
    };
    expect(inspectApp(app({ repo: up.url, sha: head }), { git })).toMatchObject({ status: "current", from: head, to: head, reason: null });
    expect(calls).toEqual(["ls-remote"]);
  });

  it("bumps an app to upstream's head, and says whether its lockfile changed", () => {
    const up = upstream();
    const old = up.commit(base);
    const same = up.commit({ "README.md": "two\n" });
    expect(upstreamHead(app({ repo: up.url }))).toBe(same);
    expect(inspectApp(app({ repo: up.url, sha: old }))).toMatchObject({ status: "bump", from: old, to: same, lockfile: "same", reason: null });
    const changed = up.commit({ "package-lock.json": '{"v":2}\n' });
    expect(inspectApp(app({ repo: up.url, sha: old }))).toMatchObject({ status: "bump", to: changed, lockfile: "changed" });
    // A monorepo app's lockfile is in its folder; an app with none has no lockfile column.
    expect(inspectApp(app({ repo: up.url, sha: old, dir: "examples/app" }))).toMatchObject({ status: "bump", lockfile: "same", dir: "examples/app" });
    expect(inspectApp(app({ repo: up.url, sha: old, dir: "examples/app", lockfile: null }))).toMatchObject({ status: "bump", lockfile: null });
  });

  it("holds an app whose licence file changed or went, or whose folder or lockfile is gone", () => {
    const up = upstream();
    const old = up.commit(base);
    up.commit({ LICENSE: "Business Source License 1.1\n" });
    const licence = inspectApp(app({ repo: up.url, sha: old }));
    expect(licence).toMatchObject({ status: "held", from: old });
    expect(licence.reason).toMatch(/^licence file changed \(LICENSE\): read file:\/\/.+\/blob\/[0-9a-f]{40}\/LICENSE, and pin it by hand if it is still MIT$/);

    const up2 = upstream();
    const old2 = up2.commit(base);
    up2.commit({ LICENSE: null, "LICENSE.md": "MIT License\n" });
    expect(inspectApp(app({ repo: up2.url, sha: old2 })).reason).toMatch(/^licence file changed \(LICENSE\.md\)/);
    up2.commit({ "LICENSE.md": null });
    expect(inspectApp(app({ repo: up2.url, sha: old2 })).reason).toMatch(/^no licence file at the repo root at [0-9a-f]{12}$/);

    const up3 = upstream();
    const old3 = up3.commit(base);
    up3.commit({ "examples/app/package-lock.json": null, "package-lock.json": null });
    expect(inspectApp(app({ repo: up3.url, sha: old3 })).reason).toMatch(/^its lockfile package-lock\.json is not in the repo at/);
    expect(inspectApp(app({ repo: up3.url, sha: old3, dir: "examples/app" })).reason).toMatch(
      /^its lockfile examples\/app\/package-lock\.json is not in the repo at/,
    );
    up3.commit({ examples: null });
    expect(inspectApp(app({ repo: up3.url, sha: old3, dir: "examples/app", lockfile: null })).reason).toMatch(/^examples\/app is not in the repo at/);
  });

  it("holds an app whose upstream cannot be read, and one whose pinned commit is gone", () => {
    const gone = inspectApp(app({ repo: pathToFileURL(join(fresh(), "nothing")).href }));
    expect(gone).toMatchObject({ status: "held" });
    expect(gone.reason).toMatch(/^no upstream head: git ls-remote/);
    const up = upstream();
    up.commit(base);
    const lost = inspectApp(app({ repo: up.url, sha: "b".repeat(40) }));
    expect(lost).toMatchObject({ status: "held" });
    expect(lost.reason).toMatch(/git fetch/);
  });
});

const cfgText = (apps) => `${JSON.stringify({ $comment: "x", schemaVersion: 1, apps }, null, 2)}\n`;

describe("applyBumps", () => {
  const A = "a".repeat(40);
  const B = "b".repeat(40);
  const C = "c".repeat(40);

  it("changes only the bumped apps' sha and verified, and keeps the file's own layout", () => {
    // One-line arrays, as real-world.json has them; a $comment that names the other app and says "sha".
    const text = [
      "{",
      '  "$comment": "the \\"sha\\" of other moves; \\"name\\": \\"other\\" is not an app",',
      '  "schemaVersion": 1,',
      '  "apps": [',
      `    { "name": "demo", "$comment": "pinned sha ${A}", "repo": "https://github.com/example/demo", "sha": "${A}", "licence": "MIT", "framework": "vite-react", "packageManager": "npm", "lockfile": "package-lock.json", "install": ["npm", "ci"], "dev": ["npm", "run", "dev"], "routes": ["/"], "verified": true },`,
      "    {",
      '      "name": "other",',
      '      "repo": "https://github.com/example/other",',
      `      "sha": "${C}",`,
      '      "licence": "MIT", "framework": "next-app", "packageManager": "npm", "lockfile": null,',
      '      "install": ["npm", "ci"], "dev": ["npm", "run", "dev"], "routes": ["/"], "verified": true',
      "    }",
      "  ]",
      "}",
      "",
    ].join("\n");
    const out = applyBumps(text, [
      { name: "demo", from: A, to: B, status: "bump" },
      { name: "other", from: C, to: C, status: "current" },
    ]);
    expect(out).toBe(text.replace(`"sha": "${A}"`, `"sha": "${B}"`).replace('"verified": true }', '"verified": false }'));
    expect(out).toContain(`pinned sha ${A}`);
    expect(JSON.parse(out).apps[1]).toMatchObject({ sha: C, verified: true });
  });

  it("refuses a result for another pin or an app that is not there, and leaves held apps alone", () => {
    const text = cfgText([app({ sha: A })]);
    expect(() => applyBumps(text, [{ name: "demo", from: C, to: B, status: "bump" }])).toThrow(/pinned to a{40}, not c{40}/);
    expect(() => applyBumps(text, [{ name: "nope", from: A, to: B, status: "bump" }])).toThrow(/no app "nope"/);
    expect(() => applyBumps(text, [{ name: "demo", from: A, to: "main", status: "bump" }])).toThrow(/not a full commit sha/);
    expect(applyBumps(text, [{ name: "demo", from: A, to: B, status: "held", reason: "x" }])).toBe(text);
  });

  it("on the real real-world.json, moves one line per bumped app", () => {
    const text = readFileSync(REAL_WORLD_FILE, "utf8");
    const cfg = JSON.parse(text);
    const [first, , third] = cfg.apps;
    const out = applyBumps(text, [
      { name: first.name, from: first.sha, to: B, status: "bump" },
      { name: third.name, from: third.sha, to: C, status: "bump" },
    ]);
    const before = text.split("\n");
    const changed = out.split("\n").flatMap((line, i) => (line === before[i] ? [] : [[before[i].trim(), line.trim()]]));
    // The sha line of each, and its verified line only when it was verified.
    const lines = (a, to) => [[`"sha": "${a.sha}",`, `"sha": "${to}",`], ...(a.verified ? [['"verified": true', '"verified": false']] : [])];
    expect(changed).toEqual([...lines(first, B), ...lines(third, C)]);
  });
});

describe("renderBumpReport", () => {
  it("is one table: what moves, with a compare link, what is current and why an app is held", () => {
    const A = "a".repeat(40);
    const B = "b".repeat(40);
    const repo = "https://github.com/example/demo";
    const text = renderBumpReport([
      { name: "demo", repo, dir: null, from: A, to: B, status: "bump", lockfile: "changed", reason: null },
      { name: "mono", repo, dir: "examples/x", from: A, to: A, status: "current", lockfile: null, reason: null },
      { name: "odd", repo, dir: null, from: A, to: B, status: "held", lockfile: null, reason: "licence file changed (LICENSE|x)" },
    ]);
    expect(text.split("\n")).toEqual([
      "Real-world pins: 1 to bump, 1 current, 1 held",
      "",
      "| App | Source | Pinned | Upstream head | Lockfile | Result |",
      "| --- | --- | --- | --- | --- | --- |",
      `| demo | [example/demo](${repo}) | \`aaaaaaaaaaaa\` | \`bbbbbbbbbbbb\` ([diff](${repo}/compare/${A}...${B})) | changed | bump; verified goes back to false |`,
      `| mono | [example/demo](${repo}) \`examples/x\` | \`aaaaaaaaaaaa\` |  |  | current |`,
      `| odd | [example/demo](${repo}) | \`aaaaaaaaaaaa\` | \`bbbbbbbbbbbb\` ([diff](${repo}/compare/${A}...${B})) |  | **held**: licence file changed (LICENSE\\|x) |`,
    ]);
  });
});

describe("bump-real-world.mjs", () => {
  it("parses its arguments", () => {
    expect(parseArgs([])).toEqual({ apps: ["all"], write: false, report: null, json: null });
    expect(parseArgs(["--apps", "excalidraw,next-*", "--write", "--report", "r.md", "--json", "r.json"])).toEqual({
      apps: ["excalidraw", "next-*"],
      write: true,
      report: "r.md",
      json: "r.json",
    });
    for (const bad of [["--apps"], ["--apps", "A b"], ["--apps", "x,"], ["--report"], ["--json", "--write"], ["--nope"]])
      expect(() => parseArgs(bad), bad.join(" ")).toThrow(UsageError);
  });

  it("says what would move, writes the table and the counts, and rewrites the file only with --write", async () => {
    const dir = fresh();
    const file = join(dir, "real-world.json");
    const A = "a".repeat(40);
    const B = "b".repeat(40);
    const text = cfgText([app({ sha: A, verified: true }), app({ name: "steady", sha: A })]);
    writeFileSync(file, text);
    const inspect = (a) => ({
      name: a.name,
      repo: a.repo,
      dir: null,
      from: a.sha,
      to: a.name === "demo" ? B : a.sha,
      status: a.name === "demo" ? "bump" : "current",
      lockfile: a.name === "demo" ? "same" : null,
      reason: null,
    });
    const printed = [];
    const deps = { file, inspect, log: () => {}, print: (t) => printed.push(t) };
    expect(await main(["--report", join(dir, "out", "bump.md"), "--json", join(dir, "out", "bump.json")], deps)).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(text);
    expect(printed.join("")).toMatch(/^Real-world pins: 1 to bump, 1 current, 0 held\n/);
    expect(readFileSync(join(dir, "out", "bump.md"), "utf8")).toBe(printed.join(""));
    expect(JSON.parse(readFileSync(join(dir, "out", "bump.json"), "utf8"))).toMatchObject({
      bump: 1,
      current: 1,
      held: 0,
      results: [{ name: "demo", to: B }, { name: "steady" }],
    });

    expect(await main(["--write", "--apps", "dem*"], deps)).toBe(0);
    const after = JSON.parse(readFileSync(file, "utf8"));
    expect(after.apps[0]).toMatchObject({ sha: B, verified: false });
    expect(after.apps[1]).toMatchObject({ sha: A });
    await expect(main(["--apps", "nope"], deps)).rejects.toThrow(/no app matches "nope"/);
  });

  it("reads the repository's own real-world.json", async () => {
    const seen = [];
    const inspect = (a) => (
      seen.push(a.name), { name: a.name, repo: a.repo, dir: null, from: a.sha, to: a.sha, status: "current", lockfile: null, reason: null }
    );
    expect(await main([], { inspect, log: () => {}, print: () => {} })).toBe(0);
    expect(seen).toEqual(JSON.parse(readFileSync(REAL_WORLD_FILE, "utf8")).apps.map((a) => a.name));
  });
});

const yml = readFileSync(join(PRODUCT, ".github", "workflows", "compat-real-world-bump.yml"), "utf8").replaceAll("\r\n", "\n");
const job = (name) => yml.slice(yml.indexOf(`\n  ${name}:\n`), name === "check" ? yml.indexOf("\n  ticket:\n") : undefined);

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

/** Runs a step's script under bash, with a stand-in gh first on the PATH that logs its arguments and answers from `answers`. */
const runStep = (name, { env = {}, answers = [], cwd = PRODUCT } = {}) =>
  new Promise((done) => {
    const dir = fresh();
    mkdirSync(join(dir, "bin"));
    const log = join(dir, "gh.log");
    const cases = answers.map(([pattern, body]) => `  *${JSON.stringify(pattern)}*) ${body} ;;`).join("\n");
    writeFileSync(join(dir, "bin", "gh"), `#!/bin/bash\necho "gh $*" >> "${log}"\ncase "$*" in\n${cases}\n  *) exit 1 ;;\nesac\n`, { mode: 0o755 });
    const files = { GITHUB_OUTPUT: join(dir, "output"), GITHUB_ENV: join(dir, "env"), GITHUB_STEP_SUMMARY: join(dir, "summary.md") };
    const child = spawn("bash", ["-e", "-c", stepScript(name)], {
      cwd,
      env: {
        ...process.env,
        PATH: [join(dir, "bin"), process.env.PATH].join(delimiter),
        RUNNER_TEMP: dir,
        GITHUB_REPOSITORY: "o/r",
        GITHUB_RUN_ID: "5",
        GITHUB_SERVER_URL: "https://github.com",
        ...files,
        ...env,
      },
    });
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    const read = (f) => (existsSync(f) ? readFileSync(f, "utf8") : "");
    child.on("close", (code) =>
      done({ code, err, dir, log: read(log), out: read(files.GITHUB_OUTPUT), env: read(files.GITHUB_ENV), summary: read(files.GITHUB_STEP_SUMMARY) }),
    );
  });

describe("the bump workflow", () => {
  it("runs monthly and on demand on GitHub's hosted runners, one run at a time, with time limits, and not in ci", () => {
    expect(yml).toMatch(/schedule:\n\s+- cron: "\d+ \d+ 1 \* \*"\n\s+workflow_dispatch:\n/);
    expect(yml).not.toMatch(/\n\s+(push|pull_request|pull_request_target|merge_group):/);
    expect(yml).toMatch(/concurrency:\n\s+group: compat-real-world-bump\n\s+cancel-in-progress: false/);
    expect(yml.match(/runs-on: ubuntu-latest/g)).toHaveLength(2);
    expect(yml).not.toMatch(/self-hosted|strategy:/);
    expect(Number(/timeout-minutes: (\d+)/.exec(job("check"))[1])).toBeLessThanOrEqual(30);
    expect(Number(/timeout-minutes: (\d+)/.exec(job("ticket"))[1])).toBeLessThanOrEqual(15);
    const ci = readFileSync(join(PRODUCT, ".github", "workflows", "ci.yml"), "utf8");
    expect(ci).not.toMatch(/bump-real-world|compat-real-world-bump/);
  });

  it("is plain YAML: two-space indents, no tabs, every job and step where the runner looks for it", () => {
    expect(yml).not.toMatch(/\t/);
    expect(
      yml
        .split("\n")
        .filter((l) => /^\S/.test(l) && !l.startsWith("#"))
        .map((l) => l.split(":")[0]),
    ).toEqual(["name", "run-name", "on", "permissions", "concurrency", "jobs"]);
    expect([...yml.matchAll(/^ {2}([a-z_-]+):$/gm)].map((m) => m[1])).toEqual(["schedule", "workflow_dispatch", "check", "ticket"]);
    for (const line of yml.split("\n")) if (line.trim() && !line.trim().startsWith("#")) expect(line.search(/\S/) % 2, line).toBe(0);
  });

  it("never pastes an expression into a script, and the job that runs the checkout's code cannot write anything", () => {
    const scripts = yml
      .split(/\n\s+run: \|\n/)
      .slice(1)
      .map((block) => block.split(/\n\s+- (?:name|uses):/)[0]);
    expect(scripts.length).toBe(2);
    for (const script of scripts) expect(script).not.toMatch(/\$\{\{/);
    for (const line of yml.match(/\n\s+(?:- )?run: [^|\n].*/g) ?? []) expect(line).not.toMatch(/\$\{\{/);
    expect(yml.slice(0, yml.indexOf("\njobs:"))).toMatch(/\npermissions:\n {2}contents: read\n/);
    expect(yml.slice(0, yml.indexOf("\njobs:"))).not.toMatch(/:\s*write\b/);
    expect(job("check")).toMatch(/permissions:\n\s+contents: read\n\s+outputs:/);
    expect(job("check")).not.toMatch(/:\s*write\b|GH_TOKEN|github\.token/);
    expect(job("check").match(/persist-credentials: false/g)).toHaveLength(1);
    expect(job("ticket")).toMatch(/permissions:\n\s+actions: read\n\s+issues: write\n/);
    expect(job("ticket")).not.toMatch(/actions\/checkout/);
    expect(job("ticket")).not.toMatch(/^\s+(node|npm|npx|sh|bash) /m);
    expect(yml).not.toMatch(/secrets\.|gh (issue|pr) |graphql/);
    expect(job("ticket").match(/repos\/(?!\$GITHUB_REPOSITORY\/)/g)).toBeNull();
  });

  it("files a ticket only when something moves or is held", () => {
    const cond = /\n\s+if: (.+)\n/.exec(job("ticket"))[1];
    const evaluate = (result, bump, held) =>
      new Function("needs", `return ${cond.replaceAll("==", "===").replaceAll("!=", "!==").replaceAll("'", '"')};`)({
        check: { result, outputs: { bump, held } },
      });
    expect(evaluate("success", "2", "0")).toBe(true);
    expect(evaluate("success", "0", "1")).toBe(true);
    expect(evaluate("success", "0", "0")).toBe(false);
    expect(evaluate("failure", "", "")).toBe(false);
    expect(job("check")).toMatch(/outputs:\n\s+bump: \$\{\{ steps\.bump\.outputs\.bump \}\}\n\s+held: \$\{\{ steps\.bump\.outputs\.held \}\}\n/);
  });

  it("runs the bump, puts its table in the job summary and its counts in the outputs", async () => {
    // The step's own script against a stand-in for bump-real-world.mjs: the real one would reach GitHub.
    const cwd = fresh();
    mkdirSync(join(cwd, "scripts", "compat"), { recursive: true });
    writeFileSync(
      join(cwd, "scripts", "compat", "bump-real-world.mjs"),
      `import fs from "node:fs"; const a = process.argv.slice(2); fs.writeFileSync(a[a.indexOf("--report") + 1], "Real-world pins: 1 to bump\\n"); fs.writeFileSync(a[a.indexOf("--json") + 1], JSON.stringify({ bump: 1, current: 5, held: 0, results: [] }));`,
    );
    const r = await runStep("the bump", { cwd });
    expect(r.code, r.err).toBe(0);
    expect(r.summary).toBe("Real-world pins: 1 to bump\n");
    expect(r.out).toBe("bump=1\nheld=0\n");
    expect(stepScript("the bump")).toContain('node scripts/compat/bump-real-world.mjs --report "$OUT/bump.md" --json "$OUT/bump.json"\n');
    expect(parseArgs(["--report", "o/bump.md", "--json", "o/bump.json"])).toMatchObject({ apps: ["all"], write: false });
    expect(job("check")).toMatch(/name: compat-real-world-bump\n\s+path: \$\{\{ runner\.temp \}\}\/compat-real-world-bump\n/);
    expect(job("ticket")).toMatch(/name: compat-real-world-bump\n\s+path: \$\{\{ runner\.temp \}\}\/compat-real-world-bump\n/);
  }, 30_000);

  it("opens one platform-lane ticket with the table and the steps, then comments on it while it is open", async () => {
    const files = fresh();
    writeFileSync(join(files, "bump.md"), "| excalidraw | ... | bump; verified goes back to false |\n");
    const env = { FILES: files, TICKET_TITLE: "compat: bump the real-world pins" };
    const opened = await runStep("open or update the bump ticket", {
      env,
      answers: [
        ["issues?state=open", "exit 0"],
        ["-f title=", "echo https://github.com/o/r/issues/9"],
      ],
    });
    expect(opened.code, opened.err).toBe(0);
    expect(opened.log).toMatch(
      /gh api repos\/o\/r\/issues -f title=compat: bump the real-world pins -F body=@.+ -f labels\[\]=todo -f labels\[\]=P3 -f labels\[\]=lane:platform --jq \.html_url/,
    );
    expect(opened.summary).toBe("real-world pins: opened https://github.com/o/r/issues/9\n");
    const body = readFileSync(join(opened.dir, "compat-real-world-bump-ticket.md"), "utf8");
    expect(body).toMatch(/\(\d{4}-\d{2}-\d{2}, \[run\]\(https:\/\/github\.com\/o\/r\/actions\/runs\/5\)\)/);
    expect(body).toContain("| excalidraw | ... | bump; verified goes back to false |");
    expect(body).toContain("`node scripts/compat/bump-real-world.mjs --write`");
    expect(body).toContain("`node scripts/compat/matrix.mjs --real-world <the bumped apps>`");
    expect(body).toContain("`python3 tools/board.py pr-open <this ticket>`");

    const commented = await runStep("open or update the bump ticket", {
      env,
      answers: [
        ["issues?state=open", "echo 12"],
        ["issues/12/comments", "echo https://github.com/o/r/issues/12#c"],
      ],
    });
    expect(commented.code, commented.err).toBe(0);
    expect(commented.log).toMatch(/gh api repos\/o\/r\/issues\/12\/comments -F body=@/);
    expect(commented.log).not.toMatch(/-f title=/);
    expect(commented.summary).toBe("real-world pins: commented on the open ticket #12\n");
  }, 30_000);
});
