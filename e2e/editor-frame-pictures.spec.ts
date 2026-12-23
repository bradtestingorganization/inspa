// The pages' pictures (packages/cli/src/canvas-shot-api.ts, the real screenshot browser) of a tiny app that finds its
// pages in the browser: after the first load the other pages are reached inside the app, each picture is of its own
// page, and a page that is empty or that the app doesn't have is told apart from a good one.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { createPlaywrightCanvasShooter, type ShotNote } from "../packages/cli/dist/canvas-shot-api.js";

const APP = `<!doctype html><body><script>
const pages = { "/": "Home page", "/a": "Page A", "/b": "Page B", "/empty": "" };
const show = () => { document.body.textContent = pages[location.pathname] ?? "404\\nPage not found"; };
addEventListener("popstate", show); show();
</script></body>`;

let server: Server;
let base = "";
let loads: string[] = [];
test.beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.headers["sec-fetch-dest"] === "document") loads.push(req.url ?? "");
    res.writeHead(200, { "content-type": "text/html" }).end(APP);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
test.afterAll(() => void server.close());

test("pages of one app are pictured without loading it again, each as its own page", async () => {
  test.setTimeout(150_000);
  const shooter = createPlaywrightCanvasShooter(60_000, 8);
  try {
    const take = async (route: string, source: string) => {
      let note: ShotNote | undefined;
      const png = await shooter.shoot({ url: base + route, width: 300, height: 200, theme: null, scheme: null, source }, (_, facts) => (note = facts.note));
      return { png: png.toString("base64"), note };
    };
    const fresh = await take("/b", "before an edit");
    loads = [];
    const home = await take("/", "now");
    const a = await take("/a", "now");
    const b = await take("/b", "now");
    expect(loads).toEqual(["/"]);
    expect(b.png).toBe(fresh.png);
    expect(new Set([home.png, a.png, b.png]).size).toBe(3);
    expect([home.note, a.note, b.note]).toEqual([undefined, undefined, undefined]);
    expect((await take("/nowhere", "now")).note).toBe("missing");
    expect((await take("/404", "now")).note).toBeUndefined();
    expect((await take("/empty", "now")).note).toBe("blank");
  } finally {
    await shooter.close();
  }
});
