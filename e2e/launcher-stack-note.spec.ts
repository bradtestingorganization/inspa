// ON-2 UI half (#1617, master doc › PM-Specs-ON): the launcher shows what the support matrix says about the app's stack
// when it opens, word for word as the open answer carries it (#1532), once per project, before the editor:
//   - e2e/fixtures/next16-app (Next 16, App Router, Turbopack by default) shows the open answer's sentence exactly;
//   - a React 19.0 Vite app shows the sentence, and Show the change opens the fix and the change inspa init makes;
//   - Open the project goes on to the editor, and the next open of the same folder goes straight there.
// The apps are copies with their packages stubbed (a package.json per dependency, so nothing is installed) and a few
// lines of node as their dev script, as in launcher-open-pipeline.spec.ts:
// the note is read from package.json and node_modules, the same way it is for the real install.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { removeDir } from "./helpers.js";
import { startLauncher, type E2eLauncher } from "./launcher-helpers.js";

const FIXTURES = fileURLToPath(new URL("./fixtures/", import.meta.url));

// The launcher starts it as `npm run dev -- --port N` and waits for that port (launcher-open-pipeline.spec.ts).
const DEV = (title: string) => `import { createServer } from "node:http";
const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
createServer((req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end("<!doctype html><title>${title}</title><h1>${title}</h1>"); }).listen(port, "localhost", () => console.log("  Local:   http://localhost:" + port + "/"));
`;

interface Note {
  text: string;
  fix?: string;
  init?: string;
}

let launcher: E2eLauncher;
let tmp = "";
let next16 = "";
let react190 = "";

/** Every dependency of `dir`'s package.json, "installed" as a package.json at the version it names. */
function stubPackages(dir: string): void {
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Record<string, Record<string, string> | undefined>;
  for (const [name, range] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
    const at = join(dir, "node_modules", name);
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, "package.json"), JSON.stringify({ name, version: range.replace(/^[\^~]/, "") }));
  }
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "inspa-stack-note-")));

  // The Next 16 fixture as it is, but for its dev script (no install: the stubs stand in for next and react).
  next16 = join(tmp, "next16-app");
  cpSync(join(FIXTURES, "next16-app"), next16, { recursive: true, filter: (src) => !src.endsWith("package-lock.json") });
  const pkg = JSON.parse(readFileSync(join(next16, "package.json"), "utf8")) as { scripts: Record<string, string> };
  pkg.scripts.dev = "node dev.mjs";
  writeFileSync(join(next16, "package.json"), JSON.stringify(pkg, null, 2));
  writeFileSync(join(next16, "dev.mjs"), DEV("Next 16 app"));
  stubPackages(next16);

  // A Vite app on React 19.0 with a vite.config inspa init can edit.
  react190 = join(tmp, "vite-react190");
  mkdirSync(join(react190, "src"), { recursive: true });
  writeFileSync(
    join(react190, "package.json"),
    JSON.stringify({
      name: "vite-react190",
      private: true,
      type: "module",
      scripts: { dev: "node dev.mjs" },
      dependencies: { react: "19.0.0", "react-dom": "19.0.0" },
      devDependencies: { vite: "6.0.0", "@vitejs/plugin-react": "4.3.4" },
    }),
  );
  writeFileSync(
    join(react190, "vite.config.js"),
    'import { defineConfig } from "vite";\nimport react from "@vitejs/plugin-react";\n\nexport default defineConfig({\n  plugins: [react()],\n});\n',
  );
  writeFileSync(
    join(react190, "index.html"),
    '<!doctype html><title>React 19.0 app</title><div id="root"></div><script type="module" src="/src/main.jsx"></script>',
  );
  writeFileSync(
    join(react190, "src", "main.jsx"),
    'import { createRoot } from "react-dom/client";\ncreateRoot(document.getElementById("root")).render(<h1>React 19.0 app</h1>);\n',
  );
  writeFileSync(join(react190, "dev.mjs"), DEV("React 19.0 app"));
  stubPackages(react190);

  launcher = await startLauncher();
});

test.afterAll(async () => {
  await launcher?.close();
  if (tmp) await removeDir(tmp);
});

/**
 * Type a folder into the home's path field and open it, and resolve with the open answer the page got. The answer is
 * read on its way to the page (it is passed on untouched): a page that goes on to the editor at once leaves no body behind.
 */
async function openFolder(page: Page, dir: string): Promise<{ editorUrl: string; note?: Note }> {
  let got: (answer: { status: number; body: { editorUrl: string; note?: Note } }) => void = () => {};
  const answer = new Promise<{ status: number; body: { editorUrl: string; note?: Note } }>((ok) => (got = ok));
  await page.route("**/api/launcher/open", async (route) => {
    const res = await route.fetch();
    got({ status: res.status(), body: (await res.json()) as { editorUrl: string; note?: Note } });
    await route.fulfill({ response: res });
  });
  const field = page.getByLabel("Folder path");
  await field.focus();
  await page.keyboard.insertText(dir);
  await page.keyboard.press("Enter");
  const { status, body } = await answer;
  await page.unroute("**/api/launcher/open");
  expect(status, launcher.output().slice(-2000)).toBe(200);
  return body;
}

for (const scheme of ["light", "dark"] as const) {
  test(`next16-app: the note's sentence exactly as the open answer carries it (${scheme})`, async ({ page }, info) => {
    test.setTimeout(180_000);
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(launcher.url);
    await page.evaluate(() => window.localStorage.clear());
    const answer = await openFolder(page, next16);
    expect(answer.note?.text).toMatch(/^Next\.js, App Router, Turbopack, React 19\.3\.1, without a build plugin: /);
    const note = page.getByTestId("stack-note");
    await expect(page.getByTestId("stack-note-text")).toHaveText(answer.note!.text, { useInnerText: true });
    await expect(page.getByRole("heading", { name: "Before you open next16-app" })).toBeFocused();
    // No fix for this stack: nothing behind a disclosure.
    await expect(page.getByTestId("stack-note-change")).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(`stack-note-next16-${scheme}.png`), fullPage: true });
    // Keyboard: Tab from the heading reaches Open the project, which goes on to the editor.
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Open the project" })).toBeFocused();
    await note.screenshot({ path: info.outputPath(`stack-note-next16-${scheme}-focus.png`) });
    await page.keyboard.press("Enter");
    await page.waitForURL((u) => u.toString() === answer.editorUrl, { timeout: 30_000 });

    // Once per project: the next open of the same folder goes straight to the editor.
    await page.goto(launcher.url);
    const again = await openFolder(page, next16);
    expect(again.note?.text).toBe(answer.note!.text);
    await page.waitForURL((u) => u.toString() === again.editorUrl, { timeout: 30_000 });
  });
}

test("a React 19.0 Vite app: the sentence, and Show the change opens the fix and the change inspa init makes", async ({ page }, info) => {
  test.setTimeout(180_000);
  await page.goto(launcher.url);
  await page.evaluate(() => window.localStorage.clear());
  const answer = await openFolder(page, react190);
  expect(answer.note?.text).toContain("React 19.0.0, without a build plugin");
  expect(answer.note?.init).toBeTruthy();
  await expect(page.getByTestId("stack-note-text")).toHaveText(answer.note!.text, { useInnerText: true });
  const summary = page.getByText("Show the change");
  await expect(page.getByLabel("The change inspa init makes")).toBeHidden();
  await summary.click();
  await expect(page.getByTestId("stack-note-fix")).toHaveText(answer.note!.fix!.replaceAll("`", ""));
  const change = page.getByLabel("The change inspa init makes");
  await expect(change).toBeVisible();
  expect(await change.textContent()).toBe(answer.note!.init!.trimEnd());
  // No git words outside "I ship code" (Terms): the shell never calls it a diff.
  await expect(page.getByTestId("launcher-setup")).not.toContainText(/\bdiff\b/i);
  await page.screenshot({ path: info.outputPath("stack-note-react190-light.png"), fullPage: true });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.screenshot({ path: info.outputPath("stack-note-react190-dark.png"), fullPage: true });
  await page.getByRole("button", { name: "Open the project" }).click();
  await page.waitForURL((u) => u.toString() === answer.editorUrl, { timeout: 30_000 });
});
