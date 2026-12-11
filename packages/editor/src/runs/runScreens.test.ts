import { describe, expect, it } from "vitest";
import type { Frame } from "../doc.js";
import { runScreens } from "./RunBlast.js";

const frame = (id: string, route: string, extra: Partial<Frame> = {}): Frame => ({ id, name: id, route, x: 0, y: 0, w: 10, h: 10, src: null, ...extra });
const FRAMES = [
  frame("s1", "/invoices"),
  frame("s2", "/invoices"),
  frame("s3", "/invoices?state=empty"),
  frame("d1", "", { draft: true }),
  frame("option-b", "/invoices"),
];
const PILL = "src/components/StatusPill.tsx";

describe("runScreens (#918, P0-8 on a run)", () => {
  it("the screens whose page renders a file of the run, in canvas order", () => {
    const srcs = { s2: [`${PILL}:7:3`], s3: [`${PILL}:7:3`] };
    expect(runScreens(FRAMES, srcs, [PILL], undefined).map((f) => f.id)).toEqual(["s2", "s3"]);
  });

  it("adds the screens of the run's own route, whose page may not have reported (the selected screen)", () => {
    expect(runScreens(FRAMES, { s3: [`${PILL}:7:3`] }, [PILL], "/invoices").map((f) => f.id)).toEqual(["s1", "s2", "s3"]);
  });

  it("one screen, or none, is nothing to warn about; drafts and option frames never count", () => {
    expect(runScreens(FRAMES, { s3: [`${PILL}:7:3`] }, [PILL], undefined)).toEqual([]);
    expect(runScreens(FRAMES, { d1: [`${PILL}:1`], "option-b": [`${PILL}:1`], s3: [`${PILL}:1`] }, [PILL], undefined)).toEqual([]);
    expect(runScreens(FRAMES, {}, [], undefined)).toEqual([]);
    expect(runScreens(FRAMES, {}, ["src/Nope.tsx"], "/invoices?state=empty")).toEqual([]);
  });
});
