import { describe, expect, it, vi } from "vitest";
import { dataCommands, dataResult } from "./hostDataGaps.js";
import { reloadFrame } from "./hostFrameMenu.js";

const answer = (status: number, json: unknown = {}) => ({ status, ok: status >= 200 && status < 300, json });

describe("Missing data chip, host half (DA-6)", () => {
  it("reads the daemon's answers: no agent, a route that isn't there, an error with its words", () => {
    expect(dataResult(answer(200, { ok: true }))).toEqual({ ok: true });
    expect(dataResult(answer(409, { error: "no-agent" }))).toEqual({ ok: false, reason: "no-agent" });
    expect(dataResult(answer(200, { error: "no-agent" }))).toEqual({ ok: false, reason: "no-agent" });
    expect(dataResult(answer(404))).toEqual({ ok: false, reason: "unavailable" });
    expect(dataResult(answer(400, { error: "That JSON is too large" }))).toEqual({ ok: false, reason: "error", message: "That JSON is too large" });
  });

  it("generates for the keys asked and saves a fixture by hand, loading the frame again only on success", async () => {
    const iframe = { getAttribute: () => "/invoices", setAttribute: vi.fn() };
    const frame = { dataset: { frame: "f1" }, querySelector: () => iframe };
    const root = { querySelectorAll: () => [frame] } as unknown as ParentNode;
    const sent: Array<[string, unknown]> = [];
    let next = answer(200);
    const cmds = dataCommands(
      (id) => reloadFrame(root, id),
      async (path, body) => (sent.push([path, body]), next),
    );
    expect(await cmds.generateData!("f1", ["GET api.invoices"])).toEqual({ ok: true });
    expect(await cmds.saveFixture!("f1", "GET api.invoices", [{ id: 1 }], 500)).toEqual({ ok: true });
    expect(sent).toEqual([
      ["/api/data/generate", { endpoints: ["GET api.invoices"] }],
      ["/api/data/fixture", { key: "GET api.invoices", body: [{ id: 1 }], status: 500 }],
    ]);
    expect(iframe.setAttribute).toHaveBeenCalledTimes(2);
    next = answer(409, { error: "no-agent" });
    expect(await cmds.generateData!("f1", ["x"])).toEqual({ ok: false, reason: "no-agent" });
    expect(iframe.setAttribute).toHaveBeenCalledTimes(2);
    expect(
      await dataCommands(
        (id) => reloadFrame(root, id),
        async () => Promise.reject(new Error("offline")),
      ).generateData!("f1", ["x"]),
    ).toMatchObject({ ok: false, reason: "error" });
  });

  it("resets and slows through the frame's overlay, and saves a state without reloading (DA-7)", async () => {
    const iframe = { getAttribute: () => "/invoices", setAttribute: vi.fn() };
    const posted: unknown[] = [];
    const sent: Array<[string, unknown]> = [];
    const cmds = dataCommands(
      () => iframe.setAttribute("src", "/invoices"),
      async (path, body) => (sent.push([path, body]), answer(200, { ok: true })),
      () => ({ postMessage: (m: unknown) => void posted.push(m) }) as unknown as Window,
    );
    cmds.setDataSlow!("f1", true);
    cmds.resetData!("f1");
    expect(posted).toEqual([
      { type: "inspa:data-slow", version: 1, on: true },
      { type: "inspa:data-reset", version: 1 },
    ]);
    expect(iframe.setAttribute).toHaveBeenCalledTimes(1);
    expect(await cmds.saveDataState!("f1", "three", [{ key: "GET api.invoices", body: [1] }])).toEqual({ ok: true });
    expect(sent).toEqual([["/api/data/save-state", { name: "three", files: [{ key: "GET api.invoices", body: [1] }] }]]);
    expect(iframe.setAttribute).toHaveBeenCalledTimes(1);
  });
});
