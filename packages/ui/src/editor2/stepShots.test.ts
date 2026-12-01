// History › before and after on one change (C11, #880): editor 1's ChangeShots logic (#1369), ported. The element
// close-up pair when both sides have one, what both sides were shot in, pending, and why with the fix.
import { createSessionStore } from "@inspa/editor";
import { describe, expect, it, vi } from "vitest";
import type { InspaApi, SessionShots, StepShots } from "../api.js";
import { sessionViewCommands } from "./sessionHost.js";
import { conditionsText, noBrowser, stepShotsView, thumbOf } from "./stepShots.js";

const U = "http://ui/api/session/shots/s-1/";
const FULL: StepShots = {
  n: 2,
  before: { page: `${U}2-before-page.png`, element: `${U}2-before-element.png` },
  after: { page: `${U}2-after-page.png`, element: `${U}2-after-element.png` },
  conditions: { width: 1280, height: 800, route: "/invoices" },
};
const FIX = "Install Microsoft Edge or Google Chrome.";
const shots = (steps: StepShots[], fix?: string): SessionShots => ({ session: "s-1", cur: 2, steps, compare: {}, ...(fix ? { fix } : {}) });

describe("thumbOf and conditionsText (editor 1's ChangeShots, #1369)", () => {
  it("prefers the element close-up, falls back to the screen, and is null with neither", () => {
    expect(thumbOf(FULL.before)).toEqual({ src: `${U}2-before-element.png`, of: "element" });
    expect(thumbOf({ page: `${U}1-after-page.png` })).toEqual({ src: `${U}1-after-page.png`, of: "screen" });
    expect(thumbOf(undefined)).toBeNull();
    expect(thumbOf({ skipped: "no screenshot browser" })).toBeNull();
  });

  it("says what both sides were shot in", () => {
    expect(conditionsText(FULL.conditions)).toBe("1280 × 800 · the app's own theme · /invoices");
    expect(conditionsText({ width: 390, height: 844, theme: "dark" })).toBe("390 × 844 · dark theme");
    expect(conditionsText(undefined)).toBe("");
  });

  it("knows a missing screenshot browser from one still being set up", () => {
    expect(noBrowser("no screenshot browser (offline)")).toBe(true);
    expect(noBrowser("the screenshot browser wasn't set up yet")).toBe(false);
  });
});

describe("stepShotsView (C11 › before and after)", () => {
  it("hands over the screens, the element pair and the conditions", () => {
    expect(stepShotsView(shots([FULL]), 2)).toEqual({
      before: `${U}2-before-page.png`,
      after: `${U}2-after-page.png`,
      element: { before: `${U}2-before-element.png`, after: `${U}2-after-element.png` },
      conditions: { width: 1280, height: 800, route: "/invoices" },
    });
  });

  it("keeps the element pair only when both sides have one", () => {
    const one: StepShots = { n: 3, before: { page: "b.png", element: "be.png" }, after: { page: "a.png" } };
    expect(stepShotsView(shots([one]), 3)).toEqual({ before: "b.png", after: "a.png" });
  });

  it("says the after picture is still being taken, until it is there", () => {
    expect(stepShotsView(shots([{ n: 2, before: FULL.before!, pending: true }]), 2)).toMatchObject({
      before: `${U}2-before-page.png`,
      element: { before: `${U}2-before-element.png` },
      pending: true,
      why: "Still taking the after picture",
    });
    expect(stepShotsView(shots([{ ...FULL, pending: true }]), 2).pending).toBeUndefined();
  });

  it("says why there is none, with the fix only when there is no screenshot browser to be had", () => {
    const none: StepShots = { n: 2, before: { skipped: "no screenshot browser (offline)" }, after: { skipped: "no screenshot browser (offline)" } };
    expect(stepShotsView(shots([none], FIX), 2)).toEqual({ why: `No before and after: no screenshot browser (offline). ${FIX}` });
    expect(stepShotsView(shots([{ n: 2, after: { skipped: "screenshots took longer than 20 s" } }], FIX), 2)).toEqual({
      why: "No before and after: screenshots took longer than 20 s.",
    });
    expect(stepShotsView(shots([], FIX), 7)).toEqual({});
  });

  it("is what the host's loadStepShots answers, asking without waiting", async () => {
    const sessionShots = vi.fn(async () => shots([FULL]));
    const cmds = sessionViewCommands({ sessionShots } as unknown as InspaApi, createSessionStore());
    await expect(cmds.loadStepShots!(2)).resolves.toMatchObject({ element: { after: `${U}2-after-element.png` } });
    expect(sessionShots).toHaveBeenCalledWith({ wait: false });
  });
});
