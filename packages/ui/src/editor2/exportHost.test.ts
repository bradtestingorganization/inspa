import { describe, expect, it, vi } from "vitest";
import { exportCommands } from "./exportHost.js";

function served(body: unknown, ok = true) {
  return vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST")
      return new Response(new Blob(["PK"]), {
        status: 200,
        headers: { "Content-Type": "application/zip" },
      });
    void url;
    return new Response(JSON.stringify(body), {
      status: ok ? 200 : 500,
      headers: { "Content-Type": "application/json" },
    });
  });
}

describe("exportCommands (C07 Export ▾ in the new editor)", () => {
  it("gives a repo project no menu", async () => {
    const c = exportCommands({
      project: () => "Ledgerly",
      fetchImpl: served({
        static: false,
        targets: [],
      }) as unknown as typeof fetch,
    });
    expect(await c.loadExport!(false)).toBeNull();
  });

  it("offers only the targets the server serves, in C07's order", async () => {
    const f = served({ static: true, targets: ["webflow", "zip", "mystery"] });
    const c = exportCommands({
      project: () => "Spring campaign",
      fetchImpl: f as unknown as typeof fetch,
    });
    const menu = await c.loadExport!(true);
    expect(menu?.items.map((i) => i.label)).toEqual(["Zip", "Webflow"]);
    expect(menu?.cloud).toBeNull();
    expect(menu?.note).toMatch(/No CMS/);
    expect(f).toHaveBeenCalledWith("/api/static/export");
  });

  it("words the detail lines by the file: plain in a draft, file names in a repo file", async () => {
    const c = exportCommands({
      project: () => "x",
      fetchImpl: served({
        static: true,
        targets: ["shopify"],
      }) as unknown as typeof fetch,
    });
    expect((await c.loadExport!(true))?.items[0]?.detail).not.toMatch(/\.liquid/);
    expect((await c.loadExport!(false))?.items[0]?.detail).toMatch(/\.liquid/);
  });

  it("gives no menu when nothing is served or the server fails", async () => {
    expect(
      await exportCommands({
        project: () => "x",
        fetchImpl: served({
          static: true,
          targets: [],
        }) as unknown as typeof fetch,
      }).loadExport!(true),
    ).toBeNull();
    expect(
      await exportCommands({
        project: () => "x",
        fetchImpl: served({}, false) as unknown as typeof fetch,
      }).loadExport!(true),
    ).toBeNull();
  });

  it("runs a pick: posts the target and saves <project>-<suffix>.zip", async () => {
    const f = served({ static: true, targets: ["shopify"] });
    const save = vi.fn();
    const c = exportCommands({
      project: () => "Spring campaign",
      fetchImpl: f as unknown as typeof fetch,
      save,
    });
    const out = await c.runExport!("shopify");
    expect(out).toEqual({
      ok: true,
      text: "Saved spring-campaign-shopify.zip",
    });
    expect(save).toHaveBeenCalledWith(expect.anything(), "spring-campaign-shopify.zip");
    const post = f.mock.calls.find((call) => call[1]?.method === "POST");
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ target: "shopify" });
  });

  it("refuses a target the menu doesn't know, in plain words", async () => {
    const c = exportCommands({
      project: () => "x",
      fetchImpl: served({}) as unknown as typeof fetch,
    });
    expect(await c.runExport!("pdf")).toEqual({
      ok: false,
      text: "This export isn't available for this project.",
    });
  });
});
