// Screens are routes, SR-2 (#1138): a prompt aimed at a screen edits that screen's page only, never the router or the
// shared shell. On the react-router fixture (SR-7), with the fake agent:
// - "Overdue rows louder" on the Projects screen changes src/screens/ProjectsPage.tsx and nothing else (git diff);
// - the request's own-files hint can't widen the scope, and today's frame target (the <Route> line) is re-anchored;
// - a whole-screen run is open from the start, so NEEDS_WIDER_SEARCH takes no second try.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, openDesign, product, removeDir, startInspa } from "./helpers";

const fixture = join(product, "e2e", "fixtures", "react-router-app");
const PAGE = "src/screens/ProjectsPage.tsx";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-screen-edit-", fixture);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = await openDesign(started.url);
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

const git = (...args: string[]) => execFileSync("git", args, { cwd: designDir(app), stdio: "pipe" }).toString();
/** The files the run changed since the baseline, from git. */
const changed = () =>
  git("status", "--porcelain", "--untracked-files=all", "--", "src")
    .split("\n")
    .filter(Boolean)
    .map((l) => l.slice(3))
    .sort();

interface Reply {
  files: string[];
  message?: string;
}

test("a prompt on the Projects screen edits only its page, never App.tsx or the layout", async ({ request }) => {
  test.setTimeout(120_000);
  const headers = { origin: new URL(baseUrl).origin };
  const url = (path: string) => new URL(path, baseUrl).toString();
  const edit = async (data: Record<string, unknown>): Promise<Reply> => {
    const res = await request.post(url("/api/edit"), { headers, data, timeout: 90_000 });
    expect(res.status(), await res.text()).toBe(200);
    return (await res.json()) as Reply;
  };

  // The editor's contract (SR-3): the screen's landed route, and an own-files hint that names the shell too.
  const reply = await edit({ prompt: "Overdue rows louder", screen: { route: "/projects", own: [PAGE, "src/App.tsx", "src/layout/Layout.tsx"] } });
  expect(reply.files).toEqual([PAGE]);
  expect(changed()).toEqual([PAGE]);
  const diff = git("diff", "--", PAGE);
  expect(diff).toContain('+    <section data-inspa-edit="a"');
  git("checkout", "--", "src");

  // Today's frame target sends the <Route> line in App.tsx: the server re-anchors it on the page.
  const appTsx = git("show", "HEAD:src/App.tsx").split("\n");
  const routeLine = appTsx.findIndex((l) => l.includes('path="projects" element')) + 1;
  const declared = await edit({ prompt: "Overdue rows louder", selection: { src: `src/App.tsx:${routeLine}` }, screen: { route: "/projects" } });
  expect(declared.files).toEqual([PAGE]);
  expect(changed()).toEqual([PAGE]);
  git("checkout", "--", "src");

  // A dynamic route's concrete URL resolves to its page.
  const dynamic = await edit({ prompt: "Overdue rows louder", screen: { route: "/projects/orchard" } });
  expect(dynamic.files).toEqual(["src/screens/ProjectPage.tsx"]);
  git("checkout", "--", "src");

  // A whole screen already runs open, so asking for a wider search (`fake:wider`) takes no second try.
  const wider = await edit({ prompt: "Overdue rows louder fake:wider", screen: { route: "/projects" } });
  expect(wider.files).toEqual([PAGE]);
  expect(wider.message ?? "").not.toContain("Needed a wider search");
  git("checkout", "--", "src");

  // A route with no page of its own is refused up front with no selection, not run on the router.
  const res = await request.post(url("/api/edit"), { headers, data: { prompt: "louder", screen: { route: "/nowhere" } } });
  expect(res.status()).toBe(400);
  expect(changed()).toEqual([]);
});
