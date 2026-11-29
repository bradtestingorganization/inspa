/** Export ▾ for HTML/CSS projects (#566 part 4): only served targets, the Cloud line, no paths in a draft, runExport. */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EXPORT_API_PATH,
  EXPORT_CLOUD_LINE,
  EXPORT_FAILED,
  EXPORT_NOTE,
  EXPORT_UNAVAILABLE,
  EXPORT_UNREACHABLE,
  exportFilename,
  exportMenu,
  exportPending,
  runExport,
} from "./exportMenu.js";
import { FILE_DEPTHS } from "./fileDepth.js";
import { gitWordsIn } from "./shell.js";

const ALL = ["zip", "web-components", "shopify", "webflow"];
const zipResponse = (bytes = 4) =>
  new Response(new Uint8Array(bytes), { status: 200, headers: { "Content-Type": "application/zip" } });

describe("exportMenu", () => {
  it("offers only the targets the server serves, in C07's order, and none it doesn't know", () => {
    const menu = exportMenu({ projectKind: "html-css", targets: ["web-components", "zip", "pdf"], depth: "draft", cloud: false })!;
    expect(menu.label).toBe("Export");
    expect(menu.items.map((i) => i.target)).toEqual(["zip", "web-components"]);
    const all = exportMenu({ projectKind: "html-css", targets: ALL, depth: "draft", cloud: false })!;
    expect(all.items.map((i) => i.label)).toEqual(["Zip", "Shopify sections", "Webflow", "Web components"]);
  });

  it("has no menu when nothing is served, so there is never a dead item", () => {
    expect(exportMenu({ projectKind: "html-css", targets: [], depth: "draft", cloud: true })).toBeNull();
  });

  it("gives a repo project no Export item", () => {
    for (const depth of FILE_DEPTHS) expect(exportMenu({ projectKind: "repo", targets: ALL, depth, cloud: true })).toBeNull();
  });

  it("shows the Cloud line only when Cloud is connected; the no-CMS note always", () => {
    const on = exportMenu({ projectKind: "html-css", targets: ["zip"], depth: "draft", cloud: true })!;
    const off = exportMenu({ projectKind: "html-css", targets: ["zip"], depth: "draft", cloud: false })!;
    expect(on.cloud).toBe(EXPORT_CLOUD_LINE);
    expect(off.cloud).toBeNull();
    expect(on.note).toBe(EXPORT_NOTE);
    expect(off.note).toBe("No CMS: inspa isn't a site builder.");
  });

  it("keeps file paths out of a draft and adds them in a file with code behind it; no git words anywhere", () => {
    const draft = exportMenu({ projectKind: "html-css", targets: ALL, depth: "draft", cloud: true })!;
    for (const item of draft.items) {
      expect(item.detail, item.target).not.toMatch(/[\w*-]+\/|\.(liquid|js|json|css|html)\b/);
      expect(gitWordsIn(`${item.label} ${item.detail}`)).toEqual([]);
    }
    const repo = exportMenu({ projectKind: "html-css", targets: ALL, depth: "repo", cloud: true })!;
    expect(repo.items.find((i) => i.target === "shopify")!.detail).toContain("sections/*.liquid");
    expect(gitWordsIn([draft.cloud, draft.note].join(" "))).toEqual([]);
  });
});

describe("exportFilename", () => {
  it("is <project>-site.zip, the target's name for the others", () => {
    expect(exportFilename("Spring campaign", "zip")).toBe("spring-campaign-site.zip");
    expect(exportFilename("Juniper Tea", "shopify")).toBe("juniper-tea-shopify.zip");
    expect(exportFilename("Juniper Tea", "web-components")).toBe("juniper-tea-web-components.zip");
    expect(exportFilename("***", "webflow")).toBe("project-webflow.zip");
  });
});

describe("runExport", () => {
  afterEach(() => expect(exportPending()).toBe(false));

  it("posts the target and saves the zip it gets back", async () => {
    const fetchImpl = vi.fn(async () => zipResponse(7));
    const save = vi.fn();
    const out = await runExport("zip", fetchImpl as unknown as typeof fetch, { project: "Juniper Tea", save });
    expect(out).toEqual({ ok: true, filename: "juniper-tea-site.zip", bytes: 7 });
    expect(fetchImpl).toHaveBeenCalledWith(EXPORT_API_PATH, expect.objectContaining({ method: "POST", body: '{"target":"zip"}' }));
    expect(save).toHaveBeenCalledTimes(1);
    const [blob, name] = save.mock.calls[0]!;
    expect(name).toBe("juniper-tea-site.zip");
    expect((blob as Blob).size).toBe(7);
  });

  it("gives a plain sentence on a 500 and saves nothing", async () => {
    const save = vi.fn();
    const fetchImpl = async () => new Response('{"error":"Could not export the site: EACCES /x"}', { status: 500 });
    const out = await runExport("shopify", fetchImpl as typeof fetch, { save });
    expect(out).toEqual({ ok: false, error: EXPORT_FAILED });
    expect(save).not.toHaveBeenCalled();
  });

  it("says the export isn't available on a 400 or 404, and can't reach inspa when the request fails", async () => {
    expect(await runExport("webflow", (async () => new Response("", { status: 400 })) as typeof fetch, { save: vi.fn() })).toEqual({
      ok: false,
      error: EXPORT_UNAVAILABLE,
    });
    expect(await runExport("zip", (async () => new Response("", { status: 404 })) as typeof fetch, { save: vi.fn() })).toEqual({
      ok: false,
      error: EXPORT_UNAVAILABLE,
    });
    const down = async () => {
      throw new TypeError("Failed to fetch");
    };
    expect(await runExport("zip", down as typeof fetch, { save: vi.fn() })).toEqual({ ok: false, error: EXPORT_UNREACHABLE });
  });

  it("does nothing on a second click while one export is pending", async () => {
    let release!: (r: Response) => void;
    const fetchImpl = vi.fn(() => new Promise<Response>((r) => (release = r)));
    const save = vi.fn();
    const first = runExport("zip", fetchImpl as unknown as typeof fetch, { save });
    expect(exportPending()).toBe(true);
    expect(await runExport("zip", fetchImpl as unknown as typeof fetch, { save })).toEqual({ ok: false, busy: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    release(zipResponse());
    expect((await first).ok).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("says so when saving fails", async () => {
    const save = () => {
      throw new Error("cancelled");
    };
    const out = await runExport("zip", (async () => zipResponse()) as typeof fetch, { project: "a", save });
    expect(out).toEqual({ ok: false, error: "Couldn't save a-site.zip. Try again, or pick another folder." });
  });
});
