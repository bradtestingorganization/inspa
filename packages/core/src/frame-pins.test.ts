import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { FrameStatesSchema } from "@inspa/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { isPinId, MAX_SCREEN_PINS, newPinId, parsePins, pinToFrameState } from "./frame-pins.js";
import { frameStatesFromFixtures } from "./frame-states.js";
import { loadWorkspace, parseWorkspace, saveWorkspace } from "./workspace.js";

const recipe = {
  route: "/invoices",
  state: "default",
  steps: [{ action: "click" as const, target: { selector: "[data-testid=new-invoice]", src: "src/App.tsx:12:4" } }],
};
const pin = { id: "pin-new-invoice-a1b2c3", name: "New invoice modal", kind: "modal", route: "/invoices", recipe };
const screen = { id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 };

let dir: string | undefined;
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("pinned states on the workspace (#440, FR-10)", () => {
  it("a canvas with pinned round-trips through parse and save", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "inspa-pins-"));
    const saved = await saveWorkspace(dir, { schemaVersion: 2, screens: [{ ...screen, pinned: [pin] }] });
    expect(saved.screens[0]?.pinned).toEqual([pin]);
    const { workspace } = await loadWorkspace(dir);
    expect(workspace.screens[0]?.pinned).toEqual([pin]);
    expect(parseWorkspace(JSON.parse(JSON.stringify(workspace)))).toEqual(workspace);
  });

  it("drops malformed pins, repeated ids (across screens) and pins past 8", () => {
    const bad = [
      { ...pin, id: "default" },
      { ...pin, id: "pin-x", route: "invoices" },
      { ...pin, id: "pin-y", name: "two\nlines" },
      { ...pin, id: "pin-z", kind: "toast" },
      { ...pin, id: "pin-w", recipe: { ...recipe, steps: "nope" } },
    ];
    const ws = parseWorkspace({
      schemaVersion: 2,
      screens: [
        { ...screen, pinned: [...bad, pin] },
        { ...screen, id: "s2", pinned: [pin] },
      ],
    });
    expect(ws.screens[0]?.pinned).toEqual([pin]);
    expect(ws.screens[1]?.pinned).toBeUndefined();
    const many = Array.from({ length: 10 }, (_, i) => ({ ...pin, id: `pin-${i}` }));
    expect(parsePins(many)).toHaveLength(MAX_SCREEN_PINS);
    expect(parsePins([{ ...pin, name: "x".repeat(300) }])?.[0]?.name).toHaveLength(120);
  });

  it("a pin is a frame state over its recipe's state; one over a missing base stays, unreachable", () => {
    expect(isPinId(newPinId("Send reminder!"))).toBe(true);
    expect(newPinId("Send reminder")).toMatch(/^pin-send-reminder-[0-9a-f]{6}$/);
    const state = pinToFrameState({ ...pin, kind: "drawer" });
    expect(state).toMatchObject({ id: pin.id, kind: "drawer", source: { from: "pinned", base: "default" } });
    const live = pinToFrameState({ ...pin, recipe: { ...recipe, state: null } });
    expect(live.source).toMatchObject({ base: "live" });

    const report = frameStatesFromFixtures({
      frameId: "s1",
      route: "/invoices",
      files: [{ name: "other", fixtures: [{ status: 200, body: [{ a: 1 }] }] }],
      pinned: [state],
    });
    expect(FrameStatesSchema.parse(report).states.at(-1)).toMatchObject({ id: pin.id, reachable: false, reason: "missing-base" });
  });
});
