// The pages' pictures (GET /api/canvas/shot, with the real screenshot browser) of a tiny app that finds its
// pages in the browser: after the first load the other pages are reached inside the app, each picture is of its own
// page, and a page that is empty or that the app doesn't have is told apart from a good one.
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { startInspaServer, type InspaServer } from "inspa";
import { removeDir } from "./helpers";

const APP = `<!doctype html><body><script>
const pages = { "/": "Home page", "/a": "Page A", "/b": "Page B", "/empty": "" };
const show = () => { document.body.textContent = pages[location.pathname] ?? "404\\nPage not found"; };
addEventListener("popstate", show); show();
</script></body>`;

let server: Server;
let base = "";
let loads: string[] = [];
test.beforeAll(async () => {
  process.env.INSPA_SKIP_BROWSER_CHECK = "1"; // no pictures ahead of the ones asked for here
  server = createServer((req, res) => {
    if (req.headers["sec-fetch-dest"] === "document") loads.push(req.url ?? "");
    res.writeHead(200, { "content-type": "text/html" }).end(APP);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
test.afterAll(() => void server.close());

/** Inspa on a project of its own, so no picture comes from another one's cache. */
async function inspa(): Promise<{ take(route: string): Promise<{ png: string; note: string | null }>; close(): Promise<void> }> {
  const root = mkdtempSync(join(tmpdir(), "inspa-pictures-"));
  writeFileSync(join(root, "index.html"), APP);
  const server: InspaServer = await startInspaServer({ uiDir: root, projectRoot: root, appUrl: `${base}/`, port: 0 });
  return {
    async take(route) {
      const res = await fetch(`${server.url}api/canvas/shot?route=${route}&w=300&h=200&v=1`);
      expect(res.status, route).toBe(200);
      return { png: Buffer.from(await res.arrayBuffer()).toString("base64"), note: res.headers.get("x-inspa-picture") };
    },
    async close() {
      await server.close();
      await removeDir(root);
    },
  };
}

test("pages of one app are pictured without loading it again, each as its own page", async () => {
  test.setTimeout(150_000);
  const first = await inspa();
  const second = await inspa();
  try {
    const loaded = await first.take("/b");
    loads = [];
    const home = await second.take("/");
    const a = await second.take("/a");
    const b = await second.take("/b");
    expect(loads).toEqual(["/"]);
    expect(b.png).toBe(loaded.png);
    expect(new Set([home.png, a.png, b.png]).size).toBe(3);
    expect([home.note, a.note, b.note]).toEqual([null, null, null]);
    expect((await second.take("/nowhere")).note).toBe("missing");
    expect((await second.take("/404")).note).toBeNull();
    expect((await second.take("/empty")).note).toBe("blank");
  } finally {
    await first.close();
    await second.close();
  }
});
