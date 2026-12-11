// A pasted link becomes context the agent can read (#1216; master doc › PM-Specs-DX › DX-5, C02 Home › Add context ›
// Paste a link, Decisions › Context), on the Ledgerly demo with INSPA_AGENT=fake. Every fetch goes to a local fixture
// server on a free port (allowed through INSPA_CONTEXT_FETCH_ALLOW); the credential-shaped string is built at run time.
//   1. A link to a fixture page: the context row shows the page's title; inspa/context/<slug>.link.md holds the URL and
//      a readable excerpt (no scripts, no navigation).
//   2. A page holding a credential-shaped string is saved with it redacted.
//   3. A link to a page that 404s, or that times out, is kept with its URL and the row shows the one plain sentence.
//   4. Re-adding the same link refreshes it: no -2 file.
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

test.describe.configure({ mode: "serial" });

const UNREAD = "Couldn't read this page; the agent gets the link only.";

test.describe("Home › Add context › Paste a link (#1216)", () => {
  let app = "";
  let config = "";
  let inspa: ChildProcess | undefined;
  let baseUrl = "";
  let fixture: Server | undefined;
  let site = "";
  const key = ["sk", "live", "Ab3".repeat(4) + "Zq9".repeat(4) + "x7Y".repeat(4)].join("_");

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    fixture = createServer((req, res) => {
      if (req.url === "/brief") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(
          "<html><head><title>Q4 invoices brief</title><script>track()</script></head><body><nav>Home · Pricing</nav>" +
            "<main><h1>Q4 invoices brief</h1><p>Overdue rows get one quiet colour.</p></main></body></html>",
        );
      } else if (req.url === "/setup") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(`<title>Staging setup</title><p>Use ${key} for staging.</p>`);
      } else if (req.url === "/slow") {
        setTimeout(() => res.writeHead(200, { "content-type": "text/html" }).end("<title>Late</title>"), 15_000);
      } else {
        res.writeHead(404, { "content-type": "text/html" }).end("<title>Not found</title>");
      }
    });
    await new Promise<void>((r) => fixture!.listen(0, "127.0.0.1", r));
    const host = `127.0.0.1:${(fixture.address() as AddressInfo).port}`;
    site = `http://${host}`;
    app = makeDemoCopy(".e2e-home-link-context-");
    seedWorkspace(app);
    config = mkdtempSync(join(tmpdir(), "inspa-e2e-config-"));
    const started = await startInspa(app, { INSPA_CONFIG_DIR: config, INSPA_CONTEXT_FETCH_ALLOW: host });
    inspa = started.child;
    baseUrl = started.url;
  });

  test.afterAll(async () => {
    if (inspa) await killTree(inspa);
    fixture?.closeAllConnections();
    await new Promise<void>((r) => (fixture ? fixture.close(() => r()) : r()));
    for (const d of [app, config]) if (d) await removeDir(d);
  });

  const ctx = () => join(app, "inspa", "context");

  async function openHome(page: Page) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/", baseUrl).toString());
    await expect(page.getByTestId("editor-frame").first()).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press("ControlOrMeta+Shift+KeyH");
    await expect(page.getByRole("dialog", { name: "Home" })).toBeVisible();
    await page.locator('[data-testid^="editor-home-project-"]').first().click();
  }

  /** Polish evidence: the Add context section, light and dark. */
  async function shoot(page: Page, name: string) {
    const section = page.getByTestId("editor-home-add-context");
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await section.screenshot({ path: test.info().outputPath(`${name}-${scheme}.png`), animations: "disabled" });
    }
    await page.emulateMedia({ colorScheme: "light" });
  }

  async function paste(page: Page, url: string) {
    await page.getByRole("button", { name: "Paste a link" }).click();
    await page.getByTestId("editor-home-context-url").fill(url);
    await page.getByTestId("editor-home-context-add").click();
  }

  test("1, 2. a fetched page: the row shows its title; the file holds the URL and a redacted, readable excerpt", async ({ page }) => {
    await openHome(page);
    await paste(page, `${site}/brief`);
    const row = page.getByTestId("editor-home-context-row");
    await expect(row).toContainText("Q4 invoices brief", { timeout: 15_000 });
    await expect(row).toContainText("Added. The agent can read this page.");
    await expect(row).not.toHaveAttribute("data-unread");
    await shoot(page, "row-fetched");
    const name = readdirSync(ctx()).find((f) => f.endsWith(".link.md"))!;
    const body = readFileSync(join(ctx(), name), "utf8");
    expect(body).toContain(`<${site}/brief>`);
    expect(body).toContain("Overdue rows get one quiet colour.");
    expect(body).not.toMatch(/track\(\)|Pricing/);

    await paste(page, `${site}/setup`);
    await expect(row).toContainText("Staging setup", { timeout: 15_000 });
    const setup = readdirSync(ctx()).find((f) => f.includes("setup"))!;
    const saved = readFileSync(join(ctx(), setup), "utf8");
    expect(saved).not.toContain(key);
    expect(saved).toMatch(/Use .*REDACTED.* for staging\./i);
  });

  test("3. a page that 404s or times out keeps the link, and the row says one plain sentence", async ({ page }) => {
    test.setTimeout(60_000);
    await openHome(page);
    const row = page.getByTestId("editor-home-context-row");
    for (const path of ["/gone", "/slow"]) {
      await paste(page, `${site}${path}`);
      await expect(row).toHaveAttribute("data-unread", "", { timeout: 20_000 });
      await expect(row).toContainText(UNREAD);
      await expect(row).not.toContainText(/404|HTTP|timeout|Error|stack/i);
      const file = readdirSync(ctx()).find((f) => f.includes(path.slice(1)))!;
      const body = readFileSync(join(ctx(), file), "utf8");
      expect(body.startsWith("# ")).toBe(true);
      expect(body.endsWith(`\n\n<${site}${path}>\n\n${UNREAD}\n`)).toBe(true);
    }
    await shoot(page, "row-unread");
  });

  test("4. re-adding the same link refreshes it instead of adding a -2", async ({ page }) => {
    await openHome(page);
    const before = readdirSync(ctx()).sort();
    await paste(page, `${site}/brief`);
    await expect(page.getByTestId("editor-home-context-row")).toContainText("Q4 invoices brief", { timeout: 15_000 });
    expect(readdirSync(ctx()).sort()).toEqual(before);
  });
});
