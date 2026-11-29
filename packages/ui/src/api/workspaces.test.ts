import { describe, expect, it } from "vitest";
import { createApi } from "../api.js";
import { parseWorkspaces } from "./workspaces.js";

type Seen = { url: string; method: string; body: unknown };

function server(answer: (url: string) => { status: number; body: unknown }) {
  const seen: Seen[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    seen.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const { status, body } = answer(url);
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  }) as typeof fetch;
  return { api: createApi("", fetchImpl), seen };
}

const list = {
  current: "acme",
  workspaces: [
    { id: "acme", name: "Acme", provider: "claude", model: "opus", rulesSummary: "Visual only; no new colours" },
    { id: "globex", name: "Globex" },
  ],
};

describe("workspaces client (#278)", () => {
  it("lists the clients and which one is current", async () => {
    const { api, seen } = server(() => ({ status: 200, body: list }));
    expect(await api.getWorkspaces!()).toEqual(list);
    expect(seen).toEqual([{ url: "/api/workspaces", method: "GET", body: undefined }]);
  });

  it("is null on a server without workspaces (404)", async () => {
    const { api } = server(() => ({ status: 404, body: "" }));
    expect(await api.getWorkspaces!()).toBeNull();
    expect(await api.setCurrentWorkspace!("acme")).toBeNull();
  });

  it("is null on an answer that isn't a workspace list (a dev server's HTML page)", async () => {
    const { api } = server(() => ({ status: 200, body: "<!doctype html><html></html>" }));
    expect(await api.getWorkspaces!()).toBeNull();
  });

  it("still rejects on a server error", async () => {
    const { api } = server(() => ({ status: 500, body: { error: "boom" } }));
    await expect(api.getWorkspaces!()).rejects.toThrow("boom");
  });

  it("posts the pick, and none as null", async () => {
    const { api, seen } = server(() => ({ status: 200, body: { ...list, current: null } }));
    expect((await api.setCurrentWorkspace!(null))?.current).toBeNull();
    await api.setCurrentWorkspace!("globex");
    expect(seen.map((s) => [s.method, s.url, s.body])).toEqual([
      ["POST", "/api/workspaces/current", { id: null }],
      ["POST", "/api/workspaces/current", { id: "globex" }],
    ]);
  });

  it("keeps only the listed fields, so a key the server sends never reaches the editor", () => {
    const key = ["sk", "ant", "x".repeat(8)].join("-");
    const parsed = parseWorkspaces({ current: "acme", workspaces: [{ id: "acme", name: "Acme", apiKey: key, token: key, model: "opus" }] });
    expect(parsed).toEqual({ current: "acme", workspaces: [{ id: "acme", name: "Acme", model: "opus" }] });
    expect(JSON.stringify(parsed)).not.toContain(key);
  });

  it("drops malformed and repeated entries, and a current that isn't listed", () => {
    expect(parseWorkspaces({ current: "nope", workspaces: [{ id: "a", name: "A" }, { id: "a", name: "Again" }, { name: "No id" }, null, "x"] })).toEqual({
      current: null,
      workspaces: [{ id: "a", name: "A" }],
    });
  });
});
