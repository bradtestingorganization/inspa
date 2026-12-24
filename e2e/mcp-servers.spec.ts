// An MCP server of the chat on examples/ledgerly: pasted, connected to, allowed more, removed. The server is one this test
// runs. What a run does with it is in packages/agents/src/extra-servers.test.ts.
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let app = "";
let home = "";
let inspa: ChildProcess | undefined;
let web: Server | undefined;

const TOOLS = [
  { name: "search_pages", description: "Finds pages", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
  { name: "delete_page", description: "Deletes one", inputSchema: { type: "object" } },
];

test.use({ actionTimeout: 20_000 });
test.afterEach(async () => {
  if (inspa) await killTree(inspa);
  web?.closeAllConnections();
  web?.close();
  if (app) await removeDir(app);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a server is pasted, connected to, allowed more and removed", async ({ page }) => {
  test.setTimeout(180_000);
  web = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += String(d)));
    req.on("end", () => {
      const m = body ? (JSON.parse(body) as { id?: number; method: string; params?: { protocolVersion?: string } }) : undefined;
      if (m?.id === undefined) return void res.writeHead(m ? 202 : 405).end();
      const result =
        m.method === "initialize"
          ? { protocolVersion: m.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "t", version: "1" } }
          : { tools: TOOLS };
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
    });
  });
  await new Promise<void>((r) => web!.listen(0, "127.0.0.1", r));
  const address = `http://127.0.0.1:${(web.address() as AddressInfo).port}/mcp`;

  app = makeDemoCopy(".e2e-mcp-servers-");
  // Where the person's own servers are kept: not this computer's.
  home = mkdtempSync(join(tmpdir(), "inspa-mcp-servers-"));
  const started = await startInspa(app, { XDG_CONFIG_HOME: home, APPDATA: home, HOME: home });
  inspa = started.child;
  await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", started.url).toString());
  await expect(page.getByTestId("editor-frame").first()).toBeVisible({ timeout: 60_000 });

  await page.getByTestId("editor-mark").click();
  await page.getByTestId("editor-menu-extras").click();
  const list = page.getByTestId("extras-servers");
  await expect(list).toContainText("None yet");
  await page.getByTestId("extras-add-server").click();
  const add = page.getByTestId("server-add-dialog");
  await add.getByTestId("server-search").fill(address);
  await add.getByLabel("Name").fill("Our notes");
  await add.getByTestId("server-add").click();
  await expect(add).toContainText("2 tools");
  await add.getByRole("button", { name: "Done" }).click();
  await expect(list).toContainText("1 tool, only reads");

  await list.getByRole("button", { name: "Open Our notes" }).click();
  const dialog = page.getByTestId("server-dialog");
  await dialog.getByRole("button", { name: "Everything it can" }).click();
  await expect(dialog).toContainText("without asking you first");
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(list).toContainText("2 tools, may change things");
  await list.getByRole("button", { name: "Open Our notes" }).click();
  await dialog.getByRole("button", { name: "Remove" }).click();
  await expect(list).toContainText("None yet");
});
