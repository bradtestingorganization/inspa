// Settings › Agents › Client (#278): the host side of loadClients / pickClient over /api/workspaces.
import { describe, expect, it, vi } from "vitest";
import type { WorkspacesInfo } from "../api.js";
import { clientCommands, clientsInfo } from "./clientHost.js";

const ACME: WorkspacesInfo = {
  current: "acme",
  workspaces: [
    { id: "acme", name: "Acme", provider: "claude", model: "opus", rulesSummary: "Visual only; no new colours" },
    { id: "globex", name: "Globex" },
  ],
};

describe("clientsInfo", () => {
  it("names the agent as provider · model and keeps the rules line", () => {
    expect(clientsInfo(ACME)).toEqual({
      current: "acme",
      clients: [
        { id: "acme", name: "Acme", agent: "claude · opus", rules: "Visual only; no new colours" },
        { id: "globex", name: "Globex" },
      ],
    });
  });
});

describe("clientCommands", () => {
  it("is empty when the API has no workspaces calls", () => {
    expect(clientCommands({}, vi.fn())).toEqual({});
  });

  it("loadClients is null on a 404 (getWorkspaces gives null), the list otherwise", async () => {
    const setCurrentWorkspace = vi.fn();
    expect(await clientCommands({ getWorkspaces: async () => null, setCurrentWorkspace }, vi.fn()).loadClients!()).toBeNull();
    expect((await clientCommands({ getWorkspaces: async () => ACME, setCurrentWorkspace }, vi.fn()).loadClients!())?.current).toBe("acme");
  });

  it("a pick posts the id, mirrors the session's client and resolves with the new list; None posts null", async () => {
    const setCurrentWorkspace = vi.fn(async (id: string | null) => ({ ...ACME, current: id }));
    const mirror = vi.fn();
    const c = clientCommands({ getWorkspaces: async () => ACME, setCurrentWorkspace }, mirror);
    expect((await c.pickClient!("globex"))?.current).toBe("globex");
    expect(setCurrentWorkspace).toHaveBeenLastCalledWith("globex");
    expect(mirror).toHaveBeenLastCalledWith({ client: { name: "Globex" } });
    expect((await c.pickClient!(null))?.current).toBeNull();
    expect(setCurrentWorkspace).toHaveBeenLastCalledWith(null);
    expect(mirror).toHaveBeenLastCalledWith({ client: null });
  });

  it("a refused pick rejects with the daemon's sentence and mirrors nothing", async () => {
    const mirror = vi.fn();
    const c = clientCommands(
      { getWorkspaces: async () => ACME, setCurrentWorkspace: () => Promise.reject(new Error("No client called gone")) },
      mirror,
    );
    await expect(c.pickClient!("gone")).rejects.toThrow("No client called gone");
    expect(mirror).not.toHaveBeenCalled();
  });
});
