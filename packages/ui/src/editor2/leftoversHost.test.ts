import { describe, expect, it, vi } from "vitest";
import { leftoverCommands } from "./leftoversHost.js";

const note = (tag: string) => ({ title: "Landed", body: "See changes", tag });

describe("leftoverCommands", () => {
  it("has neither Quit nor notifications of its own in a browser", () => {
    expect(leftoverCommands({})).toEqual({});
  });

  it("shows a notification through the desktop app, and a click on it goes back to the latest place", () => {
    const invoke = vi.fn(() => Promise.resolve());
    const win: { __TAURI__: object; __inspaNotificationClick?: (tag: string) => void } = { __TAURI__: { core: { invoke } } };
    const { notify } = leftoverCommands(win);
    const [first, again, other] = [vi.fn(), vi.fn(), vi.fn()];
    notify!(note("a"), first);
    notify!(note("a"), again);
    notify!(note("b"), other);
    expect(invoke).toHaveBeenCalledWith("notify", note("a"));
    win.__inspaNotificationClick!("a");
    win.__inspaNotificationClick!("unknown");
    expect([first, again, other].map((f) => f.mock.calls.length)).toEqual([0, 1, 0]);
  });

  it("says nothing when the system refuses a notification", async () => {
    const { notify } = leftoverCommands({ __TAURI__: { core: { invoke: () => Promise.reject(new Error("refused")) } } });
    expect(() => notify!(note("a"), () => undefined)).not.toThrow();
    await Promise.resolve();
  });
});
