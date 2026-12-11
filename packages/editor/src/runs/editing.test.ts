// V3-09 T-RN-03: Aura targets — only the frames whose files the run touches; two runs on one frame give one aura
// and two tags; the aura's period is 6 s while waiting and 3.2 s while working.
import { describe, expect, it } from "vitest";
import type { Frame } from "../doc.js";
import type { ElementRef } from "../overlay/selection.js";
import { AURA_WAIT_MS, AURA_WORK_MS, editingSay, editingTargets, frameAuras, plannedFrames, PULSE_MS, workingFrames } from "./editing.js";
import type { Run } from "./store.js";

const run = (overrides: Partial<Run> = {}): Run => ({
  id: "r1",
  prompt: "Tint pill",
  state: "running",
  by: "you",
  at: 0,
  ...overrides,
});

const el = (src: string, frameId = "f1", name = "Button"): ElementRef => ({
  frameId,
  src,
  nth: 0,
  box: { x: 0, y: 0, width: 40, height: 20 },
  name,
  isComponent: false,
});

const frames: Frame[] = [
  { id: "f1", name: "Home", route: "/a", src: "/a", x: 0, y: 0, w: 300, h: 200 },
  { id: "f2", name: "Pricing", route: "/b", src: "/b", x: 400, y: 0, w: 300, h: 200 },
  { id: "f3", name: "Draft", route: "", src: "", draft: true, x: 800, y: 0, w: 300, h: 200 },
];

describe("editingTargets", () => {
  it("resolves element runs via selection, and screen runs via route", () => {
    const t = editingTargets([run({ src: "a.tsx:3" })], [el("a.tsx:3"), el("b.tsx:1", "f2")], frames, 0);
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ phase: "working", name: "Button", frameId: "f1" });

    const s = editingTargets([run({ route: "/a" })], [], frames, 0);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ phase: "working", name: "Home", frameId: "f1", el: null });
  });

  it("excludes locked elements and targets without a matching frame", () => {
    expect(editingTargets([run({})], [], frames, 0)).toEqual([]);
    expect(editingTargets([run({ src: "a.tsx:3" })], [el("a.tsx:3")], frames, 0, ["a.tsx:3"])).toEqual([]);
  });

  it("treats waiting runs as waiting phase and keeps landed/failed briefly", () => {
    const waiting = editingTargets([run({ route: "/a", question: { id: "q", text: "?" } })], [], frames, 0);
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatchObject({ phase: "waiting", frameId: "f1" });

    expect(editingTargets([run({ id: "r2", route: "/a", state: "queued" })], [], frames, 0)).toEqual([]);

    const landed = run({ route: "/a", state: "landed", endedAt: 1000 });
    expect(editingTargets([landed], [], frames, 1000 + PULSE_MS - 1)[0]?.phase).toBe("landed");
    expect(editingTargets([landed], [], frames, 1000 + PULSE_MS)).toEqual([]);
    expect(editingTargets([{ ...landed, state: "failed" }], [], frames, 1100)[0]?.phase).toBe("failed");
  });

  it("lists working frames and formats polite announcements", () => {
    const t = editingTargets([run({ route: "/b", agent: "Claude" })], [], frames, 0);
    expect([...workingFrames(t)]).toEqual(["f2"]);
    expect(editingSay(t[0]!)).toBe("Claude is editing Pricing");
  });
});

describe("T-RN-03: frameAuras", () => {
  it("targets only frames whose files the run touches via frameSrcs", () => {
    const frameSrcs = {
      f1: ["src/Home.tsx:10:4", "src/Shared.tsx:2:1"],
      f2: ["src/Pricing.tsx:5:2"],
    };
    const auras = frameAuras([run({ src: "src/Home.tsx:10:4", file: "src/Home.tsx", agent: "Claude Code" })], [], frames, frameSrcs);
    expect(auras).toHaveLength(1);
    expect(auras[0]!.frameId).toBe("f1");
    expect(auras[0]!.tags).toHaveLength(1);
    expect(auras[0]!.tags[0]!.agent).toBe("Claude Code");
  });

  it("touches multiple frames when changed/shared files appear in those frames", () => {
    const frameSrcs = {
      f1: ["src/StatusPill.tsx:12:3"],
      f2: ["src/StatusPill.tsx:12:3"],
    };
    const auras = frameAuras([run({ file: "src/StatusPill.tsx", changed: ["src/StatusPill.tsx"] })], [], frames, frameSrcs);
    expect(auras.map((a) => a.frameId)).toEqual(["f1", "f2"]);
  });

  it("gives one aura and two tags when two runs target the same frame", () => {
    const frameSrcs = { f1: ["src/Home.tsx:10:4", "src/Header.tsx:4:2"] };
    const auras = frameAuras(
      [
        run({ id: "r1", src: "src/Home.tsx:10:4", agent: "Claude Code", step: 1, parts: 3 }),
        run({ id: "r2", src: "src/Header.tsx:4:2", agent: "Codex", step: 2, parts: 2 }),
      ],
      [],
      frames,
      frameSrcs,
    );
    expect(auras).toHaveLength(1);
    expect(auras[0]!.frameId).toBe("f1");
    expect(auras[0]!.tags.map((t) => t.agent)).toEqual(["Claude Code", "Codex"]);
    expect(auras[0]!.periodMs).toBe(AURA_WORK_MS);
  });

  it("uses 6 s period while waiting and 3.2 s while working", () => {
    const frameSrcs = { f1: ["src/Home.tsx:10:4"] };
    const waiting = frameAuras([run({ src: "src/Home.tsx:10:4", question: { id: "q1", text: "Bold?" } })], [], frames, frameSrcs);
    expect(waiting).toHaveLength(1);
    expect(waiting[0]!.periodMs).toBe(6000);
    expect(waiting[0]!.periodMs).toBe(AURA_WAIT_MS);
    expect(waiting[0]!.dim).toBe(true);

    const working = frameAuras([run({ src: "src/Home.tsx:10:4" })], [], frames, frameSrcs);
    expect(working[0]!.periodMs).toBe(3200);
    expect(working[0]!.periodMs).toBe(AURA_WORK_MS);
    expect(working[0]!.dim).toBe(false);

    // Mixed: one working + one waiting on the same frame keeps the working speed (3.2 s).
    const mixed = frameAuras(
      [
        run({ id: "r1", src: "src/Home.tsx:10:4", needs: { kind: "approval", id: "a1", step: 2, reasons: ["behaviour"], summary: "Sort" } }),
        run({ id: "r2", src: "src/Home.tsx:10:4" }),
      ],
      [],
      frames,
      frameSrcs,
    );
    expect(mixed[0]!.periodMs).toBe(3200);
    expect(mixed[0]!.dim).toBe(false);
  });

  // E11 RN-4: the chip says whose run it is; a teammate's run looks the same, with their avatar.
  it("names whose run each tag is, with a teammate's initial for the avatar", () => {
    const frameSrcs = { f1: ["src/Home.tsx:10:4", "src/Header.tsx:4:2"] };
    const auras = frameAuras(
      [
        run({ id: "r1", src: "src/Home.tsx:10:4", agent: "Claude Code" }),
        run({ id: "r2", src: "src/Header.tsx:4:2", agent: "Codex", by: "p2", byName: " maya" }),
        run({ id: "r3", src: "src/Header.tsx:4:2", agent: "Codex", by: "p3" }),
      ],
      [],
      frames,
      frameSrcs,
      [],
      undefined,
      "you",
    );
    expect(auras[0]!.tags.map((t) => [t.runId, t.who, t.avatar])).toEqual([
      ["r1", "You", null],
      ["r2", "maya", "M"],
      ["r3", "", null],
    ]);
  });
});

describe("an open run's plan lights its screens (#1134)", () => {
  const planned = (screens: string[]) => ({ screens, items: [{ file: "src/pages/B.tsx", screen: screens[0] }] });

  it("plannedFrames: the live frames at the planned routes, every live frame for *, none before the plan", () => {
    expect(plannedFrames(run(), frames)).toEqual([]);
    expect(plannedFrames(run({ planned: planned(["/b"]) }), frames).map((f) => f.id)).toEqual(["f2"]);
    expect(plannedFrames(run({ planned: planned(["*"]) }), frames).map((f) => f.id)).toEqual(["f1", "f2"]);
  });

  it("the planned screens wear the run's aura while it works, with no element, route or src on the run", () => {
    const auras = frameAuras([run({ planned: planned(["/b"]) })], [], frames);
    expect(auras.map((a) => a.frameId)).toEqual(["f2"]);
    expect(auras[0]).toMatchObject({ phase: "working", periodMs: AURA_WORK_MS });
    expect(editingTargets([run({ planned: planned(["*"]) })], [], frames, 0).map((t) => t.frameId)).toEqual(["f1", "f2"]);
  });
});
