import { describe, expect, it, vi } from "vitest";
import type { BlankDraftLayout } from "../blankDraftModel.js";
import { DRAFT_CODEGEN_UNREACHABLE, httpDraftCodegen } from "./draftCodegen.js";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const layout: BlankDraftLayout = {
  draft: "blank-draft",
  items: [
    { component: "Button", import: "src/components/Button.tsx", props: {}, x: 0, y: 0, w: 320, h: 160 },
    { component: "Card", import: "src/components/Card.tsx", props: { title: "Hi" }, x: 400, y: 0, w: 320, h: 160 },
  ],
};

const written = { ok: true, name: "blank-draft", file: "inspa/drafts/blank-draft/A.tsx", files: [], layout: {}, offToken: [] };

describe("httpDraftCodegen (#230)", () => {
  it("PUTs the arrangement and answers with the server's file", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => json(200, written));
    const r = await httpDraftCodegen({ base: "http://127.0.0.1:1", fetchImpl }).makeCode(layout);
    expect(r).toEqual({ file: "inspa/drafts/blank-draft/A.tsx", items: 2, written: true, offToken: [] });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("http://127.0.0.1:1/api/drafts/blank-draft/arrangement");
    expect(init?.method).toBe("PUT");
    expect((init?.headers as Record<string, string>)["content-type"]).toBe("application/json");
    expect(JSON.parse(String(init?.body))).toEqual({ items: layout.items });
  });

  it("makes the blank draft under the canvas's name when the server has none, then writes it", async () => {
    const answers = [
      json(404, { ok: false, error: "There is no blank draft with that name.", reason: "not-found" }),
      json(200, { ok: true, name: "blank-draft" }),
      json(200, written),
    ];
    const fetchImpl = vi.fn<typeof fetch>(async () => answers.shift()!);
    const r = await httpDraftCodegen({ base: "", fetchImpl }).makeCode(layout);
    expect(r.written).toBe(true);
    expect(fetchImpl.mock.calls.map(([u, i]) => `${i?.method} ${String(u)}`)).toEqual([
      "PUT /api/drafts/blank-draft/arrangement",
      "POST /api/drafts/blank",
      "PUT /api/drafts/blank-draft/arrangement",
    ]);
    expect(JSON.parse(String(fetchImpl.mock.calls[1]![1]?.body))).toEqual({ name: "blank-draft" });
  });

  it("rejects with the server's plain sentence", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => json(409, { ok: false, error: "Another edit is still running. Wait for it to finish.", reason: "busy" }));
    await expect(httpDraftCodegen({ base: "", fetchImpl }).makeCode(layout)).rejects.toThrow("Another edit is still running. Wait for it to finish.");
  });

  it("never shows a page that isn't the server's answer, nor a network error", async () => {
    const html = vi.fn<typeof fetch>(async () => new Response("<html>gateway</html>", { status: 502, headers: { "content-type": "text/html" } }));
    await expect(httpDraftCodegen({ base: "", fetchImpl: html }).makeCode(layout)).rejects.toThrow(DRAFT_CODEGEN_UNREACHABLE);
    const down = vi.fn<typeof fetch>(async () => {
      throw new TypeError("fetch failed: ECONNREFUSED 127.0.0.1");
    });
    await expect(httpDraftCodegen({ base: "", fetchImpl: down }).makeCode(layout)).rejects.toThrow(DRAFT_CODEGEN_UNREACHABLE);
  });

  it("keeps one request in flight: a second Make code waits for the first, even when the first fails", async () => {
    let open = 0;
    let most = 0;
    let n = 0;
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      open++;
      most = Math.max(most, open);
      await new Promise((r) => setTimeout(r, 5));
      open--;
      return n++ === 0
        ? json(400, { ok: false, error: "Placement 1 is not a component in this project's library.", reason: "unknown-component" })
        : json(200, written);
    });
    const codegen = httpDraftCodegen({ base: "", fetchImpl });
    const [a, b] = await Promise.allSettled([codegen.makeCode(layout), codegen.makeCode(layout)]);
    expect(a.status).toBe("rejected");
    expect(b).toMatchObject({ status: "fulfilled", value: { written: true } });
    expect(most).toBe(1);
  });
});
