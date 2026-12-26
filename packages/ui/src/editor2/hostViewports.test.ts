// @vitest-environment jsdom
import { createDocStore, createFramesStore } from "@inspa/editor";
import { describe, expect, it, vi } from "vitest";
import type { InspaApi } from "../api.js";
import type { WorkspaceDoc } from "../canvasModel.js";
import { PROTOCOL_VERSION } from "../protocol.js";
import { factsOf } from "./hostFrames.js";
import { postTheme, viewportCommands, withSized, withTheme } from "./hostViewports.js";

const WS: WorkspaceDoc = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800, theme: "dark" },
  ],
} as WorkspaceDoc;

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("hostViewports", () => {
  it("sets a screen's theme, and System takes the field away", () => {
    expect(withTheme(WS, "s1", "dark")!.screens[0]!.theme).toBe("dark");
    expect("theme" in withTheme(WS, "s2", "system")!.screens[1]!).toBe(false);
    expect(withTheme(WS, "nope", "dark")).toBeNull();
    expect(factsOf(withTheme(WS, "s1", "light")!)["s1"]!.theme).toBe("light");
  });

  it("adds a sibling at a new width beside the screen, on the same route, covering nothing", () => {
    const made = withSized(WS, "s1", 640, 800)!;
    expect(made.ws.screens).toHaveLength(3);
    expect(made.ws.screens[1]).toBe(made.screen);
    expect(made.screen).toMatchObject({ route: "/dashboard", w: 640, h: 800, viewport: "custom" });
    expect(made.screen.id).not.toBe("s1");
    for (const s of WS.screens) {
      const apart = made.screen.x >= s.x + s.w || made.screen.x + made.screen.w <= s.x || made.screen.y >= s.y + s.h || made.screen.y + made.screen.h <= s.y;
      expect(apart).toBe(true);
    }
    expect(withSized(WS, "nope", 640, 800)).toBeNull();
  });

  it("posts inspa:force-theme to the frame's own window: a name, or null for the app's own", () => {
    const root = document.createElement("div");
    root.innerHTML = '<div data-frame="s1"><iframe></iframe></div>';
    document.body.append(root);
    const win = root.querySelector("iframe")!.contentWindow!;
    const post = vi.spyOn(win, "postMessage");
    expect(postTheme(root, "s1", "dark")).toBe(true);
    expect(postTheme(root, "s1", null)).toBe(true);
    expect(post.mock.calls.map((c) => c[0])).toEqual([
      { type: "inspa:force-theme", version: PROTOCOL_VERSION, theme: "dark" },
      { type: "inspa:force-theme", version: PROTOCOL_VERSION, theme: null },
    ]);
    expect(postTheme(root, "nope", "dark")).toBe(false);
    root.remove();
  });

  it("saves the theme, and puts the chip back when the save fails", async () => {
    let saved: WorkspaceDoc | null = null;
    const api = { getWorkspace: async () => ({ workspace: WS }), saveWorkspace: async (w: WorkspaceDoc) => void (saved = w) } as unknown as InspaApi;
    const store = createFramesStore({ frames: factsOf(WS) });
    const cmds = viewportCommands(api, createDocStore(), { store }, document);
    cmds.setTheme!("s1", "dark");
    expect(store.getState().frames["s1"]!.theme).toBe("dark");
    await flush();
    expect(saved!.screens[0]!.theme).toBe("dark");

    const failing = { getWorkspace: async () => ({ workspace: WS }), saveWorkspace: async () => Promise.reject(new Error("no")) } as unknown as InspaApi;
    const store2 = createFramesStore({ frames: factsOf(WS) });
    viewportCommands(failing, createDocStore(), { store: store2 }, document).setTheme!("s2", "light");
    expect(store2.getState().frames["s2"]!.theme).toBe("light");
    await flush();
    await flush();
    expect(store2.getState().frames["s2"]!.theme).toBe("dark");
  });

  it("⌥-pick saves the sibling and draws it at once", async () => {
    let saved: WorkspaceDoc | null = null;
    const api = { getWorkspace: async () => ({ workspace: WS }), saveWorkspace: async (w: WorkspaceDoc) => void (saved = w) } as unknown as InspaApi;
    const doc = createDocStore();
    doc
      .getState()
      .mirror({ frames: [{ id: "s1", name: "Dashboard", route: "/dashboard", x: 0, y: 0, w: 1280, h: 800, src: "http://127.0.0.1:5173/dashboard" }] });
    const store = createFramesStore({ frames: factsOf(WS) });
    viewportCommands(api, doc, { store }, document).addSized!("s1", 640, 800);
    await flush();
    await flush();
    expect(saved!.screens).toHaveLength(3);
    const added = doc.getState().frames.find((f) => f.id !== "s1")!;
    expect(added).toMatchObject({ route: "/dashboard", w: 640, src: "http://127.0.0.1:5173/dashboard" });
    expect(store.getState().frames[added.id]!.viewport).toBe(640);
  });

  it("offers only the look at the app when the host cannot write the layout", () => {
    expect(viewportCommands({} as InspaApi, createDocStore(), { store: createFramesStore() }, document)).toEqual({ setAppTheme: expect.any(Function) });
  });
});
