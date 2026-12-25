// Real-world apps, part 3 (#229): open the canvas on a running app. Once the app's own dev server is
// up and every route rendered, start the built `inspa` in the app's folder with `--url <dev server>
// --proxy` (the zero-config path a designer gets), and drive its editor the way the fixture matrix
// does (lib/measure.mjs `measure`): the app shows in the canvas frame, a click selects an element with
// a source, and one direct text edit writes the file and shows on the page after a reload. The edit
// must touch only the file the app's `canvas.edit.file` names.
//
// An app opts in with a `canvas` entry in real-world.json, the fixtures' manifest shape:
//   { "route": "/", "elements": [{ "id", "selector", "source": "file:line:col", "optional"? }],
//     "edit": { "element": "<id>", "text": "<new text>", "file": "<path in the app>" } }
// Apps without one stop after the routes, as before.
//
// An `html-css` app (C07: a folder of hand-written pages, edited in place) is opened the way a designer
// opens one: `inspa` in its folder with no `--url`, so Inspa serves the folder itself and stamps each
// element's `data-inspa-src` from the HTML on disk (#1523). Through `--url` the proxy would look for React
// fibers, which a plain page has none of. The app's own `dev` command still serves the routes stage.
//
// The checkout is cached between runs, so the edited file is put back byte for byte when the stage
// ends, pass or fail; otherwise the next run would start with the new text already there.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { lookAtPages } from "./real-world-pages.mjs";
import { dropDesigns, measure, startInspa, stopInspa } from "./measure.mjs";

const CANVAS_KEYS = ["$comment", "route", "elements", "edit", "prompt", "startedByInspa", "sampleData", "generated"];
const PROMPT_KEYS = ["$comment", "page"];
const ELEMENT_KEYS = ["id", "selector", "source", "optional"];
const EDIT_KEYS = ["element", "text", "file"];
const SOURCE_RE = /^[^:\s]+:\d+:\d+$/;
const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v) => typeof v === "string" && v.length > 0;
const isInnerPath = (v) => isText(v) && !v.startsWith("/") && !v.includes("\\") && !v.split("/").includes("..");

/** What Inspa itself writes into a project it opens: its workspace and caches, never the app's code. */
export const INSPA_OWN = (file) => file === "inspa" || file.startsWith("inspa/") || file.startsWith(".inspa/");

/** Every problem with an app's `canvas` entry, as readable lines (`where` is `apps["name"]`). */
export function validateCanvas(canvas, where) {
  const errors = [];
  const at = `${where}.canvas`;
  if (!isObject(canvas)) return [`${at} must be an object with elements and edit`];
  for (const key of Object.keys(canvas)) if (!CANVAS_KEYS.includes(key)) errors.push(`${at}: unknown key "${key}"`);
  if (canvas.route !== undefined && !(isText(canvas.route) && canvas.route.startsWith("/"))) errors.push(`${at}.route must start with "/"`);
  for (const key of ["startedByInspa", "sampleData"])
    if (canvas[key] !== undefined && typeof canvas[key] !== "boolean") errors.push(`${at}.${key} must be true or false`);
  if (canvas.generated !== undefined && !(Array.isArray(canvas.generated) && canvas.generated.every(isInnerPath)))
    errors.push(`${at}.generated must list files the app's own dev server writes`);
  const ids = new Set();
  if (!Array.isArray(canvas.elements) || canvas.elements.length === 0) errors.push(`${at}.elements must list at least one element to click`);
  else
    canvas.elements.forEach((el, i) => {
      const w = `${at}.elements[${i}]`;
      if (!isObject(el)) return void errors.push(`${w} must be an object`);
      for (const key of Object.keys(el)) if (!ELEMENT_KEYS.includes(key)) errors.push(`${w}: unknown key "${key}"`);
      if (!isText(el.id)) errors.push(`${w}.id must be a name`);
      else if (ids.has(el.id)) errors.push(`${w}.id "${el.id}" is used twice`);
      else ids.add(el.id);
      if (!isText(el.selector)) errors.push(`${w}.selector must be a Playwright selector`);
      if (!(isText(el.source) && SOURCE_RE.test(el.source) && isInnerPath(el.source.split(":")[0])))
        errors.push(`${w}.source must be file:line:col, the file relative to the app's folder`);
      if (el.optional !== undefined && typeof el.optional !== "boolean") errors.push(`${w}.optional must be true or false`);
    });
  const edit = canvas.edit;
  if (!isObject(edit)) errors.push(`${at}.edit must name the element to edit, the new text and the file it lands in`);
  else {
    for (const key of Object.keys(edit)) if (!EDIT_KEYS.includes(key)) errors.push(`${at}.edit: unknown key "${key}"`);
    if (!isText(edit.element) || (ids.size && !ids.has(edit.element))) errors.push(`${at}.edit.element must be the id of one of the elements`);
    if (!isText(edit.text) || /[\r\n]/.test(edit.text)) errors.push(`${at}.edit.text must be one line of text`);
    if (!isInnerPath(edit.file)) errors.push(`${at}.edit.file must be the edited file's path in the app's folder`);
  }
  // The prompt stage (#1610, real-world-prompt.mjs): the page a prompt with nothing selected must land in, when it is not
  // `edit.file` (the edit element lives in a component the page imports).
  if (canvas.prompt !== undefined) {
    if (!isObject(canvas.prompt)) errors.push(`${at}.prompt must be an object`);
    else {
      for (const key of Object.keys(canvas.prompt)) if (!PROMPT_KEYS.includes(key)) errors.push(`${at}.prompt: unknown key "${key}"`);
      if (!isInnerPath(canvas.prompt.page)) errors.push(`${at}.prompt.page must be the screen's page file in the app's folder`);
    }
  }
  return errors;
}

/**
 * How the harness starts Inspa on an app, and what `measure` is told about the path: an html-css app is
 * served by Inspa itself (`static`); every other app through the proxy on its own dev server, or on the one Inspa starts
 * when `canvas.startedByInspa` says so: what makes an app editable can be something only Inspa's own start adds.
 */
export function inspaLaunch(app, devUrl) {
  if (app.framework === "html-css") return { args: [], via: "static" };
  if (app.canvas?.startedByInspa) return { args: ["--proxy"], via: "proxy" };
  return { args: ["--url", devUrl, "--proxy"], via: "proxy" };
}

/** Press "Fill with sample data", for an app whose entry says `sampleData: true`: its pages need data, or somebody signed in. */
export async function fillWithSampleData(app, url) {
  if (!app.canvas?.sampleData) return;
  const res = await fetch(new URL("/api/fixtures/sample", url), {
    method: "POST",
    headers: { "content-type": "application/json", origin: new URL(url).origin },
    body: "{}",
  });
  if (!res.ok) throw new Error(`sample data: HTTP ${res.status}`);
}

/**
 * An app that is installed with `npx pnpm@…` has scripts that call `pnpm` themselves, and Inspa runs those for a design. Its
 * developers have it installed; where this machine does not, a `pnpm` that runs the same `npx pnpm@…` goes on the PATH.
 */
export function packageManagerEnv(app, env = process.env) {
  const spec = app.install?.[0] === "npx" ? app.install.find((word) => /^(pnpm|yarn)@/.test(word)) : undefined;
  const name = spec?.split("@")[0];
  if (!name || process.platform === "win32" || (env.PATH ?? "").split(delimiter).some((dir) => existsSync(join(dir, name)))) return {};
  const dir = join(tmpdir(), `inspa-compat-${spec.replace(/[^\w.-]/g, "-")}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `#!/bin/sh\nexec npx --yes ${spec} "$@"\n`, { mode: 0o755 });
  return { PATH: `${dir}${delimiter}${env.PATH ?? ""}` };
}

/** The `measure` manifest for an app's canvas entry. */
export function canvasManifest(app) {
  const c = app.canvas;
  return {
    name: app.name,
    route: c.route ?? "/",
    elements: c.elements,
    edit: c.edit,
  };
}

/**
 * The verdict on what `measure` saw. Pass: an element was selectable, the edit changed the file and the
 * page, and the only app files that changed are the edit's file (Inspa's own `inspa/` and `.inspa/` aside).
 */
export function judgeCanvas(measured, canvas) {
  const changed = (measured.edit?.changedFiles ?? []).filter((f) => !INSPA_OWN(f) && !canvas.generated?.includes(f));
  const stray = changed.filter((f) => f !== canvas.edit.file);
  let error = null;
  if (measured.error) error = measured.error;
  else if (measured.firstSelectableMs == null) error = "nothing in the canvas frame was selectable";
  else if (!measured.edit?.success) error = `direct edit: ${measured.edit?.error ?? "did not land"}`;
  else if (measured.edit.originalChanged?.length) error = `the edit changed the app's own ${measured.edit.originalChanged.join(", ")}, not only the design's`;
  else if (stray.length) error = `the edit also changed ${stray.join(", ")} (expected only ${canvas.edit.file})`;
  return { ok: error === null, error, changedFiles: changed };
}

/**
 * Open the canvas on `devUrl` and run the edit. Never throws for what the app or Inspa did: returns
 * `{ ok, error, readyMs, firstSelectableMs, sources, edit, pages, changedFiles }`. `deps` swap the browser
 * and the process for tests.
 */
export async function runCanvas(
  app,
  appDir,
  devUrl,
  { log = () => {}, timeoutMs = 240_000, start = startInspa, stop = stopInspa, drive = measure, look = lookAtPages, env = {} } = {},
) {
  const canvas = app.canvas;
  const target = join(appDir, canvas.edit.file);
  const original = existsSync(target) ? readFileSync(target) : null;
  const out = {
    ok: false,
    error: null,
    readyMs: null,
    firstSelectableMs: null,
    sources: null,
    edit: null,
    changedFiles: [],
  };
  let inspa = null;
  const launch = inspaLaunch(app, devUrl);
  try {
    inspa = await start(appDir, {
      args: launch.args,
      env: { ...packageManagerEnv(app), ...env },
      timeoutMs,
    });
    out.readyMs = inspa.readyMs;
    log(`${app.name}: inspa up after ${(inspa.readyMs / 1000).toFixed(1)}s at ${inspa.url}`);
    await fillWithSampleData(app, inspa.url);
    const measured = await drive({
      url: inspa.url,
      t0: inspa.t0,
      manifest: canvasManifest(app),
      workDir: appDir,
      via: launch.via,
      timeoutMs,
      log: (m) => log(`${app.name}: ${m}`),
    });
    out.firstSelectableMs = measured.firstSelectableMs;
    out.sources = measured.sources;
    out.edit = measured.edit;
    Object.assign(out, judgeCanvas(measured, canvas));
    if (out.ok) {
      out.pages = await look({ url: inspa.url, routes: app.routes, log: (m) => log(`${app.name}: ${m}`) });
      const bad = out.pages.filter((p) => !p.ok);
      if (bad.length) Object.assign(out, { ok: false, error: bad.map((p) => `page ${p.route}: ${p.error}`).join("; ") });
    }
  } catch (err) {
    out.error = `inspa: ${String(err.message ?? err).split("\n")[0]}`;
    inspa = inspa ?? (err.child ? { child: err.child } : null);
  } finally {
    if (inspa?.child) await stop(inspa.child);
    // Put the checkout back as it was: the cache is reused by the next run.
    if (original === null) rmSync(target, { force: true });
    else writeFileSync(target, original);
    // And without the design the edit started: the prompt stage and the next run open the app itself.
    dropDesigns(appDir);
  }
  if (inspa?.log) out.log = inspa.log();
  else if (out.error?.startsWith("inspa: ")) out.log = out.error;
  return out;
}
