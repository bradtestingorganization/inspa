import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/http.js";
import { DRAFT_LINK_UNREACHABLE, draftLinkApi } from "./draftLink-api.js";
import { gitWordsIn } from "./shell.js";

const answer = (status: number, body: unknown) =>
  vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

describe("draftLinkApi (Make it real for a blank draft, FR-19)", () => {
  it("GETs the repo picker's list for the draft, this project first", async () => {
    const fetchImpl = answer(200, {
      name: "welcome",
      targets: [
        { path: "/work/ledgerly", name: "ledgerly", here: true },
        { path: "/work/site", name: "site", here: false },
        { path: 3, name: "broken" },
      ],
    });
    const list = await draftLinkApi({ base: "http://127.0.0.1:1", fetchImpl }).targets("welcome");
    expect(fetchImpl.mock.calls[0]?.[0]).toBe("http://127.0.0.1:1/api/drafts/welcome/link");
    expect(fetchImpl.mock.calls[0]?.[1]?.method).toBeUndefined();
    expect(list).toEqual([
      { path: "/work/ledgerly", name: "ledgerly", here: true },
      { path: "/work/site", name: "site", here: false },
    ]);
  });

  it("POSTs { to } and says what moved: parts swapped, parts kept, context moved", async () => {
    const fetchImpl = answer(200, {
      ok: true,
      name: "welcome",
      root: "/work/ledgerly",
      file: "inspa/drafts/welcome/A.tsx",
      files: [],
      context: [{ name: "brief.md" }],
      placements: [],
      swapped: [
        { from: "WF-Button", to: "Button" },
        { from: "WF-Input", to: "Input" },
      ],
      kept: ["WF-Image"],
    });
    const r = await draftLinkApi({ base: "", fetchImpl }).link("welcome", "/work/ledgerly");
    const init = fetchImpl.mock.calls[0]?.[1];
    expect(fetchImpl.mock.calls[0]?.[0]).toBe("/api/drafts/welcome/link");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ to: "/work/ledgerly" });
    expect(r).toEqual({ root: "/work/ledgerly", file: "inspa/drafts/welcome/A.tsx", swapped: 2, kept: 1, context: 1 });
  });

  it("encodes the draft's name in the route", async () => {
    const fetchImpl = answer(200, { targets: [] });
    await draftLinkApi({ base: "", fetchImpl }).targets("a b");
    expect(fetchImpl.mock.calls[0]?.[0]).toBe("/api/drafts/a%20b/link");
  });

  it("rejects with the server's sentence on a refusal (a project not on the list is a 403)", async () => {
    const fetchImpl = answer(403, { ok: false, reason: "unknown-project", error: "That isn't a project inspa has opened on this computer." });
    const err = await draftLinkApi({ base: "", fetchImpl })
      .link("welcome", "/elsewhere")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(403);
    expect((err as ApiError).reason).toBe("unknown-project");
    expect((err as ApiError).message).toBe("That isn't a project inspa has opened on this computer.");
  });

  it("says inspa isn't answering when there is no connection, a page that isn't JSON, or a reply without a project", async () => {
    const down = vi.fn<typeof fetch>(async () => {
      throw new TypeError("fetch failed");
    });
    await expect(draftLinkApi({ base: "", fetchImpl: down }).targets("welcome")).rejects.toThrow(DRAFT_LINK_UNREACHABLE);
    const html = vi.fn<typeof fetch>(async () => new Response("<h1>Bad gateway</h1>", { status: 502, headers: { "content-type": "text/html" } }));
    await expect(draftLinkApi({ base: "", fetchImpl: html }).targets("welcome")).rejects.toThrow(DRAFT_LINK_UNREACHABLE);
    await expect(draftLinkApi({ base: "", fetchImpl: answer(200, { ok: true }) }).link("welcome", "/w")).rejects.toThrow(DRAFT_LINK_UNREACHABLE);
  });

  it("its sentences have no git words (Decisions › No git words)", () => {
    expect(gitWordsIn(DRAFT_LINK_UNREACHABLE)).toEqual([]);
  });
});
