// Designs over HTTP, with real daemons: a plain HTML project in a subfolder of a repo, so no packages are needed.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { start, type Session } from "./index.js";

/** The ports whose pages may show the app, as each app proxy was told. */
const framedBy = vi.hoisted((): number[] => []);
vi.mock("./app-proxy.js", async (original) => {
  const real = await original<typeof import("./app-proxy.js")>();
  return {
    ...real,
    openApp: async (o: Parameters<typeof real.openApp>[0]) => ({ ...(await real.openApp(o)), frameUi: (port: number) => void framedBy.push(port) }),
  };
});
/** Whether the first change's design is made ahead, as it is for a Next.js app. */
const first = vi.hoisted(() => ({ ahead: false }));
vi.mock("./designs-api.js", async (original) => {
  const real = await original<typeof import("./designs-api.js")>();
  return { ...real, createDesignsApi: (o: Parameters<typeof real.createDesignsApi>[0]) => real.createDesignsApi({ ...o, ...first }) };
});

let top: string;
let root: string;
let ui: string;
let inspa: Session | undefined;
const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { cwd: top, encoding: "utf8" });
const page = (title: string) => `<!doctype html>\n<html>\n  <body>\n    <h1>${title}</h1>\n    <p>Text</p>\n  </body>\n</html>\n`;
const users = () => ({
  index: readFileSync(join(top, ".git", "index")).toString("hex"),
  head: git("rev-parse", "HEAD", "--symbolic-full-name", "HEAD"),
  status: git("--no-optional-locks", "status", "--porcelain=v2", "--untracked-files=all"),
  stashes: git("stash", "list"),
  page: readFileSync(join(root, "index.html"), "utf8"),
  untracked: readFileSync(join(root, "mine.txt"), "utf8"),
});
const launch = async () => {
  inspa = await start({ cwd: root, uiDir: ui, port: 0, open: false, setup: { deps: { env: {} } } } as Parameters<typeof start>[0], {
    out: () => {},
    err: () => {},
  });
};
async function api<T = Record<string, never>>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T; design: string | null }> {
  const res = await fetch(new URL(path, inspa!.url), {
    method,
    headers: { "content-type": "application/json", "x-inspa-token": inspa!.inspa.token },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as T, design: res.headers.get("x-inspa-design") };
}
/** The same, from one tab of the window. */
const inTab = async <T>(tab: string, method: string, path: string, body?: unknown) => {
  const res = await fetch(new URL(path, inspa!.url), {
    method,
    headers: { "content-type": "application/json", "x-inspa-token": inspa!.inspa.token, "x-inspa-tab": tab },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as T, design: res.headers.get("x-inspa-design") };
};
type List = {
  open: string | null;
  designs: { slug: string; name: string; changes: number; url?: string }[];
  library?: { slug: string; name: string; changes: number };
  original: { uncommitted: string[]; baseRef: string };
};
const list = async () => (await api<List>("GET", "/api/designs")).body;
const retitle = (title: string) => api<{ ok: boolean }>("POST", "/api/text-edit", { src: "index.html:4:5", text: title });
const shown = async (url: string) => /<h1[^>]*>([^<]*)/.exec(await (await fetch(url)).text())?.[1];

beforeEach(() => {
  process.env.INSPA_AGENT = "fake";
  process.env.INSPA_SKIP_BROWSER_CHECK = "1";
  top = mkdtempSync(join(tmpdir(), "inspa-designs-api-"));
  root = join(top, "site");
  ui = join(top, "ui");
  mkdirSync(root);
  mkdirSync(ui);
  writeFileSync(join(ui, "index.html"), "<p>ui</p>");
  writeFileSync(join(root, "index.html"), page("Hello"));
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  git("add", "-A");
  git("commit", "-qm", "init");
  writeFileSync(join(root, "mine.txt"), "mine\n");
});
afterEach(async () => {
  await inspa?.stop();
  inspa = undefined;
  first.ahead = false;
  rmSync(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

it("serves two designs at once, each with its own edits, and never writes to the user's folder", { timeout: 120_000 }, async () => {
  framedBy.length = 0;
  await launch();
  const before = users();
  expect((await api("POST", "/api/designs", { name: "One" })).body).toMatchObject({
    ok: true,
    design: { slug: "one", branch: "inspa/one", baseRef: "main", changes: 0 },
  });
  await api("POST", "/api/designs", { name: "Two" });
  const events: string[] = [];
  const socket = new WebSocket(`ws://127.0.0.1:${inspa!.inspa.port}/api/events`, { headers: { "x-inspa-token": inspa!.inspa.token } });
  await new Promise((ok) => socket.once("open", ok));
  const dropped = new Promise((ok) => socket.once("close", ok));
  socket.on("error", () => {});

  const one = (await api<{ url: string }>("POST", "/api/designs/open", { slug: "one" })).body.url;
  await dropped; // the client is told to connect again, and then hears the open design
  const again = new WebSocket(`ws://127.0.0.1:${inspa!.inspa.port}/api/events`, { headers: { "x-inspa-token": inspa!.inspa.token } });
  again.on("message", (m) => events.push(String(m)));
  again.on("error", () => {});
  await new Promise((ok) => again.once("open", ok));
  expect(await retitle("From one")).toMatchObject({ status: 200, body: { ok: true } });
  await expect.poll(() => events.some((e) => e.includes("step.added"))).toBe(true);
  const two = (await api<{ url: string }>("POST", "/api/designs/open", { slug: "two" })).body.url;
  // An app that says who may frame it lets the window in for a design's pages too.
  expect(framedBy).toEqual(Array(3).fill(inspa!.inspa.port));
  await retitle("From two");
  expect([await shown(one), await shown(two), await shown(inspa!.appUrl)]).toEqual(["From one", "From two", "Hello"]);

  expect(await list()).toMatchObject({
    open: "two",
    designs: [
      { slug: "two", changes: 1 },
      { slug: "one", changes: 1 },
    ],
    original: { baseRef: "main", uncommitted: ["mine.txt"] },
  });
  const compared = await api<{ pages: { differences: unknown[] }[] }>("GET", "/api/designs/compare?a=one&b=two");
  expect(compared.body.pages[0]!.differences).toMatchObject([{ a: { steps: [1] }, b: { steps: [1] } }]);
  expect((await api("POST", "/api/session/undo", {})).status).toBe(200);
  expect([await shown(one), await shown(two)]).toEqual(["From one", "Hello"]);
  expect((await api("POST", "/api/session/new", {})).status).toBe(409);
  expect(users()).toEqual(before);

  // The user commits; a design takes it, and one that changed the same line does not.
  writeFileSync(join(root, "index.html"), page("From main"));
  git("commit", "-qam", "main moved");
  const moved = users();
  expect((await api("GET", "/api/designs/updates?slug=two")).body).toMatchObject({ commits: 1, baseRef: "main" });
  expect((await api("POST", "/api/designs/update", { slug: "two" })).body).toMatchObject({ ok: true, files: ["index.html"] });
  expect(await shown(two)).toBe("From main");
  expect(await api("POST", "/api/designs/update", { slug: "one" })).toMatchObject({ status: 409, body: { reason: "conflict", files: ["index.html"] } });
  expect(await shown(one)).toBe("From one");

  // A restart finds them again, and makes none twice.
  await inspa!.stop();
  await launch();
  expect((await list()).designs.map((d) => [d.slug, d.changes, d.url])).toEqual([
    ["two", 0, undefined],
    ["one", 1, undefined],
  ]);
  const reopened = (await api<{ url: string }>("POST", "/api/designs/open", { slug: "one" })).body.url;
  expect(await shown(reopened)).toBe("From one");
  expect((await api("POST", "/api/session/undo", {})).status).toBe(200);

  expect((await api("POST", "/api/designs/delete", { slug: "one" })).body).toEqual({ ok: true, open: "original" });
  expect((await api("POST", "/api/designs/delete", { slug: "two" })).status).toBe(200);
  expect((await list()).designs).toEqual([]);
  expect(git("branch", "--list", "inspa/*")).toBe("");
  expect(existsSync(join(root, ".inspa", "worktrees", "designs", "one"))).toBe(false);
  expect(users()).toEqual(moved);
});

it("keeps a design open for each tab of the window, each with its own requests, events and first change", { timeout: 120_000 }, async () => {
  await launch();
  const before = users();
  const openIn = async (tab: string) => (await inTab<List>(tab, "GET", "/api/designs")).body.open;
  await api("POST", "/api/designs", { name: "One" });
  await inTab("a", "POST", "/api/designs/open", { slug: "one" });
  await inTab("b", "POST", "/api/designs/open", { slug: "original" });
  const closed: string[] = [];
  for (const tab of ["a", "b"]) {
    const socket = new WebSocket(`ws://127.0.0.1:${inspa!.inspa.port}/api/events?tab=${tab}`, { headers: { "x-inspa-token": inspa!.inspa.token } });
    socket.on("close", () => void closed.push(tab));
    socket.on("error", () => {});
    await new Promise((ok) => socket.once("open", ok));
  }
  // From one tab, a design is opened for another tab that is about to be made.
  await inTab("a", "POST", "/api/designs/open", { slug: "original", tab: "c" });
  expect([await openIn("a"), await openIn("b"), await openIn("c")]).toEqual(["one", "original", "original"]);

  const edit = (tab: string, title: string) => inTab<{ ok: boolean }>(tab, "POST", "/api/text-edit", { src: "index.html:4:5", text: title });
  expect(await edit("a", "From a")).toMatchObject({ status: 200 });
  expect((await list()).designs).toEqual([expect.objectContaining({ slug: "one", changes: 1 })]);
  // The first change on the original app makes a design for that tab alone.
  const made = await edit("b", "From b");
  expect(made.status).toBe(200);
  expect(made.design).not.toBe("one");
  expect([await openIn("a"), await openIn("b"), await openIn("c")]).toEqual(["one", made.design, "original"]);
  await expect.poll(() => closed).toEqual(["b"]);
  expect(users()).toEqual(before);

  // Deleting a design leaves its tabs on the original app.
  expect((await inTab("c", "POST", "/api/designs/delete", { slug: "one" })).status).toBe(200);
  expect([await openIn("a"), await openIn("b")]).toEqual(["original", made.design]);
});

it("keeps one library for the project, apart from its designs, until all of it is in the app", { timeout: 120_000 }, async () => {
  await launch();
  const before = users();
  const edit = (tab: string, title: string) => inTab<{ ok: boolean }>(tab, "POST", "/api/text-edit", { src: "index.html:4:5", text: title });
  const seen = async (tab: string) => (await inTab<List>(tab, "GET", "/api/designs")).body;
  // Until something in it was changed it is the original app, and a tab that is asked for more than once stays.
  expect((await inTab<{ open: string }>("lib", "POST", "/api/designs/open", { slug: "@library", ifNone: true })).body.open).toBe("original");
  await inTab("app", "POST", "/api/designs/open", { slug: "original" });
  expect((await seen("lib")).library).toBeUndefined();

  const made = await edit("lib", "From the library");
  expect(made).toMatchObject({ status: 200, design: "library" });
  expect(await seen("lib")).toMatchObject({ open: "library", designs: [{ slug: "library" }], library: { name: "Library", changes: 1 } });
  // Other tabs see it as the library, not as a design, and their own changes go elsewhere.
  expect(await seen("app")).toMatchObject({ open: "original", designs: [], library: { slug: "library", changes: 1 } });
  expect((await edit("app", "From the app")).design).toBe("new-design");
  expect((await seen("app")).designs).toMatchObject([{ slug: "new-design" }]);
  // Another tab gets the same one.
  expect((await inTab<{ open: string }>("lib2", "POST", "/api/designs/open", { slug: "@library" })).body.open).toBe("library");
  // A tab that goes on to something else is no longer the library's.
  await inTab("lib2", "POST", "/api/designs/open", { slug: "original" });
  expect((await edit("lib2", "Also")).design).toBe("new-design-2");
  expect(users()).toEqual(before);

  // Merged into the app: the next change starts from there.
  writeFileSync(join(root, "index.html"), page("From the library"));
  git("commit", "-qam", "merge the library");
  const after = await seen("app");
  expect(after.library).toBeUndefined();
  expect(after.designs.map((d) => d.slug)).toContain("library");
  await inTab("lib3", "POST", "/api/designs/open", { slug: "@library" });
  expect((await edit("lib3", "The next one")).design).toBe("library-2");
});

it("puts the first change on the original app in a new design", { timeout: 60_000 }, async () => {
  await launch();
  const before = users();
  expect((await api("POST", "/api/designs/open", { slug: "original" })).status).toBe(200);
  expect(await api("POST", "/api/undo", {})).toMatchObject({ status: 409, body: { reason: "original" } });
  expect((await list()).designs).toEqual([]);
  // Two that arrive together share the design.
  const made = await Promise.all([retitle("Changed"), api("POST", "/api/text-edit", { src: "index.html:5:5", text: "Also" })]);
  expect(made.map((m) => m.design)).toEqual(["new-design", "new-design"]);
  expect(made[0]!.status).toBe(200);
  const now = await list();
  expect(now).toMatchObject({ open: "new-design", designs: [{ slug: "new-design", name: "New design" }] });
  expect(await shown(now.designs[0]!.url!)).toBe("Changed");
  expect(await shown(inspa!.appUrl)).toBe("Hello");
  expect(users()).toEqual(before);
  // A dev server still starting may have missed the change: its file is touched again.
  const file = join(root, ".inspa/worktrees/designs/new-design/site/index.html");
  const at = statSync(file).mtimeMs;
  await expect.poll(() => statSync(file).mtimeMs, { timeout: 5000 }).toBeGreaterThan(at);
  expect(readFileSync(file, "utf8")).toContain("Changed");
});

it("makes the first change's design when something is selected, and shows it only once a change is in it", { timeout: 120_000 }, async () => {
  first.ahead = true;
  const folders = () => readdirSync(join(root, ".inspa/worktrees/designs"));
  const made = async (n: number) => {
    await expect.poll(() => existsSync(join(root, ".inspa/worktrees/designs")) && folders().length, { timeout: 20_000 }).toBe(n);
  };
  const select = () => api("PUT", "/api/selection", { src: "index.html:4:5", component: "h1", page: "/" });
  await launch();
  const before = users();
  const branches = git("branch", "--list");
  await api("POST", "/api/designs/open", { slug: "original" });
  expect((await select()).status).toBe(200);
  await made(1);
  await select(); // still the one
  expect(await list()).toMatchObject({ open: "original", designs: [] });
  expect(git("branch", "--list")).toBe(branches);

  // The app moves on: the change starts from its newest commit, not from the one the design was made at.
  writeFileSync(join(root, "index.html"), page("Newer"));
  git("commit", "-qam", "main moved");
  await api("POST", "/api/text-edit", { src: "index.html:5:5", text: "Mine" });
  const one = (await list()).designs;
  expect(one).toMatchObject([{ name: "New design", changes: 1 }]);
  expect(await shown(one[0]!.url!)).toBe("Newer");
  await made(1);

  // Ready and still current: it takes both of two changes that arrive together, under the next free name.
  await api("POST", "/api/designs/open", { slug: "original" });
  await select();
  await made(2);
  const spare = folders().find((f) => f !== one[0]!.slug)!;
  const both = await Promise.all([retitle("One"), api("POST", "/api/text-edit", { src: "index.html:5:5", text: "Also" })]);
  expect(both.map((m) => m.design)).toEqual([spare, spare]);
  const kept = both.filter((m) => m.status === 200).length; // a design takes one write at a time, and refuses another
  expect(kept).toBeGreaterThan(0);
  expect((await retitle("Changed")).status).toBe(200);
  const two = await list();
  expect(two.open).toBe(spare);
  expect(two.designs.find((d) => d.slug === spare)).toMatchObject({ name: "New design 2", changes: kept + 1 });
  expect(await shown(two.designs.find((d) => d.slug === spare)!.url!)).toBe("Changed");
  expect(git("branch", "--list")).toContain(`inspa/${spare}`);

  // Not needed: it goes when another design is opened, and when Inspa stops.
  await api("POST", "/api/designs/open", { slug: "original" });
  await select();
  await made(3);
  await api("POST", "/api/designs/open", { slug: spare });
  await made(2);
  await api("POST", "/api/designs/open", { slug: "original" });
  await select();
  await made(3);
  await inspa!.stop();
  inspa = undefined;
  expect(folders()).toHaveLength(2);
  expect({ ...users(), index: "", head: "", page: "" }).toEqual({ ...before, index: "", head: "", page: "" });
});

it("puts the changes to a project Inspa started into the project itself, and a design made from it has them all", { timeout: 60_000 }, async () => {
  git("commit", "-q", "--amend", "-m", "Start Smart home with Inspa");
  await launch();
  // Before anything is open too.
  expect(await retitle("First")).toMatchObject({ status: 200, design: null });
  expect(await list()).toMatchObject({ open: "original", designs: [], original: { direct: true, uncommitted: [] } });
  expect(readFileSync(join(root, "index.html"), "utf8")).toContain("First");
  expect((await api("POST", "/api/chats", { title: "Its chat" })).status).toBe(200);
  expect((await api("POST", "/api/session/new", {})).status).toBe(409);
  expect((await api("POST", "/api/session/undo", {})).status).toBe(200);
  expect(await shown(inspa!.appUrl)).toBe("Hello");
  expect((await api("POST", "/api/session/redo", {})).status).toBe(200);

  expect((await api("POST", "/api/designs", { name: "Aside" })).status).toBe(200);
  expect(git("log", "-1", "--format=%s").trim()).toBe("Save the project before Aside");
  const aside = (await api<{ url: string }>("POST", "/api/designs/open", { slug: "aside" })).body.url;
  expect(await shown(aside)).toBe("First");
  await retitle("On the side");
  expect([await shown(aside), await shown(inspa!.appUrl)]).toEqual(["On the side", "First"]);
  // Back in the project, it goes on taking changes.
  await api("POST", "/api/designs/open", { slug: "original" });
  expect(await retitle("Second")).toMatchObject({ status: 200, design: null });
  expect([await shown(aside), await shown(inspa!.appUrl)]).toEqual(["On the side", "Second"]);

  // On GitHub it is an app like any other.
  git("remote", "add", "origin", "https://example.invalid/smart-home.git");
  expect((await list()).original).not.toHaveProperty("direct");
  expect(await retitle("Third")).toMatchObject({ status: 200, design: "new-design" });
});

it("a change sent before anything is open goes to a new design too, and opening the original then leaves that one open", { timeout: 60_000 }, async () => {
  await launch();
  const before = users();
  expect(await retitle("Early")).toMatchObject({ status: 200, design: "new-design" });
  expect(users()).toEqual(before);
  expect((await api("POST", "/api/designs/open", { slug: "original", ifNone: true })).body).toMatchObject({ open: "new-design" });
  expect((await list()).open).toBe("new-design");
});

it("offers no chat of the user's folder on the original app: the first change could not go to it", { timeout: 60_000 }, async () => {
  await launch();
  // Before anything is open too: a chat made then would be left behind by the design its first message makes.
  expect(await api("POST", "/api/chats", {})).toMatchObject({ status: 409, body: { reason: "no-design" } });
  await api("POST", "/api/designs/open", { slug: "original" });
  expect((await api("GET", "/api/chats")).body).toEqual({ session: null, chats: [], unreadable: [] });
  expect(await api("POST", "/api/chats", {})).toMatchObject({ status: 409, body: { reason: "no-design" } });
});

it("keeps at most three designs running and stops the one used longest ago", { timeout: 120_000 }, async () => {
  await launch();
  for (const name of ["a", "b", "c", "d"]) {
    await api("POST", "/api/designs", { name });
    expect((await api("POST", "/api/designs/start", { slug: name })).status).toBe(200);
  }
  expect(
    (await list()).designs
      .filter((d) => d.url)
      .map((d) => d.slug)
      .sort(),
  ).toEqual(["b", "c", "d"]);
});

it("says why there are no designs without git, and leaves everything else working", { timeout: 60_000 }, async () => {
  rmSync(join(top, ".git"), { recursive: true, force: true });
  await launch();
  expect((await api("GET", "/api/designs")).body).toMatchObject({ designs: [], unavailable: { reason: "no-git" } });
  expect(await api("POST", "/api/designs", { name: "x" })).toMatchObject({ status: 409, body: { reason: "no-git" } });
  expect(await api("POST", "/api/designs/open", { slug: "original" })).toMatchObject({ status: 409 });
  expect(await shown(inspa!.appUrl)).toBe("Hello");
});

it("keeps a design's chats in the user's folder, apart from the other designs', until the design is deleted", { timeout: 120_000 }, async () => {
  type Chats = { chats: { id: string; title: string }[] };
  const chats = async () => (await api<Chats>("GET", "/api/chats")).body.chats.map((c) => c.title);
  await launch();
  for (const name of ["One", "Two"]) {
    await api("POST", "/api/designs", { name });
    await api("POST", "/api/designs/open", { slug: name.toLowerCase() });
    expect((await api("POST", "/api/chats", { title: `Chat of ${name}` })).status).toBe(200);
    expect(await chats()).toEqual([`Chat of ${name}`]);
  }
  // On the original app a chat is not a change: no design is made for it.
  await api("POST", "/api/designs/open", { slug: "original" });
  expect((await api("POST", "/api/chats", { title: "Nowhere" })).status).toBe(409);
  expect((await list()).designs).toHaveLength(2);

  await inspa!.stop();
  await launch();
  await api("POST", "/api/designs/open", { slug: "one" });
  expect(await chats()).toEqual(["Chat of One"]);
  const files = () => readdirSync(join(root, ".inspa", "sessions"), { recursive: true }).filter((f) => String(f).endsWith(".json"));
  expect(files()).toHaveLength(2);
  await api("POST", "/api/designs/delete", { slug: "one" });
  expect(files()).toHaveLength(1);
});

it("deletes a page in a design only, as a step Undo brings back", { timeout: 60_000 }, async () => {
  writeFileSync(join(root, "plans.html"), page("Plans"));
  writeFileSync(join(root, "index.html"), page('<a href="plans.html">Plans</a>'));
  git("add", "-A");
  git("commit", "-qm", "plans");
  await launch();
  await api("POST", "/api/designs/open", { slug: "original" });
  const before = users();
  const { routes } = (await api<{ routes: { path: string }[] }>("GET", "/api/routes")).body;
  const route = routes.find((r) => r.path.startsWith("/plans"))!.path;
  expect((await api("GET", `/api/remove/page?route=${encodeURIComponent(route)}`)).body).toEqual({ file: "plans.html", links: ["/"], menu: false });
  const gone = await api<{ step: number; message: string }>("POST", "/api/remove", { page: route, name: "Plans" });
  expect(gone).toMatchObject({ status: 200, design: "new-design", body: { step: 1, message: "Deleted the page Plans" } });
  const copy = join(root, ".inspa/worktrees/designs/new-design/site/plans.html");
  expect([existsSync(copy), existsSync(join(root, "plans.html"))]).toEqual([false, true]);
  expect(await api("POST", "/api/remove", { page: "/" })).toMatchObject({ status: 422 });
  expect((await api("POST", "/api/session/undo", {})).status).toBe(200);
  expect(existsSync(copy)).toBe(true);
  expect(users()).toEqual(before);
});

it("puts a design in the user's own files and takes it out, leaving their other work and git alone", { timeout: 120_000 }, async () => {
  await launch();
  await api("POST", "/api/designs", { name: "One" });
  await api("POST", "/api/designs/open", { slug: "one" });
  await retitle("From one");
  // Work of the user's own that is not committed, elsewhere in the same file.
  writeFileSync(join(root, "index.html"), `${page("Hello")}<!-- mine -->\n`);
  const before = users();
  expect((await api("GET", "/api/designs/put-in?slug=one")).body).toEqual({ folder: root, files: [{ file: "index.html", change: "changed", merged: true }] });
  expect((await api("POST", "/api/designs/put-in", { slug: "one" })).body).toEqual({ ok: true, files: ["index.html"] });
  expect(readFileSync(join(root, "index.html"), "utf8")).toBe(`${page("From one")}<!-- mine -->\n`);
  expect(users()).toEqual({ ...before, page: `${page("From one")}<!-- mine -->\n` });
  expect(await shown(inspa!.appUrl)).toBe("From one");
  expect((await list()).designs).toMatchObject([{ slug: "one", inApp: true }]);
  expect((await api("POST", "/api/designs/take-out", { slug: "one" })).body).toEqual({ ok: true, files: ["index.html"] });
  expect(users()).toEqual(before);

  // The same line: refused until it is picked.
  writeFileSync(join(root, "index.html"), page("Mine"));
  expect(await api("POST", "/api/designs/put-in", { slug: "one" })).toMatchObject({ status: 409, body: { reason: "conflict", files: ["index.html"] } });
  expect(await shown(inspa!.appUrl)).toBe("Mine");
  expect((await api("POST", "/api/designs/put-in", { slug: "one", picks: { "index.html": "design" } })).status).toBe(200);
  expect(await shown(inspa!.appUrl)).toBe("From one");
});

it("puts a design in a project Inspa started as a step of that project's History", { timeout: 120_000 }, async () => {
  git("commit", "-q", "--amend", "-m", "Start site with Inspa");
  await launch();
  await api("POST", "/api/designs/open", { slug: "original" });
  await retitle("Made in Main");
  await api("POST", "/api/designs", { name: "One" });
  await api("POST", "/api/designs/open", { slug: "one" });
  await retitle("From one");
  expect((await api("POST", "/api/designs/put-in", { slug: "one" })).body).toEqual({ ok: true, files: ["index.html"] });
  await api("POST", "/api/designs/open", { slug: "original" });
  const steps = async () => (await api<{ session: { steps: { summary?: string }[] } }>("GET", "/api/session")).body.session.steps.map((x) => x.summary);
  expect((await steps()).at(-1)).toBe("Put in One");
  expect(await shown(inspa!.appUrl)).toBe("From one");
  // Undone from either place.
  expect((await api("POST", "/api/session/undo", {})).status).toBe(200);
  expect(await shown(inspa!.appUrl)).toBe("Made in Main");
  expect((await list()).designs[0]).not.toHaveProperty("inApp");
  await api("POST", "/api/designs/put-in", { slug: "one" });
  await api("POST", "/api/designs/take-out", { slug: "one" });
  expect(await shown(inspa!.appUrl)).toBe("Made in Main");
  expect((await steps()).at(-1)).toBe("Took out One");
});

it("keeps context for the project or for one design, without starting a design or touching the code", async () => {
  await launch();
  type Entry = { name: string; in: string; title: string; kind: string };
  const saved = async () => (await api<{ entries: Entry[]; design: boolean }>("GET", "/api/context")).body;
  const add = (name: string, to?: string) =>
    api<{ entry: Entry }>("POST", "/api/context", { kind: "text", name, content: `${name} says so`, ...(to ? { in: to } : {}) });
  expect(await add("Brief")).toMatchObject({ status: 200, body: { entry: { in: "project", title: "Brief" } } });
  expect(await add("Mine", "design")).toMatchObject({ status: 409 });
  expect((await list()).designs).toEqual([]);

  for (const name of ["One", "Two"]) await api("POST", "/api/designs", { name });
  await api("POST", "/api/designs/open", { slug: "one" });
  expect((await add("Call")).body.entry).toMatchObject({ in: "design", title: "Call" });
  expect(await saved()).toMatchObject({
    design: true,
    entries: [
      { title: "Call", in: "design" },
      { title: "Brief", in: "project" },
    ],
  });
  await api("POST", "/api/designs/open", { slug: "two" });
  expect((await saved()).entries.map((e) => e.title)).toEqual(["Brief"]);
  expect((await list()).designs.map((d) => d.changes)).toEqual([0, 0]);
  expect(git("status", "--porcelain", "--untracked-files=all")).not.toContain("context");

  const own = () => readdirSync(join(root, ".inspa", "sessions"), { recursive: true }).filter((f) => String(f).includes("Call"));
  expect(own()).toHaveLength(1);
  expect((await api("POST", "/api/designs/delete", { slug: "one" })).status).toBe(200);
  expect(own()).toEqual([]);
  expect((await saved()).entries.map((e) => e.title)).toEqual(["Brief"]);
}, 60_000);
