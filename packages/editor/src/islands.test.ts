// The top islands' logic (#404, master doc › E07 Islands; V3-05 Islands, #1089 P1): what each island holds for the
// open file (T-ISL-01, T-ISL-02), the app status chip's states and their words (SH-10), presence folding to three then
// +n (SH-14), and the view store's ⌘\ chrome switch and the open file's depth (SY-3).
import { describe, expect, it, vi } from "vitest";
import { projectIslandModel, shareIslandModel, statusKind } from "./islands.js";
import { isTextField } from "./keys.js";
import { appStatus, IDLE_MS, isIdle, MAX_AVATARS, personLine, presence, RELOAD_SHOW_MS, type AppState } from "./session.js";
import { createViewStore } from "./view.js";

describe("T-ISL-01: projectIslandModel", () => {
  it("a repo file has the mark, the project, the app status and History", () => {
    expect(projectIslandModel({ file: "repo", history: 12 })).toEqual({
      mark: true,
      project: true,
      appStatus: true,
      draftChip: false,
      branch: false,
      history: { count: 12, showCount: true },
    });
  });

  it("a draft file has no app status; it shows the Draft chip instead", () => {
    const m = projectIslandModel({ file: "draft", history: 4 });
    expect(m.appStatus).toBe(false);
    expect(m.draftChip).toBe(true);
    expect(m.history).toEqual({ count: 4, showCount: true });
  });

  it("the branch chip only with I ship code, and only in a repo file", () => {
    expect(projectIslandModel({ file: "repo", shipCode: true }).branch).toBe(true);
    expect(projectIslandModel({ file: "repo", shipCode: false }).branch).toBe(false);
    expect(projectIslandModel({ file: "draft", shipCode: true }).branch).toBe(false);
  });

  it("zero changes hides the count: History shows the clock only, never 0", () => {
    expect(projectIslandModel({ file: "repo", history: 0 }).history).toEqual({ count: 0, showCount: false });
    expect(projectIslandModel({ file: "repo", history: -1 }).history).toEqual({ count: 0, showCount: false });
    expect(projectIslandModel({ file: "repo" }).history.showCount).toBe(false);
  });
});

describe("T-ISL-02: shareIslandModel", () => {
  it("a repo file with nothing ready: Send to dev is off and says why", () => {
    expect(shareIslandModel({ file: "repo", ready: 0 }).send).toEqual({ enabled: false, reason: "Nothing to send yet: make a change first" });
  });

  it("a repo file with three ready: Send to dev is on with the count", () => {
    expect(shareIslandModel({ file: "repo", ready: 3 }).send).toEqual({ enabled: true, count: 3 });
  });

  it("a draft file makes it real instead", () => {
    expect(shareIslandModel({ file: "draft", ready: 3 }).send).toEqual({ action: "make-real" });
  });

  it("people over three: three avatars, then +n", () => {
    const m = shareIslandModel({ file: "repo", ready: 0, people: ["a", "b", "c", "d", "e"] });
    expect(m.avatars).toEqual(["a", "b", "c"]);
    expect(m.more).toBe(2);
    expect(m.moreLabel).toBe("+2");
    expect(shareIslandModel({ file: "repo", ready: 0, people: ["a"] })).toMatchObject({ avatars: ["a"], more: 0, moreLabel: null });
  });
});

describe("V3-05: the app status chip's three kinds (data-status)", () => {
  it("running, starting or stopped", () => {
    expect(statusKind("running")).toBe("running");
    expect(statusKind("reloading")).toBe("running");
    expect(statusKind("preview")).toBe("running");
    expect(statusKind("starting")).toBe("starting");
    for (const s of ["stopped", "broken", "relay-lost", "none"] as const) expect(statusKind(s), s).toBe("stopped");
    expect(statusKind("disconnected")).toBe("disconnected");
  });

  it("App stopped is the stopped chip's word; Starting has no clock", () => {
    expect(appStatus({ state: "stopped", url: null }, "repo").label).toBe("App stopped");
    // #1432: inspa itself gone is Disconnected, never Running (nor "No app").
    expect(appStatus({ state: "disconnected", url: "http://x" }, "repo")).toMatchObject({ state: "disconnected", label: "Disconnected", tone: "err" });
    expect(appStatus({ state: "starting", url: null, since: 1 }, "repo", 9_001).label).toBe("Starting");
  });
});

describe("app status (SH-10)", () => {
  const T = 1_000_000;
  const at = (state: AppState, since?: number, preview?: string) => ({
    state,
    url: "http://localhost:5173",
    ...(since === undefined ? {} : { since }),
    ...(preview ? { preview } : {}),
  });

  it("all seven states, in Pro words and tones", () => {
    expect(appStatus(at("running"), "repo", T)).toMatchObject({ state: "running", label: "Running", tone: "live" });
    expect(appStatus(at("starting", T - 4200), "repo", T)).toMatchObject({ state: "starting", label: "Starting", tone: "warn" });
    expect(appStatus(at("reloading", T - 500), "repo", T)).toMatchObject({ state: "reloading", label: "Reloading", tone: "sel" });
    expect(appStatus(at("broken"), "repo", T)).toMatchObject({ state: "broken", label: "Build broken", tone: "err" });
    expect(appStatus(at("stopped"), "repo", T)).toMatchObject({ state: "stopped", label: "App stopped", tone: "err" });
    expect(appStatus(at("preview", undefined, "staging"), "repo", T)).toMatchObject({
      state: "preview",
      label: "Preview · staging",
      hint: "Edits show after deploy",
    });
    expect(appStatus(at("relay-lost"), "repo", T)).toMatchObject({ state: "relay-lost", label: "Relay lost · reconnecting", tone: "warn" });
    expect(appStatus({ state: "none", url: null }, "repo", T).label).toBe("No app");
  });

  it("a reload shows only once it takes over 400 ms", () => {
    expect(appStatus(at("reloading", T - 100), "repo", T).label).toBe("Running");
    expect(appStatus(at("reloading", T - RELOAD_SHOW_MS), "repo", T).label).toBe("Running");
    expect(appStatus(at("reloading", T - RELOAD_SHOW_MS - 1), "repo", T).label).toBe("Reloading");
    expect(appStatus(at("starting"), "repo", T).label).toBe("Starting");
  });

  it("Simple says Ready, Starting, Something broke, Paused", () => {
    const simple = (state: AppState, since?: number) => appStatus(at(state, since), "draft", T).label;
    expect(simple("running")).toBe("Ready");
    expect(simple("reloading", T - 900)).toBe("Ready");
    expect(simple("preview")).toBe("Ready");
    expect(simple("starting", T - 4200)).toBe("Starting");
    expect(simple("broken")).toBe("Something broke");
    expect(simple("stopped")).toBe("Paused");
    expect(simple("relay-lost")).toBe("Paused");
    expect(simple("none")).toBe("Paused");
  });
});

describe("presence (SH-14)", () => {
  it("three avatars, then +n", () => {
    expect(presence([])).toEqual({ shown: [], more: 0 });
    expect(presence([1, 2, 3])).toEqual({ shown: [1, 2, 3], more: 0 });
    expect(presence([1, 2, 3, 4, 5])).toEqual({ shown: [1, 2, 3], more: 2 });
    expect(MAX_AVATARS).toBe(3);
  });

  it("hover line: name, role, what they're on; agents say they're working", () => {
    expect(personLine({ id: "a", name: "Maya Chen", role: "Editor", on: "Invoices" })).toBe("Maya Chen · Editor · on Invoices");
    expect(personLine({ id: "b", name: "Claude Code", agent: true, working: true })).toBe("Claude Code · working");
    expect(personLine({ id: "c", name: "Ana" }, true)).toBe("Ana (you)");
  });

  it("idle after five minutes", () => {
    expect(isIdle({ id: "a", name: "a", lastActive: 0 }, IDLE_MS)).toBe(false);
    expect(isIdle({ id: "a", name: "a", lastActive: 0 }, IDLE_MS + 1)).toBe(true);
    expect(isIdle({ id: "a", name: "a" }, 1e12)).toBe(false);
  });
});

describe("view store: chrome and depth", () => {
  it("⌘\\ hides all chrome and closes the open popover; again brings it back", () => {
    const view = createViewStore({ reducedMotion: false });
    view.getState().open("session");
    view.getState().toggleChrome();
    expect(view.getState()).toMatchObject({ chromeHidden: true, popover: null });
    view.getState().toggleChrome();
    expect(view.getState().chromeHidden).toBe(false);
  });

  it("depth starts Pro unless told, and setDepth with the same value changes nothing", () => {
    const view = createViewStore({ reducedMotion: false });
    expect(view.getState().depth).toBe("repo");
    const listener = vi.fn();
    view.subscribe(listener);
    view.getState().setDepth("repo");
    expect(listener).not.toHaveBeenCalled();
    view.getState().setDepth("draft");
    expect(view.getState().depth).toBe("draft");
    expect(createViewStore({ depth: "draft" }).getState().depth).toBe("draft");
  });
});

describe("keys", () => {
  it("a text field owns the keyboard; buttons and nothing do not", () => {
    expect(isTextField(null)).toBe(false);
    const el = (tagName: string, extra: Record<string, unknown> = {}) =>
      ({ tagName, closest: () => null, isContentEditable: false, ...extra }) as unknown as EventTarget;
    expect(isTextField(el("INPUT", { type: "email" }))).toBe(true);
    expect(isTextField(el("INPUT", { type: "checkbox" }))).toBe(false);
    expect(isTextField(el("TEXTAREA"))).toBe(true);
    expect(isTextField(el("DIV", { isContentEditable: true }))).toBe(true);
    expect(isTextField(el("BUTTON"))).toBe(false);
  });
});
