// The new editor's stores (#312): the session store is a mirror the host feeds (a poll that finds nothing new
// changes nothing, so nothing renders again), and the view store keeps one island popover open at a time.
import { describe, expect, it, vi } from "vitest";
import { appStateLabel, createSessionStore, fileDepth, historyLabel, initials, personColor, SESSION_EMPTY, stepsLabel } from "./session.js";
import { createViewStore } from "./view.js";

describe("session store", () => {
  it("starts empty: no project, the app starting, no steps, nobody here, nothing to hand off", () => {
    const s = createSessionStore().getState();
    expect(s.project).toBeNull();
    expect(s.app).toEqual({ state: "starting", url: null });
    expect(s.steps).toEqual([]);
    expect(s.cur).toBe(0);
    expect(s.people).toEqual([]);
    expect(s.handoff).toEqual({ ready: 0, available: false });
    expect(s.agent).toBe("idle");
  });

  it("mirror sets what the daemon says and keeps the fields it leaves out", () => {
    const store = createSessionStore({ project: "Ledgerly" });
    store.getState().mirror({
      cur: 3,
      steps: [
        { n: 1, label: "a" },
        { n: 2, label: "b" },
        { n: 3, label: "c" },
      ],
    });
    const s = store.getState();
    expect(s.project).toBe("Ledgerly");
    expect(s.cur).toBe(3);
    expect(s.steps.map((x) => x.n)).toEqual([1, 2, 3]);
  });

  it("a mirror with the same data (a poll that found nothing new) does not notify", () => {
    const store = createSessionStore();
    store.getState().mirror({ steps: [{ n: 1, label: "a" }], cur: 1, app: { state: "running", url: "http://localhost:5173" } });
    const listener = vi.fn();
    const off = store.subscribe(listener);
    store.getState().mirror({ steps: [{ n: 1, label: "a" }], cur: 1, app: { state: "running", url: "http://localhost:5173" } });
    expect(listener).not.toHaveBeenCalled();
    store.getState().mirror({ cur: 0 });
    expect(listener).toHaveBeenCalledTimes(1);
    off();
  });

  it("keeps the same objects for the fields that did not change, so their slices do not render again", () => {
    const store = createSessionStore();
    store.getState().mirror({ steps: [{ n: 1, label: "a" }], people: [{ id: "p", name: "Maya Chen" }] });
    const steps = store.getState().steps;
    store.getState().mirror({ steps: [{ n: 1, label: "a" }], people: [{ id: "p", name: "Maya" }] });
    expect(store.getState().steps).toBe(steps);
    expect(store.getState().people[0]!.name).toBe("Maya");
  });

  it("SESSION_EMPTY is the store's starting state", () => {
    const { mirror: _m, ...data } = createSessionStore().getState();
    expect(data).toEqual(SESSION_EMPTY);
  });
});

describe("session words", () => {
  it("the step counter counts the steps the files are at", () => {
    expect(stepsLabel(0)).toBe("No steps");
    expect(stepsLabel(1)).toBe("1 step");
    expect(stepsLabel(12)).toBe("12 steps");
  });

  it("History counts the undone steps after the current one too", () => {
    expect(historyLabel(3, 3)).toBe("3 steps");
    expect(historyLabel(2, 3)).toBe("2 steps · 1 undone");
    expect(historyLabel(0, 1)).toBe("No steps · 1 undone");
    expect(historyLabel(0, 0)).toBe("No steps");
  });

  it("the running state in a word", () => {
    expect(appStateLabel("running")).toBe("Running");
    expect(appStateLabel("starting")).toBe("Starting");
    expect(appStateLabel("stopped")).toBe("App stopped");
    expect(appStateLabel("none")).toBe("No app");
  });

  it("initials and the kit's four person colours", () => {
    expect(initials("Maya Chen")).toBe("MC");
    expect(initials("Ben Howard Jr")).toBe("BJ");
    expect(initials("dev")).toBe("DE");
    expect(initials("  ")).toBe("");
    expect([0, 1, 2, 3, 4].map((i) => personColor({ id: "x", name: "x" }, i))).toEqual([1, 2, 3, 4, 5]);
    expect(personColor({ id: "x", name: "x", color: 3 }, 0)).toBe(3);
  });
});

describe("view store", () => {
  it("one popover at a time: opening one closes the other, toggling the open one closes it", () => {
    const view = createViewStore({ reducedMotion: false });
    expect(view.getState().popover).toBeNull();
    view.getState().toggle("menu");
    expect(view.getState().popover).toBe("menu");
    view.getState().toggle("session");
    expect(view.getState().popover).toBe("session");
    view.getState().toggle("session");
    expect(view.getState().popover).toBeNull();
    view.getState().open("menu");
    view.getState().open(null);
    expect(view.getState().popover).toBeNull();
  });

  it("reads reduced motion once, and works where there is no window", () => {
    expect(createViewStore().getState().reducedMotion).toBe(false);
    expect(createViewStore({ reducedMotion: true }).getState().reducedMotion).toBe(true);
  });
});

describe("file depth (E14 SY-3): facts, not a switch", () => {
  it("is a draft with no repo linked, whatever the setting; a repo file adds code with I ship code", () => {
    expect(fileDepth("draft", false)).toBe("draft");
    expect(fileDepth("draft", true)).toBe("draft");
    expect(fileDepth("repo", false)).toBe("repo");
    expect(fileDepth("repo", true)).toBe("repo+code");
  });

  it("the view store starts as a repo file and the host sets the fact", () => {
    const view = createViewStore();
    expect(view.getState().depth).toBe("repo");
    view.getState().setDepth("draft");
    expect(view.getState().depth).toBe("draft");
  });
});
