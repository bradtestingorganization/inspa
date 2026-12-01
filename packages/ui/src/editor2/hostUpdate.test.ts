import { describe, expect, it, vi } from "vitest";
import { UPDATE_READY_EVENT, watchUpdateReady } from "./hostUpdate";

function fakeWindow() {
  const target = new EventTarget() as EventTarget & { __INSPA_UPDATE_READY__?: unknown };
  return target as unknown as Window & { __INSPA_UPDATE_READY__?: unknown };
}

describe("SF-6 update ready, from the desktop shell", () => {
  it("reads the shell's flag at once, so a page loaded after the shell found the update shows the banner", () => {
    const win = fakeWindow();
    win.__INSPA_UPDATE_READY__ = true;
    const on = vi.fn();
    watchUpdateReady(on, win);
    expect(on).toHaveBeenLastCalledWith(true);
  });

  it("follows the shell's event while the page is open, and stops after the unsubscribe", () => {
    const win = fakeWindow();
    const on = vi.fn();
    const off = watchUpdateReady(on, win);
    expect(on).toHaveBeenLastCalledWith(false);
    win.__INSPA_UPDATE_READY__ = true;
    win.dispatchEvent(new Event(UPDATE_READY_EVENT));
    expect(on).toHaveBeenLastCalledWith(true);
    win.__INSPA_UPDATE_READY__ = false;
    win.dispatchEvent(new Event(UPDATE_READY_EVENT));
    expect(on).toHaveBeenLastCalledWith(false);
    off();
    win.__INSPA_UPDATE_READY__ = true;
    win.dispatchEvent(new Event(UPDATE_READY_EVENT));
    expect(on).toHaveBeenCalledTimes(3);
  });

  it("takes only a real true: anything else the page finds there is no update", () => {
    const win = fakeWindow();
    win.__INSPA_UPDATE_READY__ = "yes";
    const on = vi.fn();
    watchUpdateReady(on, win);
    expect(on).toHaveBeenLastCalledWith(false);
  });
});
