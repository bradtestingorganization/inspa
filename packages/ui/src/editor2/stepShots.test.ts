// History › before and after on one change (C11, #880): editor 1's ChangeShots logic (#1369), ported. The element
// close-up pair when both sides have one, what both sides were shot in, pending, and why with the fix.
import { createSessionStore } from "@inspa/editor";
import { describe, expect, it, vi } from "vitest";
import type { InspaApi, SessionShots, StepShots } from "../api.js";
import { sessionViewCommands, shotsKey } from "./sessionHost.js";
import { conditionsText, noBrowser, PENDING_STALE_MS, SHOTS_FRESH_MS, shotsCache, stepShotsView, thumbOf } from "./stepShots.js";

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

describe("one shots list for the whole of History (#1477)", () => {
  const step = (n: number, more: Partial<StepShots> = {}): StepShots => ({ n, before: { page: `${U}${n}-before-page.png` }, ...more });
  const list = (steps: StepShots[]) => shots(steps);

  it("fetches the list once for every card asking at once, and every card reads its own step", async () => {
    const fetchShots = vi.fn(async () => list(Array.from({ length: 170 }, (_, i) => step(i + 1))));
    const load = shotsCache(fetchShots);
    const views = await Promise.all(Array.from({ length: 170 }, (_, i) => load("k", i + 1)));
    expect(fetchShots).toHaveBeenCalledTimes(1);
    expect(views[0]).toEqual({ before: `${U}1-before-page.png` });
    expect(views[169]).toEqual({ before: `${U}170-before-page.png` });
    // History opened again with no new step: still the one request.
    await load("k", 3);
    expect(fetchShots).toHaveBeenCalledTimes(1);
  });

  it("asks again when the session has a new step, and only then", async () => {
    const fetchShots = vi
      .fn(async () => list([step(1)]))
      .mockResolvedValueOnce(list([step(1)]))
      .mockResolvedValueOnce(list([step(1), step(2)]));
    const load = shotsCache(fetchShots);
    expect(await load("1 step", 2)).toEqual({});
    expect(await load("2 steps", 2)).toEqual({ before: `${U}2-before-page.png` });
    await load("2 steps", 1);
    expect(fetchShots).toHaveBeenCalledTimes(2);
  });

  it("asks again for a step still being shot once the list is old enough, shared by every card asking then", async () => {
    let t = 0;
    const after = { page: `${U}2-after-page.png` };
    const fetchShots = vi.fn(async () => list([step(1), step(2, { after })])).mockResolvedValueOnce(list([step(1), step(2, { pending: true })]));
    const load = shotsCache(fetchShots, () => t);
    expect((await load("k", 2)).pending).toBe(true);
    // A poll straight away reads the same list (the after picture can't be there yet).
    expect((await load("k", 2)).pending).toBe(true);
    expect(fetchShots).toHaveBeenCalledTimes(1);
    // History's next poll, 1.5 s later: one new list, for both cards asking.
    t = PENDING_STALE_MS + 500;
    const [a, b] = await Promise.all([load("k", 2), load("k", 2)]);
    expect(a).toEqual({ before: `${U}2-before-page.png`, after: after.page });
    expect(b).toEqual(a);
    expect(fetchShots).toHaveBeenCalledTimes(2);
    // A step that is done doesn't ask again while the list is fresh.
    t += 100;
    await load("k", 1);
    await load("k", 2);
    expect(fetchShots).toHaveBeenCalledTimes(2);
  });

  it("asks again on a later open, for shots that landed after the list was read", async () => {
    let t = 0;
    const fetchShots = vi.fn(async () => list([step(1), step(2)])).mockResolvedValueOnce(list([step(1)]));
    const load = shotsCache(fetchShots, () => t);
    expect(await load("k", 2)).toEqual({});
    t = SHOTS_FRESH_MS - 1;
    expect(await load("k", 2)).toEqual({});
    expect(fetchShots).toHaveBeenCalledTimes(1);
    t = SHOTS_FRESH_MS + 1;
    expect(await load("k", 2)).toEqual({ before: `${U}2-before-page.png` });
    expect(fetchShots).toHaveBeenCalledTimes(2);
  });

  it("keeps no failed list: the card says so, and the next one asks again", async () => {
    const fetchShots = vi.fn(async () => list([step(1)])).mockRejectedValueOnce(new Error("offline"));
    const load = shotsCache(fetchShots);
    await expect(load("k", 1)).rejects.toThrow("offline");
    await expect(load("k", 1)).resolves.toEqual({ before: `${U}1-before-page.png` });
    expect(fetchShots).toHaveBeenCalledTimes(2);
  });

  it("the host's key changes with a new step, an Undo, and a new step after an Undo", () => {
    const store = createSessionStore();
    const keys = new Set<string>();
    const at = (k: string) => keys.add(k);
    store.getState().mirror({
      steps: [
        { n: 1, label: "a", at: 1 },
        { n: 2, label: "b", at: 2 },
      ],
      cur: 2,
      session: "s",
    });
    at(shotsKey(store));
    store.getState().mirror({ cur: 1 });
    at(shotsKey(store));
    store.getState().mirror({
      steps: [
        { n: 1, label: "a", at: 1 },
        { n: 2, label: "c", at: 3 },
      ],
      cur: 2,
    });
    at(shotsKey(store));
    expect(keys.size).toBe(3);
    expect(shotsKey(store)).toBe([...keys][2]);
  });

  it("the host's cards share one request", async () => {
    const sessionShots = vi.fn(async () => shots([FULL, step(3)]));
    const cmds = sessionViewCommands({ sessionShots } as unknown as InspaApi, createSessionStore());
    await Promise.all([cmds.loadStepShots!(2), cmds.loadStepShots!(3), cmds.loadStepShots!(2)]);
    expect(sessionShots).toHaveBeenCalledTimes(1);
  });
});
