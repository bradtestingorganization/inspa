/**
 * Find this project's dev server among the servers already running on this machine (#1427).
 * The contract is in the header of ./index.ts.
 */
import { existsSync, readdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { DEFAULT_PORTS, nodeDetectFs, type DetectedProject, type DetectFs } from "../detect/index.js";
import { CLIENT_PATH } from "../proxy/inject.js";
import { listenersFor, nextHomeOnWindows, platformOwnerLookup, type OwnerLookup } from "./owner.js";
import { httpProbe, LOCAL_HOSTS, originOf, type Probe, type ProbeResponse } from "./probe.js";

/** How many ports after a base port are tried: a dev server that finds its port busy takes the next one. */
export const PORT_FALLBACKS = 4;

export type CheckVerdict =
  /** Nothing answers HTTP there. */
  | "no-answer"
  /** Something answers, but not with an HTML page. */
  | "not-html"
  /** Inspa's own proxy (../proxy): attaching to it would proxy the proxy. */
  | "inspa"
  /** It is another app's server: its process runs outside the project, or the fingerprint does not match. */
  | "other-project"
  /** A server of this folder found off the usual ports (#1569) that does not answer like its dev server (an API, Storybook). */
  | "not-dev-server"
  /**
   * A dev server whose process runs in this app, but which could not be proven to serve this checkout's files
   * (#1569, #1662): a Vite server that does not hand out this root's package.json (`vite ../copy` run from here,
   * `fs.deny`, a `base`), or a Next/webpack server off the usual ports. Not attached to; the caller says so.
   */
  | "unconfirmed"
  /** This project's dev server. */
  | "accepted";

/** What was found at one address, and why it was or was not accepted. */
export interface ServerCheck {
  url: string;
  host: string;
  port: number;
  verdict: CheckVerdict;
  /** One sentence, fit to show to the user. */
  reason: string;
  /** How the verdict on ownership was reached; null when it never got that far. */
  verifiedBy: "cwd" | "fingerprint" | null;
  /** The listening process and its working directory, where the platform gave them. */
  pid: number | null;
  cwd: string | null;
}

/** A dev server Inspa did not start. `stop()` does nothing: it is the developer's process. */
export interface AttachedDevServer {
  kind: "attached";
  owned: false;
  url: string;
  host: string;
  port: number;
  pid: number | null;
  verifiedBy: "cwd" | "fingerprint";
  /** Why this server was accepted as the project's. */
  reason: string;
  stop(): Promise<void>;
}

/** A server of this app's own folder, off the usual ports, that Inspa could not confirm serves this folder (#1569). */
export interface UnconfirmedServer {
  url: string;
  port: number;
  pid: number;
  /** Why it could not be confirmed, one clause. */
  why: string;
}

export interface FindResult {
  server: AttachedDevServer | null;
  /** Why `server` was accepted, or why there is none (names every server that was turned down). */
  reason: string;
  /** Every address that was tried, in order. */
  checked: ServerCheck[];
  /** Servers of this folder off the usual ports that could not be confirmed (Next, Vite with `fs.deny`, a `base`, HTTPS). */
  unconfirmed?: UnconfirmedServer[];
}

export interface FindOptions {
  /**
   * Ports to try instead of `candidatePorts(project)` and the ports this project's processes listen
   * on (`projectPorts`). Given, only these are tried.
   */
  ports?: readonly number[];
  hosts?: readonly string[];
  /** Per-request timeout (default 1500 ms). */
  timeoutMs?: number;
  /** Default: process.platform. Decides whether the working-directory check exists (not on win32). */
  platform?: NodeJS.Platform;
  /** Replaces the platform's listener lookup. `null`: there is none, use the fingerprint. */
  owners?: OwnerLookup | null;
  /** Where there is no `owners`: the folder a Next server on this port was installed in. Default: asks Windows. */
  nextHome?: (port: number) => Promise<string | null>;
  probe?: Probe;
  /** Reads the project's own index.html for the fingerprint (default: the real file system). */
  fs?: DetectFs;
}

/**
 * The ports to look at, in order: the detected port and the ones a busy port pushes the server to,
 * then the same for the framework's default port. An unknown framework has only its detected port.
 */
export function candidatePorts(project: DetectedProject, fallbacks = PORT_FALLBACKS): number[] {
  const bases: number[] = [];
  if (project.port !== null) bases.push(project.port);
  if (project.framework !== "unknown") {
    bases.push(DEFAULT_PORTS[project.framework]);
    if (project.framework === "remix") bases.push(3000);
  }
  const out: number[] = [];
  for (const base of bases) {
    for (let p = base; p <= base + fallbacks && p <= 65535; p++) if (!out.includes(p)) out.push(p);
  }
  return out;
}

/**
 * The ports that processes running in the project's own root folder (not a folder below it) listen on, lowest first (#1569): a dev
 * server that a busy port pushed far up, or that was started on a port of its own (`--port 4000`), by
 * any package manager. Empty where the platform cannot tell (Windows, no lsof/ss). Never throws.
 */
export async function projectPorts(project: DetectedProject, owners: OwnerLookup | null): Promise<number[]> {
  return [...new Set((await projectListeners(project, owners)).map((l) => l.port))].sort((a, b) => a - b);
}

/** `projectPorts` with the pid of each listener. */
export async function projectListeners(project: DetectedProject, owners: OwnerLookup | null): Promise<{ port: number; pid: number }[]> {
  if (!owners?.allListeners) return [];
  try {
    const all = (await owners.allListeners()).filter((l) => l.pid !== process.pid);
    const pids = [...new Set(all.map((l) => l.pid))];
    if (!pids.length) return [];
    const cwds = owners.cwdsOf
      ? await owners.cwdsOf(pids)
      : new Map(
          (await Promise.all(pids.map(async (pid) => [pid, await owners.cwdOf(pid)] as const))).filter((e): e is readonly [number, string] => e[1] !== null),
        );
    // Exactly this app's root: a folder below it can be another checkout or app (#1569 QA).
    const ours = new Set(
      pids.filter((pid) => {
        const cwd = cwds.get(pid);
        return cwd !== undefined && isSameDir(cwd, project.dir);
      }),
    );
    const seen = new Set<string>();
    return all
      .filter((l) => ours.has(l.pid) && !seen.has(`${l.port} ${l.pid}`) && seen.add(`${l.port} ${l.pid}`))
      .map((l) => ({ port: l.port, pid: l.pid }))
      .sort((a, b) => a.port - b.port);
  } catch {
    return [];
  }
}

function realDir(dir: string): string {
  try {
    return realpathSync.native(dir);
  } catch {
    return path.resolve(dir);
  }
}

/** True when `a` and `b` are one folder, after symlinks. */
export function isSameDir(a: string, b: string): boolean {
  return realDir(a) === realDir(b);
}

/**
 * True when a process running in `cwd` runs this app (#1569 QA): `cwd` is the app's root, or a folder below it
 * that belongs to no other app or checkout on the way (no `package.json` and no `.git` between them). A nested
 * git worktree (`.claude/worktrees/feat`), a copy of the app or a sub-app below the root is another project.
 */
export function belongsTo(cwd: string, root: string, exists: (p: string) => boolean = existsSync): boolean {
  if (!isInside(cwd, root)) return false;
  const top = realDir(root);
  for (let dir = realDir(cwd); dir !== top; dir = path.dirname(dir)) {
    if (exists(path.join(dir, "package.json")) || exists(path.join(dir, ".git"))) return false;
    if (path.dirname(dir) === dir) return false;
  }
  return true;
}

/** True when `dir` is `root` or a folder inside it. Both are resolved through symlinks first. */
export function isInside(dir: string, root: string): boolean {
  const rel = path.relative(realDir(root), realDir(dir));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

const isHtml = (res: ProbeResponse) => /^(text\/html|application\/xhtml\+xml)\b/.test(res.contentType);

/** `src` of each `<script type="module">` in an HTML source that is a plain path (no template syntax). */
function moduleScripts(html: string): string[] {
  const out: string[] = [];
  for (const m of html.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<script\b[^>]*>/gi)) {
    const tag = m[0];
    const src = tag.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1];
    if (src && /\btype\s*=\s*["']module["']/i.test(tag) && !/[%<>{}]/.test(src)) out.push(src);
  }
  return out;
}

const VITE_FAMILY: ReadonlyArray<DetectedProject["framework"]> = ["vite", "react-router", "remix", "astro"];

/**
 * Does the server at `origin` serve this project, judged by what it serves alone? Two steps: it must
 * be the project's framework (a URL or marker only that framework's dev server has), and when the
 * project has its own index.html, the page must load the entry scripts that file names.
 */
export async function fingerprint(
  project: DetectedProject,
  origin: string,
  html: string,
  probe: Probe,
  fs: DetectFs,
  timeoutMs?: number,
): Promise<{ ok: boolean; reason: string }> {
  const fw = project.framework;
  if (fw === "unknown") return { ok: false, reason: "the project's framework is unknown, so there is nothing to recognise its server by" };
  const get = (p: string) => probe(origin + p, { timeoutMs, maxBytes: 2048 });
  let marker: string | null = null;
  if (VITE_FAMILY.includes(fw)) {
    const client = `${viteBase(html)}@vite/client`;
    const res = await get(client);
    if (res && res.status === 200 && /javascript/.test(res.contentType)) marker = client;
  } else if (fw === "next") {
    if (html.includes("/_next/")) marker = "/_next/";
  } else if (html.includes("/static/js/bundle.js")) {
    marker = "/static/js/bundle.js";
  } else {
    const res = await get("/webpack-dev-server");
    if (res && res.status === 200 && isHtml(res)) marker = "/webpack-dev-server";
  }
  if (!marker) return { ok: false, reason: `it does not look like a ${fw} dev server` };

  for (const file of ["index.html", path.join("public", "index.html")]) {
    let own: string | null;
    try {
      own = fs.readFile(path.join(project.dir, file));
    } catch {
      own = null;
    }
    const scripts = own === null ? [] : moduleScripts(own);
    const missing = scripts.find((src) => !html.includes(src));
    if (missing) return { ok: false, reason: `it is a ${fw} dev server, but its page does not load this project's ${missing}` };
    if (scripts.length) return { ok: true, reason: `it answers ${marker} and its page loads this project's ${scripts[0]}` };
  }
  return { ok: true, reason: `it answers ${marker}, as a ${fw} dev server does` };
}

/** The base path a Vite page loads its client from (`/base/` for `<script src="/base/@vite/client">`); "/" when none. */
export function viteBase(html: string): string {
  const src = /<script\b[^>]*\bsrc\s*=\s*["']([^"']*?)@vite\/client["']/i.exec(html)?.[1];
  return src && src.startsWith("/") ? src : "/";
}

/** The text of a Vite `?raw` module (`export default "<JSON string>"`), or null. */
function rawModuleText(body: string): string | null {
  const m = /^\s*export default ("(?:[^"\\]|\\.)*")\s*;?\s*$/s.exec(body);
  if (!m) return null;
  try {
    return JSON.parse(m[1]!) as string;
  } catch {
    return null;
  }
}

/**
 * An absolute path as the `/@fs` URL a Vite server reads back (#1662 QA). Vite decodes a request with `decodeURI`,
 * which leaves the escapes of `; / ? : @ & = + $ , #` as they are, so those characters must go out unescaped
 * (`encodeURI` does that; `encodeURIComponent` made a folder named `app&co` or `a+b` unfindable). `?` and `#`
 * cannot go out at all: no Vite server finds a folder with one of them in its path.
 */
export function viteFsPath(file: string): string {
  return viteSegments(file.split(path.sep)).replace(/^\/?/, "/");
}

function viteSegments(segments: string[]): string {
  return segments
    .map((s) => {
      try {
        return encodeURI(s).replace(/[?#]/g, encodeURIComponent);
      } catch {
        return encodeURIComponent(s); // a lone surrogate
      }
    })
    .join("/");
}

/** Where a Vite server puts a file, from its `?url` answer (`export default "<url>"`); null when it does not say. */
function devUrlOf(body: string): string | null {
  const m = /^\s*export default ("(?:[^"\\]|\\.)*")/.exec(body);
  if (!m) return null;
  let url: unknown;
  try {
    url = JSON.parse(m[1]!);
  } catch {
    return null;
  }
  if (typeof url !== "string") return null;
  return url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, ""); // `server.origin` puts an origin in front
}

/**
 * Ask a Vite server where `<dir>/<name>` lives for it (`?url`; the file need not exist). A file inside the folder it
 * serves gets a root-relative URL (`<base>src/main.tsx`), any other file `<base>@fs/<path>`. A root-relative answer
 * therefore names the server's root: the file's path minus that URL. `{ root }` then; "outside" when `dir` is not
 * in the server's root; null when it does not say (refused, or not Vite's answer).
 */
async function whereIs(
  origin: string,
  base: string,
  dir: string,
  name: string,
  probe: Probe,
  timeoutMs?: number,
): Promise<{ root: string } | "outside" | null> {
  const res = await probe(`${origin}${base}@fs${viteFsPath(dir)}/${viteSegments(name.split("/"))}?url&import`, { timeoutMs, maxBytes: 4096 });
  const url = res && res.status === 200 ? devUrlOf(res.body) : null;
  if (url === null) return null;
  if (url.startsWith(`${base}@fs/`) || url.startsWith("/@fs/")) return "outside";
  if (!url.startsWith(base)) return null;
  // <root>/<rel> is the file, <base><rel> its URL: the root is what is left of the path. Vite 6 and later
  // escape the URL (encodeURI), older ones do not, so a name with a literal `%20` is tried both ways.
  const file = `${dir.split(path.sep).join("/")}/${name}`;
  const raw = `/${url.slice(base.length)}`;
  let decoded = raw;
  try {
    decoded = decodeURI(raw);
  } catch {
    /* not an escaped URL */
  }
  const rel = [decoded, raw].find((r) => r !== "/" && file.endsWith(r));
  if (rel === undefined) return null;
  const root = file.slice(0, file.length - rel.length);
  return { root: path.resolve(root === "" ? "/" : root.split("/").join(path.sep)) };
}

/** Bounds of the search for a server's root below the project: they limit its cost, not which folders can match. */
const ROOT_SEARCH = { folders: 5000, questions: 400, ms: 5000 };

/**
 * The folders of this project a server's root can be (#1662 QA round 5), for `whereIs`: any folder inside the root
 * gets the root named, so a question about every folder that has no folder below it covers the whole tree, at any
 * depth. Likeliest first, so the usual answer takes one question: folders the config names as plain strings
 * (`root: "client"`, `resolve(__dirname, "web/client")`), folders with an `index.html` (what a Vite root holds),
 * then the rest. Not looked into: `node_modules`, dot folders, and folders with their own `package.json` or `.git`
 * (another app or checkout, as for a process's cwd in `belongsTo`). `complete` is false when the tree is larger
 * than the bound.
 */
function rootCandidates(project: DetectedProject, root: string, fs: DetectFs): { dirs: string[]; complete: boolean } {
  const named: string[] = [];
  const config = project.configFile ? (path.isAbsolute(project.configFile) ? project.configFile : path.join(project.dir, project.configFile)) : null;
  let text: string | null;
  try {
    text = config ? fs.readFile(config) : null;
  } catch {
    text = null;
  }
  for (const m of (text ?? "").matchAll(/(["'`])((?:(?!\1)[^\\\n$])+)\1/g)) {
    const dir = realDir(path.resolve(path.dirname(config!), m[2]!));
    if (dir !== root && isInside(dir, root) && belongsTo(dir, root) && isFolder(dir) && !named.includes(dir)) named.push(dir);
    if (named.length >= 20) break;
  }
  const withPage: string[] = [];
  const leaves: string[] = [];
  let level = [root];
  let read = 0;
  let complete = true;
  while (level.length) {
    const next: string[] = [];
    for (const dir of level) {
      if (read++ >= ROOT_SEARCH.folders) {
        complete = false;
        break;
      }
      let subs: string[] = [];
      let page = false;
      try {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          if (e.name === "index.html") page = true;
          if (!e.isDirectory() || e.name.startsWith(".") || e.name === "node_modules") continue;
          const sub = path.join(dir, e.name);
          if (existsSync(path.join(sub, "package.json")) || existsSync(path.join(sub, ".git"))) continue;
          subs.push(sub);
        }
      } catch {
        subs = [];
      }
      if (dir !== root && page) withPage.push(dir);
      else if (dir !== root && !subs.length) leaves.push(dir);
      next.push(...subs.sort());
    }
    if (!complete) break;
    level = next;
  }
  return { dirs: [...new Set([...named, ...withPage, ...leaves])], complete };
}

function isFolder(dir: string): boolean {
  try {
    readdirSync(dir);
    return true;
  } catch {
    return false;
  }
}

/**
 * Proof that a Vite-family server serves this checkout, not a copy or a neighbour (#1569, #1662). Two answers, both
 * needed:
 * 1. It hands out one of this folder's files, byte for byte, by its absolute path (`<base>@fs/<root>/<file>`): Vite
 *    does that only for the folders it may read, so a copy's server (another path) fails here. Tried in turn:
 *    `package.json`, then each module script this checkout's `index.html` names (`src/main.tsx`, as `?raw`), so a
 *    config that moves the app under a `base` or blocks some files (`server.fs.deny: ["package.json"]`,
 *    `server.fs.allow: ["src"]`) still proves it.
 * 2. It names the folder it serves (`?url`, see `whereIs`), and that is this folder, or a folder of this project
 *    below it at any depth (`root: "src/main/frontend"`; `belongsTo` says what is part of the project). In a
 *    workspace Vite may read every package, so `vite ../b` run from package `a` passes 1 for `a`; its root is `b`,
 *    which no folder of `a` is in, and 2 shows it. A root above this folder, a root that is not found below it, or
 *    a server that does not say is not attached to, and the reason says which of these was seen.
 * Nothing is written anywhere. Other frameworks expose no such thing: no proof.
 */
export async function servesThisRoot(
  project: DetectedProject,
  origin: string,
  probe: Probe,
  fs: DetectFs,
  timeoutMs?: number,
  html = "",
): Promise<{ ok: boolean; reason: string }> {
  if (!VITE_FAMILY.includes(project.framework)) {
    return { ok: false, reason: `nothing a ${project.framework} dev server serves shows which folder it serves` };
  }
  const root = realDir(project.dir);
  const read = (file: string): string | null => {
    try {
      return fs.readFile(path.join(project.dir, file));
    } catch {
      return null;
    }
  };
  const base = viteBase(html);
  const fsPath = viteFsPath(root);
  const files: { file: string; raw: boolean }[] = [{ file: "package.json", raw: false }];
  for (const name of ["index.html", path.join("public", "index.html")]) {
    for (const src of moduleScripts(read(name) ?? "")) {
      const rel = src.replace(/^\//, "").replace(/[?#].*$/, "");
      if (rel && !rel.includes("..") && !rel.startsWith("@") && !files.some((f) => f.file === rel)) files.push({ file: rel, raw: true });
    }
  }
  /** The verdict once the server has named the folder it serves: this folder, or one of this project below it. */
  const named = (file: string, served: string): { ok: boolean; reason: string } => {
    if (isSameDir(served, root)) return { ok: true, reason: `it serves this folder's own ${file} by its path, from the folder it serves` };
    if (isInside(served, root) && belongsTo(served, root)) {
      return {
        ok: true,
        reason: `it serves this folder's own ${file} by its path, and the folder it serves is this project's ${path.relative(root, realDir(served))}`,
      };
    }
    const how = isInside(root, served) ? "above this folder" : isInside(served, root) ? "another app inside this one" : "not part of this project";
    return { ok: false, reason: `it hands out this folder's ${file} by its path, but the folder it serves is ${served}, ${how}: its page is not this app's` };
  };
  const seen: string[] = [];
  const unplaced: string[] = [];
  let handedOut: string | null = null;
  for (const { file, raw } of files) {
    const own = read(file);
    if (own === null) continue;
    const url = `${origin}${base}@fs${fsPath}/${viteSegments(file.split(path.sep))}${raw ? "?raw" : ""}`;
    const res = await probe(url, { timeoutMs, maxBytes: 1024 * 1024 });
    if (!res || res.status !== 200) {
      seen.push(`${file}: ${res ? `refused (${res.status})` : "no answer"}`);
      continue;
    }
    const served = raw ? rawModuleText(res.body) : res.body;
    if (served === null || served.trim() !== own.trim()) {
      seen.push(`${file}: a different file came back`);
      continue;
    }
    // It may read this folder. Is this folder also the one it serves?
    const where = await whereIs(origin, base, root, file.split(path.sep).join("/"), probe, timeoutMs);
    if (where === null) {
      unplaced.push(file);
      continue;
    }
    if (where !== "outside") return named(file, where.root);
    handedOut = file;
    break;
  }
  if (handedOut !== null) {
    // Its root is not this folder and not one above. A folder below that is part of this project is still this app.
    const { dirs, complete } = rootCandidates(project, root, fs);
    const until = Date.now() + ROOT_SEARCH.ms;
    let asked = 0;
    let silent = 0;
    for (const dir of dirs) {
      if (asked >= ROOT_SEARCH.questions || Date.now() > until) break;
      asked++;
      let where = await whereIs(origin, base, dir, "package.json", probe, timeoutMs);
      if (where === null) where = await whereIs(origin, base, dir, "index.html", probe, timeoutMs);
      if (where === null) silent++;
      if (where === null || where === "outside") continue;
      return named(handedOut, where.root);
    }
    const lead = `it hands out this folder's ${handedOut} by its path, but the folder it serves is not this folder`;
    if (asked < dirs.length || !complete) {
      return { ok: false, reason: `${lead}, and it was not found among this project's folders before Inspa stopped looking (${asked} asked about)` };
    }
    if (silent) {
      return { ok: false, reason: `${lead}, and for ${silent} of this project's ${asked} other folders it did not say (?url) whether it serves them` };
    }
    return {
      ok: false,
      reason: `${lead} or a folder that is part of this project${asked ? ` (${asked} asked about)` : ""}: it serves a folder elsewhere, or another app inside this one`,
    };
  }
  if (unplaced.length) {
    return {
      ok: false,
      reason: `it hands out this folder's ${unplaced.join(" and ")} by its path, but it did not say (?url) whether this is the folder it serves`,
    };
  }
  if (!seen.length) return { ok: false, reason: "this app has no package.json or entry module to prove it by" };
  const unaddressable = /[?#]/.test(root) ? "; this folder's path contains ? or #, which a Vite server cannot be asked for by path" : "";
  return {
    ok: false,
    reason: `it would not hand out this folder's files by their path under ${base} (${seen.join("; ")}): it serves another folder, or its config blocks them${unaddressable}`,
  };
}

/** GET the page at `origin`, following redirects that stay on that origin. */
async function fetchPage(origin: string, probe: Probe, timeoutMs?: number): Promise<ProbeResponse | null> {
  let url = origin + "/";
  let res: ProbeResponse | null = null;
  for (let hop = 0; hop < 4; hop++) {
    res = await probe(url, { timeoutMs });
    if (!res || res.status < 300 || res.status >= 400 || !res.location) return res;
    let next: URL;
    try {
      next = new URL(res.location, url);
    } catch {
      return res;
    }
    if (next.origin !== new URL(url).origin) return res;
    url = next.href;
  }
  return res;
}

async function checkServer(
  project: DetectedProject,
  host: string,
  port: number,
  deps: { probe: Probe; owners: OwnerLookup | null; nextHome?: (port: number) => Promise<string | null>; fs: DetectFs; timeoutMs?: number },
  /**
   * A port found only because a process in the folder listens there (#1569), not one a dev server of
   * this framework would pick: the folder's other servers (an API, Storybook, another Inspa) live
   * there too, so it must also answer like the project's dev server.
   */
  strict = false,
): Promise<ServerCheck> {
  const url = originOf(host, port);
  const check = (verdict: CheckVerdict, reason: string, more: Partial<ServerCheck> = {}): ServerCheck => ({
    url,
    host,
    port,
    verdict,
    reason,
    verifiedBy: null,
    pid: null,
    cwd: null,
    ...more,
  });
  const res = await fetchPage(url, deps.probe, deps.timeoutMs);
  if (!res) return check("no-answer", `nothing answers at ${url}`);
  if (!isHtml(res)) {
    return check("not-html", `${url} answers ${res.status} ${res.contentType || "without a content type"}, not an HTML page`);
  }
  if (res.body.includes(CLIENT_PATH)) return check("inspa", `${url} is Inspa's own proxy, not the dev server behind it`);

  // 1. Where the platform tells: the process that listens there must run inside the project.
  if (deps.owners && res.remoteAddress && res.remoteFamily) {
    let outside: { pid: number; cwd: string } | null = null;
    try {
      const all = await deps.owners.listeners(port);
      const pids = [...new Set(listenersFor(all, res.remoteAddress, res.remoteFamily).map((l) => l.pid))];
      for (const pid of pids) {
        const cwd = await deps.owners.cwdOf(pid);
        if (!cwd) continue;
        if (strict ? isSameDir(cwd, project.dir) : belongsTo(cwd, project.dir)) {
          const more = { verifiedBy: "cwd" as const, pid, cwd };
          // Off the usual ports it must also answer like the framework's dev server (not an API of the folder).
          if (strict) {
            const print = await fingerprint(project, url, res.body, deps.probe, deps.fs, deps.timeoutMs);
            if (!print.ok) return check("not-dev-server", `${url} is served by process ${pid} in ${cwd}, but ${print.reason}`, more);
          }
          // A Vite-family server proves it serves this checkout, on any port (#1662: `vite ../copy` run from here).
          // Next and webpack expose no root: on the usual ports their cwd decides, as before; off them, nothing does.
          if (strict || VITE_FAMILY.includes(project.framework)) {
            const proof = await servesThisRoot(project, url, deps.probe, deps.fs, deps.timeoutMs, res.body);
            if (!proof.ok) return check("unconfirmed", `${url} is served by process ${pid} in ${cwd}, but ${proof.reason}`, more);
            return check("accepted", `${url} is served by process ${pid}, which runs in ${cwd}, and ${proof.reason}`, more);
          }
          return check("accepted", `${url} is served by process ${pid}, which runs in ${cwd}`, more);
        }
        outside ??= { pid, cwd };
      }
    } catch {
      outside = null;
    }
    if (outside) {
      return check("other-project", `${url} is served by process ${outside.pid}, which runs in ${outside.cwd}, outside ${project.dir}`, {
        verifiedBy: "cwd",
        ...outside,
      });
    }
  }

  // 2. Otherwise (Windows, another user's process, no lsof/ss): judge by what it serves.
  const print = await fingerprint(project, url, res.body, deps.probe, deps.fs, deps.timeoutMs);
  // Any Vite app answers like this one, so it must also prove it serves this folder. On Windows this is the only check.
  if (print.ok && VITE_FAMILY.includes(project.framework)) {
    const proof = await servesThisRoot(project, url, deps.probe, deps.fs, deps.timeoutMs, res.body);
    if (!proof.ok) return check("unconfirmed", `${url}: ${print.reason}, but ${proof.reason}`, { verifiedBy: "fingerprint" });
  }
  // Every Next dev server answers /_next/, so that alone cannot tell this app's server from another Next app's (#1381:
  // two Next projects side by side, where the listener lookup sees no process, attached each to the other's server).
  // Where a lookup ran and could not name the process, it is not taken; on a platform without one, it stays the only proof.
  if (print.ok && deps.owners && project.framework === "next") {
    return check(
      "unconfirmed",
      `${url} answers like a Next dev server, but no process could be found listening there, and a Next server does not say which app it serves`,
      {
        verifiedBy: "fingerprint",
      },
    );
  }
  if (print.ok && deps.nextHome && project.framework === "next") {
    const home = await deps.nextHome(port);
    // shortcut: in a monorepo Next is installed above the app, so its server is not attached to; read .next/dev/lock when Next 16 is the minimum.
    if (!home || !isSameDir(home, project.dir)) {
      const why = home ? `it runs the Next installed in ${home}` : "Windows does not say which app it serves";
      return check(home && !isInside(project.dir, home) ? "other-project" : "unconfirmed", `${url} is a Next dev server, but ${why}`, {
        verifiedBy: "fingerprint",
      });
    }
  }
  return check(print.ok ? "accepted" : "other-project", `${url}: ${print.reason}`, { verifiedBy: "fingerprint" });
}

/**
 * Look for this project's dev server on the local machine. Never throws and never attaches to a server
 * it could not tie to the project: `result.server` is null then, and `result.reason` says why.
 */
export async function findRunningDevServer(project: DetectedProject, opts: FindOptions = {}): Promise<FindResult> {
  const platform = opts.platform ?? process.platform;
  const deps = {
    probe: opts.probe ?? httpProbe,
    owners: opts.owners !== undefined ? opts.owners : platformOwnerLookup(platform),
    nextHome: opts.nextHome ?? (opts.owners === undefined && platform === "win32" ? nextHomeOnWindows : undefined),
    fs: opts.fs ?? nodeDetectFs,
    timeoutMs: opts.timeoutMs,
  };
  const usual = opts.ports ?? candidatePorts(project);
  // Then wherever a process of this folder listens: the usual ports can all be taken by other apps (#1569). The
  // listener lookup (`ss` or `lsof`, tens of ms) runs while the usual ports are probed, and is waited for only when
  // none of them is this project's server (daemon start < 1 s, #531): the usual port answering is the common case.
  const lookup = opts.ports ? Promise.resolve([]) : projectListeners(project, deps.owners);
  const hosts = opts.hosts ?? LOCAL_HOSTS;
  const checked: ServerCheck[] = [];
  const look = async (port: number, strict: boolean): Promise<FindResult | undefined> => {
    const round = await Promise.all(hosts.map((host) => checkServer(project, host, port, deps, strict)));
    checked.push(...round);
    const hit = round.find((c) => c.verdict === "accepted");
    if (!hit) return undefined;
    const server: AttachedDevServer = {
      kind: "attached",
      owned: false,
      url: hit.url,
      host: hit.host,
      port: hit.port,
      pid: hit.pid,
      verifiedBy: hit.verifiedBy ?? "fingerprint",
      reason: hit.reason,
      stop: () => Promise.resolve(),
    };
    return { server, reason: hit.reason, checked };
  };
  for (const port of usual) {
    const found = await look(port, false);
    if (found) return found;
  }
  const listeners = (await lookup).filter((l) => !usual.includes(l.port));
  const extra = [...new Set(listeners.map((l) => l.port))];
  for (const port of extra) {
    const found = await look(port, true);
    if (found) return found;
  }
  const ports = [...usual, ...extra];
  if (!ports.length) return { server: null, reason: `no port to look at: ${project.reason ?? "the project has no known dev server port"}`, checked };
  // The folder's own servers off the usual ports that were not taken: the caller says so when it starts another.
  const unconfirmed: UnconfirmedServer[] = [];
  for (const c of checked) {
    if (c.verdict !== "unconfirmed" || c.pid === null || unconfirmed.some((u) => u.port === c.port)) continue;
    unconfirmed.push({ url: originOf("localhost", c.port), port: c.port, pid: c.pid, why: c.reason.replace(/^.*?, but /, "") });
  }
  for (const { port, pid } of listeners) {
    if (unconfirmed.some((u) => u.port === port)) continue;
    const mine = checked.filter((c) => c.port === port);
    const told = mine.find((c) => c.verdict === "not-dev-server") ?? mine.find((c) => c.verdict !== "no-answer") ?? mine[0];
    const why =
      !told || told.verdict === "no-answer" ? "it does not answer plain HTTP at the root (HTTPS, or a base path)" : told.reason.replace(/^.*?, but /, "");
    unconfirmed.push({ url: originOf("localhost", port), port, pid, why });
  }
  const turnedDown = checked.filter((c) => c.verdict !== "no-answer" && c.verdict !== "not-dev-server" && c.verdict !== "unconfirmed");
  // One server usually answers on several hosts for the same reason: say it once per port.
  const seen = new Set<string>();
  const reasons = turnedDown.filter((c) => !seen.has(`${c.port} ${c.verdict}`) && seen.add(`${c.port} ${c.verdict}`)).map((c) => c.reason);
  const reason = reasons.length
    ? `no dev server of this project is running: ${reasons.join("; ")}`
    : `no dev server is running: nothing answers on port${usual.length > 1 ? "s" : ""} ${usual.join(", ")}`;
  return { server: null, reason, checked, unconfirmed };
}
