// DX-12 (#1598; master doc › PF-Explore "It remembers", FR-19): explore drafts outlive the session. The canvas lists
// every session's explore drafts; the current session's are on the canvas as before, earlier sets are listed under
// Screens › Explore › Earlier explorations, and a set brought back works on its own session's ref (`?session=`).
import { toasts } from "@inspa/editor";
import type { ExploreDraftRecord } from "@inspa/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bringBackExploration,
  exploreSessionQuery,
  makeExploreDraftReal,
  readDrafts,
  removeExploreDraft,
  splitExploreSessions,
  throwAwayExploreSet,
} from "./hostDrafts.js";

const rec = (id: string, session: string | undefined, createdAt: string, extra: Partial<ExploreDraftRecord> = {}) => ({
  id,
  parent: { route: "/invoices" },
  intent: { asked: `Ask for ${id}`, references: [] as string[] },
  fidelity: "lo-fi" as const,
  createdAt,
  files: ["A.tsx"],
  ...(session ? { session } : {}),
  ...extra,
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

afterEach(async () => {
  vi.unstubAllGlobals();
  for (const t of toasts.list()) toasts.dismiss(t.id);
  // The `packages` vitest set runs with `isolate: false`: hostDrafts' module state (which drafts came from an earlier
  // session) is shared with the next test file, so a read of no drafts clears it, or e.g. `plans-b` keeps `?session=`.
  await readDrafts(undefined, async () => json({ session: null, drafts: [] }));
});

describe("splitExploreSessions (DX-12)", () => {
  const all = {
    session: "s3",
    drafts: [
      rec("today", "s3", "2026-12-11T10:00:00Z"),
      // s2 changed most recently of the earlier ones: a ×3 set and a lone draft.
      rec("plans-a", "s2", "2026-12-10T09:00:00Z"),
      rec("plans-b", "s2", "2026-12-10T09:00:01Z"),
      rec("plans-c", "s2", "2026-12-10T09:00:02Z"),
      rec("hero", "s2", "2026-12-10T12:00:00Z"),
      rec("old", "s1", "2026-12-01T09:00:00Z"),
    ],
  };

  it("keeps the current session's drafts on the canvas and lists earlier sets newest session first", () => {
    const { current, brought, earlier } = splitExploreSessions(all, new Set());
    expect(current.map((d) => d.id)).toEqual(["today"]);
    expect(current[0]).not.toHaveProperty("session");
    expect(brought).toEqual([]);
    expect(earlier.map((e) => [e.key, e.count])).toEqual([
      ["s2/hero", 1],
      ["s2/plans", 3],
      ["s1/old", 1],
    ]);
    expect(earlier[1]).toMatchObject({ name: "plans", at: "2026-12-10T09:00:02Z", asked: "Ask for plans-a" });
  });

  it("a brought-back set joins the canvas with its session and leaves the list", () => {
    const { current, brought, earlier } = splitExploreSessions(all, new Set(["s2/plans"]));
    expect(current.map((d) => d.id)).toEqual(["today"]);
    expect(brought.map((d) => [d.id, d.session])).toEqual([
      ["plans-a", "s2"],
      ["plans-b", "s2"],
      ["plans-c", "s2"],
    ]);
    expect(earlier.map((e) => e.key)).toEqual(["s2/hero", "s1/old"]);
  });

  it("a set whose id the current session also uses stays listed (one frame per id)", () => {
    const clash = { session: "s3", drafts: [rec("hero", "s3", "2026-12-11T10:00:00Z"), rec("hero", "s2", "2026-12-10T10:00:00Z")] };
    const { current, brought, earlier } = splitExploreSessions(clash, new Set(["s2/hero"]));
    expect(current.map((d) => d.id)).toEqual(["hero"]);
    expect(brought).toEqual([]);
    expect(earlier.map((e) => e.key)).toEqual(["s2/hero"]);
  });

  it("an empty listing and a daemon without sessions (no tags) are the current session's only", () => {
    expect(splitExploreSessions({ session: "s3", drafts: [] }, new Set())).toEqual({ current: [], brought: [], earlier: [] });
    const old = splitExploreSessions({ session: null, drafts: [rec("a", undefined, "2026-12-11T10:00:00Z")] }, new Set());
    expect(old.current.map((d) => d.id)).toEqual(["a"]);
    expect(old.earlier).toEqual([]);
  });
});

describe("an earlier session's set brought back (DX-12)", () => {
  /** The daemon: `?sessions=all` answers two sessions; render and every write are recorded. */
  function daemon() {
    const calls: string[] = [];
    const f = async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      calls.push(`${init?.method ?? "GET"} ${u}`);
      if (u === "/api/explore-drafts?sessions=all")
        return json({
          session: "s2",
          drafts: [rec("now", "s2", "2026-12-11T10:00:00Z"), rec("plans-a", "s1", "2026-12-10T09:00:00Z"), rec("plans-b", "s1", "2026-12-10T09:00:01Z")],
        });
      if (u.includes("/render")) return json({ takes: ["A"], pages: { A: "/__inspa/explore/x" } });
      if (u.includes("make-real")) return json({ ok: true, made: { id: "plans-b", to: "draft", name: "plans-b", files: [], step: 3, cleared: true } });
      if (init?.method === "DELETE" && u.includes("set=")) return json({ ok: true, set: "plans", ids: ["plans-a", "plans-b"] });
      if (init?.method === "DELETE") return json({ ok: true, id: "plans-a", ids: ["plans-a"] });
      return json({ ok: true, drafts: [] });
    };
    vi.stubGlobal("fetch", f);
    return { calls, f };
  }

  it("lists it under Earlier explorations until brought back, then renders it from its own ref", async () => {
    const { calls, f } = daemon();
    const before = await readDrafts(undefined, f);
    expect(before.explore.map((d) => d.id)).toEqual(["now"]);
    expect(before.earlier.map((e) => e.key)).toEqual(["s1/plans"]);

    const refresh = vi.fn();
    bringBackExploration("s1/plans", refresh);
    expect(refresh).toHaveBeenCalledTimes(1);
    const after = await readDrafts(undefined, f);
    expect(after.explore.map((d) => d.id)).toEqual(["now", "plans-a", "plans-b"]);
    expect(after.explore[1]).not.toHaveProperty("session");
    expect(after.earlier).toEqual([]);
    expect(after.exploreSrc["plans-a"]).toBe("/__inspa/explore/x");
    expect(calls).toContain("GET /api/explore-drafts/plans-a/render?session=s1");
    expect(calls).toContain("GET /api/explore-drafts/now/render");
    expect(exploreSessionQuery("plans-a")).toBe("?session=s1");
    expect(exploreSessionQuery("now")).toBe("");
  });

  it("throw away, its Undo, the set's throw-away and Make it real all go to that session's ref", async () => {
    const { calls, f } = daemon();
    const refresh = vi.fn();
    bringBackExploration("s1/plans", refresh);
    await readDrafts(undefined, f);
    await removeExploreDraft("plans-a", refresh);
    expect(calls.at(-1)).toBe("DELETE /api/explore-drafts/plans-a?session=s1");
    toasts.undo(toasts.list().at(-1)!.id);
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.at(-1)).toBe("POST /api/explore-drafts/_restore?session=s1");

    await throwAwayExploreSet("plans", refresh, "plans-b");
    expect(calls.at(-1)).toBe("DELETE /api/explore-drafts?set=plans&session=s1");

    await makeExploreDraftReal("plans-b", refresh, "draft");
    expect(calls.at(-1)).toBe("POST /api/explore-drafts/plans-b/make-real?session=s1");
  });
});
