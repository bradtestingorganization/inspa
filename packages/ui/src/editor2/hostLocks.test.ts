import { describe, expect, it, vi } from "vitest";
import type { AgentControlsInfo, AgentControlsPatch, ControlsApi } from "../api/controls.js";
import { createHostLocks } from "./hostLocks.js";

function fakeControls(initial: string[] = []) {
  let info: AgentControlsInfo = { scope: "element", locks: initial, askFirst: false };
  const saves: AgentControlsPatch[] = [];
  const api: ControlsApi = {
    getControls: async () => info,
    saveControls: async (patch) => {
      saves.push(patch);
      const locks = new Set(info.locks);
      if (patch.lock) locks.add(patch.lock);
      if (patch.unlock) locks.delete(patch.unlock);
      info = { ...info, locks: [...locks] };
      return info;
    },
  };
  return { api, saves };
}

describe("hostLocks (OV-11 over /api/controls)", () => {
  it("feeds the server's locks and tells subscribers when they change", async () => {
    const { api } = fakeControls(["src/a.tsx:3"]);
    const host = createHostLocks(api);
    const seen = vi.fn();
    host.locks!.subscribe(seen);
    expect(host.locks!.get()).toEqual([]);
    await host.refresh();
    expect(host.locks!.get()).toEqual(["src/a.tsx:3"]);
    expect(seen).toHaveBeenCalledTimes(1);
    // The same list again is no change.
    await host.refresh();
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("locks and unlocks by the server's key (file:line), and mirrors what it answers", async () => {
    const { api, saves } = fakeControls();
    const host = createHostLocks(api);
    await host.setLock!("src/pages/Invoices.tsx:12:5", true);
    expect(saves).toEqual([{ lock: "src/pages/Invoices.tsx:12" }]);
    expect(host.locks!.get()).toEqual(["src/pages/Invoices.tsx:12"]);
    expect(host.lockKeyOf!("src/pages/Invoices.tsx:12:5")).toBe("src/pages/Invoices.tsx:12");
    await host.setLock!("src/pages/Invoices.tsx:12:5", false);
    expect(saves[1]).toEqual({ unlock: "src/pages/Invoices.tsx:12" });
    expect(host.locks!.get()).toEqual([]);
  });

  it("has no setLock and no locks when the server has no agent controls", async () => {
    const host = createHostLocks({});
    expect(host.setLock).toBeUndefined();
    await host.refresh();
    expect(host.locks!.get()).toEqual([]);
    const failing = createHostLocks({ getControls: () => Promise.reject(new Error("404")) });
    await failing.refresh();
    expect(failing.locks!.get()).toEqual([]);
  });
});
