// Try it on a sample app, the server half (#1640, ON-5): the real launcher (`inspa desktop`) answers
// GET/POST /api/launcher/sample, and the copy it makes opens through the launcher's set-up steps to the canvas.
//   - GET names Ledgerly (this is a repo build, so the template is examples/ledgerly)
//   - POST makes `<projects>/ledgerly`, a git repo with one commit and no node_modules; a second POST answers the same
//     folder and copies nothing
//   - opening that folder from the launcher home goes through the set-up view (starting the app) to the canvas, where
//     Ledgerly's own page renders. The copy has no node_modules; the install step itself is launcher-install.spec.ts's.
// The home row that calls POST ('Open Ledgerly') is the editor's #1393 (PR #1652, whose spec stubs this route); here
// the spec calls POST itself and opens the answered path the way the row does, through the home's folder field.
// Nothing reaches the network: `npm` is a fake first on the launcher's PATH (the pattern of launcher-install.spec.ts).
// Its `run dev` starts the repo's Vite. The projects folder is under examples/.e2e-* (gitignored), so the copy resolves
// react, vite and @inspa/vite-plugin from the repo's node_modules, as makeDemoCopy's copies do (and the launcher finds
// nothing to install).
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, test } from "@playwright/test";
import { isWindows, product, removeDir } from "./helpers.js";
import { startLauncher, type E2eLauncher } from "./launcher-helpers.js";

test.skip(
  isWindows,
  "the fake package manager is a script with a shebang line",
);

const VITE = join(product, "node_modules", "vite", "bin", "vite.js");
const FAKE_NPM = `#!${process.execPath}
const fs = require("node:fs");
const argv = process.argv.slice(2);
if (argv.includes("--version")) { console.log("10.9.9"); process.exit(0); }
if (argv[0] === "run") {
  const kid = require("node:child_process").spawn(process.execPath, [${JSON.stringify(VITE)}, ...argv.slice(argv.indexOf("--") + 1)], { stdio: "inherit" });
  kid.on("exit", (code) => process.exit(code ?? 1));
  return;
}
console.log("npm info using npm@10.9.9");
fs.mkdirSync("node_modules", { recursive: true });
console.log("added 0 packages in 1s");
`;

let launcher: E2eLauncher;
let tmp = "";
let projects = "";
let bin = "";

test.beforeAll(async () => {
  tmp = mkdtempSync(join(product, "examples", ".e2e-sample-"));
  projects = join(tmp, "Inspa");
  // Outside the repo: its package.json says "type": "module", and the fake is CommonJS.
  bin = mkdtempSync(join(tmpdir(), "inspa-sample-npm-"));
  writeFileSync(join(bin, "npm"), FAKE_NPM);
  chmodSync(join(bin, "npm"), 0o755);
  launcher = await startLauncher({
    env: {
      INSPA_PROJECTS_DIR: projects,
      INSPA_DESKTOP_SAMPLE: undefined,
      PATH: `${bin}${delimiter}${process.env.PATH}`,
    },
  });
});

test.afterAll(async () => {
  await launcher?.close();
  if (tmp) removeDir(tmp);
  if (bin) removeDir(bin);
});

const call = async <T>(method: "GET" | "POST"): Promise<T> => {
  const res = await fetch(new URL("/api/launcher/sample", launcher.url), {
    method,
    headers: {
      "X-Inspa-Token": launcher.token,
      ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
    },
    ...(method === "POST" ? { body: "{}" } : {}),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as T;
};

test("the sample route makes one Ledgerly copy, and it opens through the set-up steps to the canvas", async ({
  page,
}) => {
  test.setTimeout(240_000);
  expect(await call("GET")).toEqual({ sample: { name: "Ledgerly" } });

  const first = await call<{ path: string; name: string }>("POST");
  expect(first).toEqual({ path: join(projects, "ledgerly"), name: "Ledgerly" });
  expect(existsSync(join(first.path, "node_modules"))).toBe(false);
  const commits = spawnSync("git", ["rev-list", "--count", "HEAD"], {
    cwd: first.path,
    encoding: "utf8",
  });
  expect(commits.stdout.trim()).toBe("1");
  const madeAt = statSync(join(first.path, "package.json")).mtimeMs;
  expect(await call("POST")).toEqual(first);
  expect(statSync(join(first.path, "package.json")).mtimeMs).toBe(madeAt);
  expect(readdirSync(projects)).toEqual(["ledgerly"]);

  // Open it as the row does: the answered path, into the home. The set-up view, then the canvas.
  await page.goto(launcher.url);
  const field = page.getByLabel("Folder path");
  await field.focus();
  await page.keyboard.insertText(first.path);
  await page.keyboard.press("Enter");
  // The set-up view shows its steps (here the app's: the packages resolve from the repo, see the top of this file).
  await expect(
    page.getByRole("heading", { name: "Starting your app" }),
  ).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("launcher-setup")).toContainText(first.path);
  await page.screenshot({ path: test.info().outputPath("sample-setup.png") });
  const origin = new URL(launcher.url).origin;
  await page.waitForURL((to) => to.origin !== origin, {
    timeout: 180_000,
    waitUntil: "commit",
  });
  // The canvas: a project with no saved canvas is laid out from its routes, so Ledgerly's four pages are its screens.
  for (const route of ["/dashboard", "/invoices", "/customers", "/settings"])
    await expect(page.getByText(route, { exact: true })).toBeVisible({
      timeout: 120_000,
    });
  await expect(page.getByText("Running", { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("sample-canvas.png") });
});
