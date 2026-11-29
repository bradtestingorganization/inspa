// The monthly bump of the real-world apps' pins (#229): each app of scripts/compat/real-world.json
// moves to its upstream default branch's head, in a PR of its own, so what changed upstream shows up
// as one diff. A bumped app's `verified` goes back to false until the harness runs it green again.
//
// Git only, no GitHub API (no token, no rate limit): `git ls-remote` names the head, and a shallow,
// blob-less fetch of the old and the new commit shows their trees. An app is held at its pin, with a
// reason, when its licence file at the repo root changed (or is gone), or its `dir` or lockfile is no
// longer there: those need a person to read them before the pin moves.
//
// The file is rewritten as text, only the `sha` and `verified` values of the bumped apps, so the
// diff is those lines and nothing else; the result is parsed back and compared with what it must be.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { cleanEnv } from "./prepare.mjs";
import { validateRealWorld } from "./real-world.mjs";

const SHA_RE = /^[0-9a-f]{40}$/;
/** Licence files at a repo root: LICENSE, LICENCE, LICENSE.md, LICENSE-MIT, COPYING, ... */
const LICENCE_FILE_RE = /^(licen[cs]e|copying)([.-].*)?$/i;

function runGit(cwd, args) {
  const r = spawnSync("git", ["-c", "advice.detachedHead=false", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: cleanEnv({ GIT_TERMINAL_PROMPT: "0" }),
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed (exit ${r.status}): ${`${r.stderr ?? ""}`.trim().slice(-500)}`);
  return r.stdout;
}

/** The commit the upstream's default branch (its HEAD) points at. */
export function upstreamHead(app, { git = runGit, cwd = tmpdir() } = {}) {
  const line = git(cwd, ["ls-remote", app.repo, "HEAD"])
    .split("\n")
    .find((l) => /\tHEAD$/.test(l));
  const sha = line?.split("\t")[0];
  if (!sha || !SHA_RE.test(sha)) throw new Error(`${app.repo} has no HEAD to follow`);
  return sha;
}

/** `git ls-tree` output as entries: `{ mode, type, oid, path }`. */
function parseTree(out) {
  return out
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [meta, path] = l.split("\t");
      const [mode, type, oid] = meta.split(" ");
      return { mode, type, oid, path };
    });
}

/**
 * Where an app's pin would move, and whether it may: one result per app,
 * `{ name, repo, dir, from, to, status, reason, lockfile }` where status is
 * "current" (the pin is upstream's head), "bump" (it moves to `to`) or "held" (it stays: `reason`
 * says why), and lockfile is "same", "changed" or null (no lockfile, or no bump).
 */
export function inspectApp(app, { git = runGit, log = () => {}, work = null } = {}) {
  const base = { name: app.name, repo: app.repo, dir: app.dir ?? null, from: app.sha, to: app.sha, lockfile: null, reason: null };
  let head;
  try {
    head = upstreamHead(app, { git });
  } catch (err) {
    return { ...base, status: "held", reason: `no upstream head: ${err.message}` };
  }
  if (head === app.sha) return { ...base, status: "current" };
  const held = (reason) => ({ ...base, to: head, status: "held", reason });
  const dir = work ?? mkdtempSync(join(tmpdir(), `real-world-bump-${app.name}-`));
  try {
    log(`${app.name}: ${app.sha.slice(0, 12)} -> ${head.slice(0, 12)}`);
    git(dir, ["init", "-q", "--bare"]);
    // Trees only (blobs stay on the server): enough to see which files exist and whether one changed.
    git(dir, ["fetch", "-q", "--depth", "1", "--filter=blob:none", app.repo, app.sha, head]);
    const tree = (sha, ...paths) => parseTree(git(dir, ["ls-tree", sha, "--", ...paths]));
    const licences = (sha) =>
      tree(sha)
        .filter((e) => e.type === "blob" && LICENCE_FILE_RE.test(e.path))
        .map((e) => `${e.path} ${e.oid}`)
        .sort();
    const was = licences(app.sha);
    const now = licences(head);
    const at = (sha, path) => `${app.repo}/blob/${sha}/${path}`;
    if (now.length === 0) return held(`no licence file at the repo root at ${head.slice(0, 12)}`);
    if (!isDeepStrictEqual(was, now)) {
      const files = now.map((e) => e.split(" ")[0]);
      return held(`licence file changed (${files.join(", ")}): read ${at(head, files[0])}, and pin it by hand if it is still ${app.licence}`);
    }
    if (app.dir && tree(head, app.dir).find((e) => e.path === app.dir)?.type !== "tree") return held(`${app.dir} is not in the repo at ${head.slice(0, 12)}`);
    let lockfile = null;
    if (app.lockfile) {
      const path = app.dir ? `${app.dir}/${app.lockfile}` : app.lockfile;
      const [before] = tree(app.sha, path);
      const [after] = tree(head, path);
      if (after?.type !== "blob") return held(`its lockfile ${path} is not in the repo at ${head.slice(0, 12)}`);
      lockfile = before?.oid === after.oid ? "same" : "changed";
    }
    return { ...base, to: head, status: "bump", lockfile };
  } catch (err) {
    return held(err.message);
  } finally {
    if (!work) rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Where each value of a JSON text starts and ends, by path ("apps.0.sha"). For valid JSON only:
 * the caller parses the text first.
 */
function valueSpans(text) {
  const spans = new Map();
  let i = 0;
  const ws = () => {
    while (/\s/.test(text[i] ?? "")) i++;
  };
  const string = () => {
    const start = i++;
    while (text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
    i++;
    return JSON.parse(text.slice(start, i));
  };
  const value = (path) => {
    ws();
    const start = i;
    if (text[i] === "{") {
      i++;
      ws();
      if (text[i] === "}") i++;
      else
        for (;;) {
          ws();
          const key = string();
          ws();
          i++; // :
          value([...path, key]);
          ws();
          if (text[i++] === "}") break;
        }
    } else if (text[i] === "[") {
      i++;
      ws();
      if (text[i] === "]") i++;
      else
        for (let n = 0; ; n++) {
          value([...path, n]);
          ws();
          if (text[i++] === "]") break;
        }
    } else if (text[i] === '"') string();
    else while (i < text.length && !/[\s,\]}]/.test(text[i])) i++;
    spans.set(path.join("."), [start, i]);
  };
  value([]);
  return spans;
}

/**
 * `text` (real-world.json) with every "bump" result applied: that app's `sha` becomes `to` and its
 * `verified` false. Nothing else in the text changes. Throws if the result is not exactly that.
 */
export function applyBumps(text, results) {
  const cfg = JSON.parse(text);
  const expected = structuredClone(cfg);
  const spans = valueSpans(text);
  const edits = [];
  for (const r of results.filter((x) => x.status === "bump")) {
    const index = cfg.apps.findIndex((a) => a.name === r.name);
    if (index < 0) throw new Error(`no app "${r.name}" in real-world.json`);
    if (cfg.apps[index].sha !== r.from) throw new Error(`${r.name} is pinned to ${cfg.apps[index].sha}, not ${r.from}: inspect it again`);
    if (!SHA_RE.test(r.to)) throw new Error(`${r.name}: ${r.to} is not a full commit sha`);
    Object.assign(expected.apps[index], { sha: r.to, verified: false });
    edits.push([spans.get(`apps.${index}.sha`), JSON.stringify(r.to)], [spans.get(`apps.${index}.verified`), "false"]);
  }
  let out = text;
  for (const [[start, end], replacement] of edits.sort((a, b) => b[0][0] - a[0][0])) out = out.slice(0, start) + replacement + out.slice(end);
  const after = JSON.parse(out);
  if (!isDeepStrictEqual(after, expected)) throw new Error("rewriting real-world.json changed more than the bumped shas and verified flags");
  const errors = validateRealWorld(after);
  if (errors.length) throw new Error(`the bumped real-world.json is invalid:\n${errors.map((e) => `  - ${e}`).join("\n")}`);
  return out;
}

/** The bump as a Markdown table: what the script prints, and what the monthly ticket and the bump PR carry. */
export function renderBumpReport(results) {
  const count = (s) => results.filter((r) => r.status === s).length;
  const source = (r) => `[${r.repo.replace("https://github.com/", "")}](${r.repo})${r.dir ? ` \`${r.dir}\`` : ""}`;
  const to = (r) => (r.status === "current" ? "" : `\`${r.to.slice(0, 12)}\` ([diff](${r.repo}/compare/${r.from}...${r.to}))`);
  const result = (r) => (r.status === "bump" ? "bump; verified goes back to false" : r.status === "current" ? "current" : `**held**: ${r.reason}`);
  return [
    `Real-world pins: ${count("bump")} to bump, ${count("current")} current, ${count("held")} held`,
    "",
    "| App | Source | Pinned | Upstream head | Lockfile | Result |",
    "| --- | --- | --- | --- | --- | --- |",
    ...results.map((r) => `| ${r.name} | ${source(r)} | \`${r.from.slice(0, 12)}\` | ${to(r)} | ${r.lockfile ?? ""} | ${result(r).replaceAll("|", "\\|")} |`),
  ].join("\n");
}
