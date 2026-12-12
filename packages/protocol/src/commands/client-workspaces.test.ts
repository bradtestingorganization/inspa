import { describe, expect, it } from "vitest";
import { findCommand } from "./index.js";

/** The answers below are shaped as cli `routes/client-workspaces.ts` (core `clientWorkspacesBody`) builds them. */
describe("client workspace commands", () => {
  it("are found by method and path", () => {
    expect(findCommand("GET", "/api/workspaces")?.name).toBe("project.clientWorkspaces");
    expect(findCommand("HEAD", "/api/workspaces")?.name).toBe("project.clientWorkspaces");
    expect(findCommand("POST", "/api/workspaces/current")?.name).toBe("project.setClientWorkspace");
    expect(findCommand("POST", "/api/workspaces")).toBeUndefined();
  });

  it("check the list: empty with no clients, and never a key", () => {
    const list = findCommand("GET", "/api/workspaces")!;
    expect(list.response.safeParse({ current: null, workspaces: [] }).success).toBe(true);
    const answer = {
      current: "acme",
      workspaces: [
        { id: "acme", name: "Acme", provider: "claude", model: "opus", rulesSummary: "Visual only; no new colours" },
        { id: "globex", name: "Globex" },
      ],
    };
    const parsed = list.response.safeParse(answer);
    expect(parsed.success).toBe(true);
    // A field the editor must never see is not part of the answer.
    const withAccount = { ...answer, workspaces: [{ ...answer.workspaces[0], agentProvider: { kind: "bedrock" } }] };
    expect((list.response.parse(withAccount) as typeof answer).workspaces[0]).not.toHaveProperty("agentProvider");
    expect(list.response.safeParse({ workspaces: [] }).success).toBe(false);
    expect(list.response.safeParse({ current: null, workspaces: [{ id: "acme" }] }).success).toBe(false);
    expect(list.response.safeParse({ current: null, workspaces: [{ id: "acme", name: "Acme", provider: "cursor" }] }).success).toBe(false);
  });

  it("check the pick: an id or null", () => {
    const pick = findCommand("POST", "/api/workspaces/current")!;
    expect(pick.request.safeParse({ id: "acme" }).success).toBe(true);
    expect(pick.request.safeParse({ id: null }).success).toBe(true);
    expect(pick.request.safeParse({}).success).toBe(false);
    expect(pick.request.safeParse({ id: 3 }).success).toBe(false);
    expect(pick.request.safeParse({ id: "../etc" }).success).toBe(false);
    expect(pick.response.safeParse({ current: null, workspaces: [{ id: "acme", name: "Acme" }] }).success).toBe(true);
  });

  it("report the client a run is under in the resolved settings", () => {
    const settings = findCommand("GET", "/api/settings")!;
    const resolved = { provider: "claude", edit: "opus", options: "opus", plan: "opus", env: {} };
    const reply = { settings: { schemaVersion: 1 }, providers: [] };
    expect(settings.response.safeParse({ ...reply, resolved: { ...resolved, workspace: { id: "acme", name: "Acme" } } }).success).toBe(true);
    expect(settings.response.safeParse({ ...reply, resolved }).success).toBe(true);
    expect(settings.response.safeParse({ ...reply, resolved: { ...resolved, workspace: { id: "acme" } } }).success).toBe(false);
  });
});
