// Make this ×3 (#1314; master doc › PF-Explore 02 Sketch "one lo-fi draft; ×3 when you ask"): the bar's ×3 and
// `/make-this-x3` ask the host for three takes of the same marks over the same frame; Make this still asks for one.
import type { Layer, Scene } from "@inspa/protocol";
import { describe, expect, it, vi } from "vitest";
import { makeThis } from "./MakeThisButton.js";

const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });
const rect = {
  id: "r",
  name: "Rectangle",
  parent: null,
  kind: "rect",
  box: box(120, 130, 200, 80),
} as Layer;
const arrow = {
  id: "a",
  name: "Arrow",
  parent: null,
  kind: "arrow",
  box: box(0, 0, 10, 10),
  points: [
    [0, 0],
    [10, 10],
  ],
} as Layer;
const scene = (layers: Layer[]): Scene =>
  ({
    layers: Object.fromEntries(layers.map((l) => [l.id, l])),
    children: { "": layers.map((l) => l.id) },
  }) as Scene;
const frames = [
  {
    id: "s1",
    name: "Invoices",
    route: "/invoices",
    x: 0,
    y: 0,
    w: 1280,
    h: 800,
    src: null,
  },
];

describe("makeThis (#1314)", () => {
  it("one take by default: the host is called as before, with the frame the drawing sits on", async () => {
    const make = vi.fn(async () => true);
    expect(await makeThis(scene([rect]), ["r"], frames, make)).toBe(true);
    expect(make).toHaveBeenCalledWith(
      [{ kind: "box", x: 120, y: 130, w: 200, h: 80 }],
      "s1",
    );
  });

  it("×3 asks for three takes of the same marks over the same frame", async () => {
    const make = vi.fn(async () => true);
    await makeThis(scene([rect]), ["r"], frames, make, 3);
    expect(make).toHaveBeenCalledWith(
      [{ kind: "box", x: 120, y: 130, w: 200, h: 80 }],
      "s1",
      3,
    );
  });

  it("×3 on the bare canvas has no frame; a drawing with no box asks for nothing", async () => {
    const make = vi.fn(async () => true);
    await makeThis(scene([rect]), ["r"], [], make, 3);
    expect(make).toHaveBeenLastCalledWith(expect.any(Array), null, 3);
    expect(await makeThis(scene([arrow]), ["a"], frames, make, 3)).toBe(false);
    expect(make).toHaveBeenCalledTimes(1);
  });

  it("×3 over a frame hands the host the live frames' page srcs (#1366); one take and the bare canvas do not", async () => {
    const make = vi.fn(async () => true);
    const srcs = { s1: ["src/billing/InvoicesPage.tsx:30:5"] };
    await makeThis(scene([rect]), ["r"], frames, make, 3, srcs);
    expect(make).toHaveBeenLastCalledWith(expect.any(Array), "s1", 3, { srcs });
    await makeThis(scene([rect]), ["r"], frames, make, 1, srcs);
    expect(make).toHaveBeenLastCalledWith(expect.any(Array), "s1");
    await makeThis(scene([rect]), ["r"], [], make, 3, srcs);
    expect(make).toHaveBeenLastCalledWith(expect.any(Array), null, 3);
  });
});
