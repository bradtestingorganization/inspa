// #1134 (editor half of open runs, engine #1133): a prompt with nothing selected is sent with target kind `open` and no
// selection; the run's first step is the agent's plan, which the card shows and whose screens wear the aura; Retry sends
// it open again.
import { createSessionStore, type RunsStore } from "@inspa/editor";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditRequest, EditStreamEvent, InspaApi } from "../api.js";
import { type Aim, createRunsController, OPEN_OPTION_SCREENS, openOptionFrames, versionFrames, openTarget } from "./hostRuns.js";

const PLAN: EditStreamEvent = {
  type: "plan",
  jobId: "j1",
  screens: ["/invoices"],
  items: [{ file: "src/pages/Invoices.tsx", screen: "/invoices", why: "the Invoices screen" }],
};

const held = { approve: async () => undefined, reject: async () => undefined };

function until(store: RunsStore, ok: () => boolean): Promise<void> {
  return new Promise((done) => {
    if (ok()) return done();
    const off = store.subscribe(() => {
      if (!ok()) return;
      off();
      done();
    });
  });
}

describe("open runs from the editor (#1134)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends target open with no selection, and the plan event becomes the run's plan", async () => {
    const reqs: EditRequest[] = [];
    const api = {
      edit: async (req: EditRequest, opts: { onEvent?: (e: EditStreamEvent) => void }) => {
        reqs.push(req);
        opts.onEvent?.({ type: "started", jobId: "j1" });
        opts.onEvent?.(PLAN);
        return {};
      },
    } as unknown as InspaApi;
    const c = createRunsController(api, createSessionStore(), undefined, held);
    const id = c.send({ prompt: "make the invoices table header bold", target: { kind: "open", visible: ["/dashboard", "/invoices"] } });
    const run = () => c.store.getState().runs.find((r) => r.id === id)!;
    expect(run().src).toBeUndefined();
    expect(run().scope).toBeUndefined();
    await until(c.store, () => run().state === "landed");
    expect(reqs[0]).not.toHaveProperty("selection");
    expect(reqs[0]!.target).toEqual({ kind: "open", visible: ["/dashboard", "/invoices"] });
    expect(run().planned).toEqual({ screens: ["/invoices"], items: PLAN.items });
  });

  it("a message whose page is still being looked up shows at once, and is sent for that page once it is known", async () => {
    const reqs: EditRequest[] = [];
    const api = { edit: async (req: EditRequest) => (reqs.push(req), {}) } as unknown as InspaApi;
    const c = createRunsController(api, createSessionStore(), undefined, held);
    let found = (_: Aim) => {};
    const aim = new Promise<Aim>((r) => (found = r));
    const id = c.send({ prompt: "Make this louder", target: { kind: "open", focus: "/invoices" }, aim });
    const run = () => c.store.getState().runs.find((r) => r.id === id)!;
    expect(run().state).toBe("running");
    await new Promise((r) => setTimeout(r, 20));
    expect(reqs).toHaveLength(0);
    const selection = { src: "src/pages/Invoices.tsx:12:5" } as NonNullable<Aim["selection"]>;
    found({ selection, route: "/invoices", screen: { route: "/invoices", page: "src/pages/Invoices.tsx" } });
    await until(c.store, () => run().state === "landed");
    expect(reqs[0]).toMatchObject({ selection, route: "/invoices", screen: { route: "/invoices" } });
    expect(reqs[0]).not.toHaveProperty("target");
    expect(reqs[0]).not.toHaveProperty("aim");
    expect(run()).toMatchObject({ src: selection.src, scope: "screen", route: "/invoices" });
  });

  it("Retry sends a failed open run open again", async () => {
    const reqs: EditRequest[] = [];
    let calls = 0;
    const api = {
      edit: async (req: EditRequest) => {
        reqs.push(req);
        if (++calls === 1) throw Object.assign(new Error("The agent stopped"), { reason: "agent-failed" });
        return {};
      },
    } as unknown as InspaApi;
    const c = createRunsController(api, createSessionStore(), undefined, held);
    const id = c.send({ prompt: "add a footer to every screen", target: { kind: "open" } });
    const run = () => c.store.getState().runs.find((r) => r.id === id);
    await until(c.store, () => run()?.state === "failed");
    c.commands.retry!(id);
    await until(c.store, () => c.store.getState().runs.some((r) => r.state === "landed"));
    expect(reqs).toHaveLength(2);
    expect(reqs[1]!.target).toEqual({ kind: "open" });
    expect(reqs[1]).not.toHaveProperty("selection");
  });

  it("×3 with nothing selected asks for three open options, and images ride an open edit (#1270)", async () => {
    const created: Array<Record<string, unknown>> = [];
    const reqs: EditRequest[] = [];
    const api = {
      edit: async (req: EditRequest) => {
        reqs.push(req);
        return {};
      },
    } as unknown as InspaApi;
    const variants = {
      create: async (req: Record<string, unknown>) => {
        created.push(req);
        throw new Error("no sandbox here");
      },
    };
    const c = createRunsController(api, createSessionStore(), undefined, held, undefined, variants as never);
    const id = c.send({ prompt: "Make the overdue rows louder", target: { kind: "open" }, x3: true });
    const run = () => c.store.getState().runs.find((r) => r.id === id);
    await until(c.store, () => run()?.state === "failed");
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ target: { kind: "open" }, n: 3 });
    expect(created[0]).not.toHaveProperty("selection");
    expect(reqs).toHaveLength(0);
    const image = { name: "ref.png", mime: "image/png", data: "aGk=" };
    c.send({ prompt: "Like this", target: { kind: "open" }, images: [image] as never });
    await until(c.store, () => c.store.getState().runs.some((r) => r.state === "landed"));
    expect(reqs[0]!.images).toEqual([image]);
    expect(reqs[0]!.target).toEqual({ kind: "open" });
    // CM-6 (#1515): the drawn marks ride the edit too.
    const marks = [{ n: 1, kind: "note" as const, text: "this one", rect: { x: 1, y: 2, width: 0, height: 0 } }];
    c.send({ prompt: "Like this mark", target: { kind: "open" }, marks });
    await until(c.store, () => reqs.length === 2);
    expect(reqs[1]!.marks).toEqual(marks);
  });

  it("×3 with nothing selected draws each option on every screen it changed, in its own row under the screens (#1270 AC3)", async () => {
    const screens = [
      { id: "f-inv", route: "/invoices", x: 0, y: 0, w: 400, h: 300 },
      { id: "f-cus", route: "/customers", x: 480, y: 0, w: 400, h: 500 },
      { id: "f-set", route: "/settings", x: 960, y: 0, w: 400, h: 300 },
    ];
    let frames: Array<Record<string, unknown>> = [...screens];
    const doc = { getState: () => ({ frames, mirror: (s: { frames: typeof frames }) => (frames = s.frames) }) };
    const opt = (id: string, letter: string, s: string[]) => ({
      id,
      letter,
      branch: `b-${id}`,
      url: `http://127.0.0.1:9/${id}/`,
      openPlan: { screens: s, files: [] },
    });
    const variants = {
      create: async () => [opt("a", "a", ["/invoices"]), opt("b", "b", ["/invoices", "/customers"]), opt("c", "c", ["*"])],
    };
    // No arrival motion here (jsdom has no CSS.escape): only where the frames go.
    vi.stubGlobal("requestAnimationFrame", undefined);
    const c = createRunsController({} as InspaApi, createSessionStore(), undefined, held, doc as never, variants as never);
    const id = c.send({ prompt: "Make the overdue rows louder", target: { kind: "open" }, x3: true });
    const run = () => c.store.getState().runs.find((r) => r.id === id);
    await until(c.store, () => !!run()?.options);
    const items = run()!.options!.items;
    expect(items.map((i) => i.frameIds ?? [i.frameId])).toEqual([["option-a"], ["option-b", "option-b~1"], ["option-c", "option-c~1", "option-c~2"]]);
    const drawn = frames.filter((f) => String(f.id).startsWith("option-")) as unknown as Array<(typeof screens)[number] & { src: string; name: string }>;
    expect(drawn).toHaveLength(6);
    // B lights /invoices and /customers, in their columns, in B's row; nothing covers a screen.
    const b = drawn.filter((f) => f.name === "Version 2");
    expect(b.map((f) => [f.route, f.x])).toEqual([
      ["/invoices", 0],
      ["/customers", 480],
    ]);
    expect(b[0]!.src).toBe("http://127.0.0.1:9/invoices");
    const rows = [...new Set(drawn.map((f) => f.y))];
    expect(rows).toHaveLength(3);
    for (const f of drawn) for (const s of screens) expect(f.y >= s.y + s.h || f.x >= s.x + s.w || f.x + f.w <= s.x).toBe(true);
    for (const r of rows) expect(r).toBeGreaterThanOrEqual(500);
  });

  it("openOptionFrames: no plan screens shows the first screen; a failed option takes no row; screens are capped", () => {
    const screens = Array.from({ length: 6 }, (_, i) => ({ id: `f${i}`, route: `/s${i}`, x: i * 500, y: 0, w: 400, h: 300 }));
    const set = [
      { id: "a", branch: "a", url: "http://h/a" },
      { id: "b", branch: "b", url: "http://h/b", state: "failed" as const, openPlan: { screens: ["/s1"], files: [] } },
      { id: "c", branch: "c", url: "http://h/c", openPlan: { screens: ["*"], files: [] } },
    ];
    const items = set.map((v, i) => ({ id: v.id, letter: "ABC"[i]!, frameId: `option-${v.id}`, ...(v.state ? { failed: "x" } : {}) }));
    const out = openOptionFrames([...screens, { id: "option-old", route: "/s0", x: 0, y: 900, w: 1, h: 1 }], set, items);
    expect(out.filter((f) => f.name === "Version 1").map((f) => f.route)).toEqual(["/s0"]);
    expect(out.some((f) => f.name === "Version 2")).toBe(false);
    const cs = out.filter((f) => f.name === "Version 3");
    expect(cs).toHaveLength(OPEN_OPTION_SCREENS);
    expect(cs[0]!.y).toBe(out.find((f) => f.name === "Version 1")!.y + 300 + 120);
  });

  it("openOptionFrames: a version's pages never cover each other when the canvas's pages stand in a grid", () => {
    const grid = [0, 1, 2, 3].map((i) => ({ id: `s${i}`, route: `/s${i}`, x: (i % 2) * 1360, y: Math.floor(i / 2) * 920, w: 1280, h: 800 }));
    const set = [{ id: "v1", url: "http://localhost:5001", openPlan: { screens: ["*"], items: [] } }] as unknown as Parameters<typeof openOptionFrames>[1];
    const out = openOptionFrames(grid, set, [{ id: "v1", letter: "A", frameId: "option-v1" }]);
    expect(out.map((f) => f.x)).toEqual([0, 1360, 2720, 4080]);
    // The page it changed, not every page because it also touched a shared file; one it added too.
    const own = [{ ...set[0]!, openPlan: { screens: ["*", "/s2", "/new"], files: [], items: [] } }] as unknown as typeof set;
    expect(openOptionFrames(grid, own, [{ id: "v1", letter: "A", frameId: "option-v1" }]).map((f) => f.route)).toEqual(["/s2", "/new"]);
  });

  it("openOptionFrames: explore drafts, takes, states and drafts are not screens; the rows go under them (#1803)", () => {
    const screens = [
      { id: "s1", route: "/dashboard", x: 0, y: 0, w: 1280, h: 800 },
      { id: "s2", route: "/invoices", x: 1400, y: 0, w: 1280, h: 800 },
    ];
    const others = [
      // An earlier ×3's explore drafts: their route is the take's file, not an app route.
      ...["a", "b", "c"].map((l, i) => ({ id: `explore:louder-${l}`, route: `inspa/drafts/louder-${l}/src/A.tsx`, x: i * 700, y: 912, w: 640, h: 480 })),
      { id: "proposal:Pill", route: "inspa/proposals/Pill.tsx", x: 0, y: 1500, w: 640, h: 480 },
      { id: "s1~take-b", route: "/dashboard", x: 2800, y: 0, w: 1280, h: 800 },
      { id: "s2-empty", route: "/invoices", stateOf: "s2", x: 2800, y: 900, w: 1280, h: 800 },
      { id: "d1", route: "/new", draft: true, x: 4200, y: 0, w: 1280, h: 800 },
    ];
    const set = ["a", "b", "c"].map((id) => ({ id, branch: id, url: `http://h/${id}`, openPlan: { screens: ["*"], files: [] } }));
    const items: Parameters<typeof openOptionFrames>[2] = set.map((v, i) => ({ id: v.id, letter: "ABC"[i]!, frameId: `option-${v.id}` }));
    const out = openOptionFrames([...screens, ...others], set, items);
    // Each option on the two screens only: 6 frames, not 12.
    expect(out).toHaveLength(6);
    for (const it of items)
      expect(out.filter((f) => f.name === `Version ${it.letter.charCodeAt(0) - 64}`).map((f) => f.route)).toEqual(["/dashboard", "/invoices"]);
    expect(items.map((it) => it.frameIds)).toEqual(set.map((v) => [`option-${v.id}`, `option-${v.id}~1`]));
    // The first row clears the lowest frame on the canvas (the proposal, bottom 1980).
    expect(Math.min(...out.map((f) => f.y))).toBe(1980 + 120);
  });

  it("a message the server is too busy for (an undo is going) waits its turn and goes then", async () => {
    let asked = 0;
    const api = {
      edit: async () => {
        if (++asked === 1) throw Object.assign(new Error("Another edit is still running."), { reason: "busy" });
        return {};
      },
    } as unknown as InspaApi;
    const c = createRunsController(api, createSessionStore(), undefined, held);
    c.send({ prompt: "Quieter", target: { kind: "open" } });
    await until(c.store, () => asked === 1 && c.store.getState().runs[0]?.state === "queued");
    await vi.waitFor(() => expect(c.store.getState().runs[0]?.state).toBe("landed"), 3000);
    expect(asked).toBe(2);
  });

  it("a page whose place in the code can't be proven goes again as an open run about that page", async () => {
    const reqs: EditRequest[] = [];
    const api = {
      edit: async (req: EditRequest) => {
        reqs.push(req);
        if (req.selection) throw Object.assign(new Error("not a token"), { reason: "stale-source" });
        return {};
      },
    } as unknown as InspaApi;
    const c = createRunsController(api, createSessionStore(), undefined, held);
    c.send({ prompt: "Quieter", selection: { src: "src/a.tsx:1" } as EditRequest["selection"], route: "/a", screen: { route: "/a", page: "src/a.tsx" } });
    await until(c.store, () => c.store.getState().runs.some((r) => r.state === "landed"));
    expect(reqs).toHaveLength(2);
    expect(reqs[1]).toMatchObject({ prompt: "Quieter", target: { kind: "open", visible: ["/a"], focus: "/a" } });
    expect(reqs[1]).not.toHaveProperty("selection");
  });

  it("versionFrames: the page as it is now, then each version that worked, two in a row under everything", () => {
    const orig = { id: "s1", route: "/invoices", x: 100, y: 0, w: 400, h: 300, src: "http://app/invoices" };
    const set = ["a", "b", "c"].map((id) => ({ id, branch: id, url: `http://h/${id}` }));
    const items = set.map((v, i) => ({ id: v.id, letter: "ABC"[i]!, frameId: `option-${v.id}`, ...(v.id === "b" ? { failed: "x" } : {}) }));
    const out = versionFrames([orig, { id: "s2", route: "/", x: 0, y: 500, w: 400, h: 300 }], orig, set, items);
    expect(out.map((f) => [f.name, f.x, f.y])).toEqual([
      ["Now", 100, 960],
      ["Version 1", 580, 960],
      ["Version 3", 100, 1380],
    ]);
    expect(out.map((f) => f.src)).toEqual(["http://app/invoices", "http://h/invoices", "http://h/invoices"]);
  });

  it("openTarget keeps app routes only", () => {
    expect(openTarget({ visible: ["/a", "//evil.example/", "x", "/a"], focus: "/a" })).toEqual({ kind: "open", visible: ["/a"], focus: "/a" });
    expect(openTarget({ focus: "//evil.example/" })).toEqual({ kind: "open" });
  });
});
