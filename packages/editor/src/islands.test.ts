// The top islands' logic (#404, master doc › E07 Islands): the app status chip's seven states and their Simple words
// (SH-10), presence folding to three then +n (SH-14), the view store's ⌘\ chrome switch and depth (SH-15), and the
// depth remembered per project.
import { describe, expect, it, vi } from "vitest";
import { readDepth, writeDepth } from "./depth.js";
import { isTextField } from "./keys.js";
import { appStatus, IDLE_MS, isIdle, MAX_AVATARS, personLine, presence, RELOAD_SHOW_MS, type AppState } from "./session.js";
import { createViewStore } from "./view.js";

describe("app status (SH-10)", () => {
  const T = 1_000_000;
  const at = (state: AppState, since?: number, preview?: string) => ({
    state,
    url: "http://localhost:5173",
    ...(since === undefined ? {} : { since }),
    ...(preview ? { preview } : {}),
  });

  it("all seven states, in Pro words and tones", () => {
    expect(appStatus(at("running"), "pro", T)).toMatchObject({ state: "running", label: "Running", tone: "live" });
    expect(appStatus(at("starting", T - 4200), "pro", T)).toMatchObject({ state: "starting", label: "Starting · 4 s", tone: "off" });
    expect(appStatus(at("reloading", T - 500), "pro", T)).toMatchObject({ state: "reloading", label: "Reloading", tone: "sel" });
    expect(appStatus(at("broken"), "pro", T)).toMatchObject({ state: "broken", label: "Build broken", tone: "err" });
    expect(appStatus(at("stopped"), "pro", T)).toMatchObject({ state: "stopped", label: "Stopped", tone: "off" });
    expect(appStatus(at("preview", undefined, "staging"), "pro", T)).toMatchObject({
      state: "preview",
      label: "Preview · staging",
      hint: "Edits show after deploy",
    });
    expect(appStatus(at("relay-lost"), "pro", T)).toMatchObject({ state: "relay-lost", label: "Relay lost · reconnecting", tone: "warn" });
    expect(appStatus({ state: "none", url: null }, "pro", T).label).toBe("No app");
  });

  it("a reload shows only once it takes over 400 ms", () => {
    expect(appStatus(at("reloading", T - 100), "pro", T).label).toBe("Running");
    expect(appStatus(at("reloading", T - RELOAD_SHOW_MS), "pro", T).label).toBe("Running");
    expect(appStatus(at("reloading", T - RELOAD_SHOW_MS - 1), "pro", T).label).toBe("Reloading");
    expect(appStatus(at("starting"), "pro", T).label).toBe("Starting");
  });

  it("Simple says Ready, Starting, Something broke, Paused", () => {
    const simple = (state: AppState, since?: number) => appStatus(at(state, since), "simple", T).label;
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
    expect(view.getState().depth).toBe("pro");
    const listener = vi.fn();
    view.subscribe(listener);
    view.getState().setDepth("pro");
    expect(listener).not.toHaveBeenCalled();
    view.getState().setDepth("simple");
    expect(view.getState().depth).toBe("simple");
    expect(createViewStore({ depth: "simple" }).getState().depth).toBe("simple");
  });
});

describe("depth memory (SH-15)", () => {
  const mem = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  };

  it("is remembered per project", () => {
    const s = mem();
    writeDepth("Ledgerly", "simple", s);
    writeDepth("Acme", "pro", s);
    expect(readDepth("Ledgerly", s)).toBe("simple");
    expect(readDepth("Acme", s)).toBe("pro");
    expect(readDepth("Other", s)).toBeNull();
    expect(readDepth(null, s)).toBeNull();
  });

  it("storage that throws or holds junk remembers nothing, and never throws", () => {
    const broken = {
      getItem: (): string | null => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(() => writeDepth("Ledgerly", "simple", broken)).not.toThrow();
    expect(readDepth("Ledgerly", broken)).toBeNull();
    expect(readDepth("Ledgerly", { getItem: () => "deep", setItem: () => undefined })).toBeNull();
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
