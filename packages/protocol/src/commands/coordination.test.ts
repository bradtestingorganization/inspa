import { describe, expect, it } from "vitest";
import { coordinationCallCommand, coordinationCommands, coordinationTouchCommand } from "./coordination.js";
import { GUEST_COMMAND_NAMES } from "./guests.js";
import { COMMANDS } from "./index.js";

describe("coordination commands (#556: inspa mcp's bridge to the daemon's coordinator)", () => {
  it("are in COMMANDS, in the coordination group, and never a guest's", () => {
    for (const c of coordinationCommands) {
      expect(COMMANDS).toContain(c);
      expect(c.group).toBe("coordination");
      expect(GUEST_COMMAND_NAMES).not.toContain(c.name);
    }
  });

  it("coordination.call takes the five bridged tools, with or without a client and args", () => {
    const ok = (body: unknown) => coordinationCallCommand.request.safeParse(body).success;
    expect(ok({ client: "cursor", tool: "claim_scope", args: { files: ["src/A.tsx"] } })).toBe(true);
    expect(ok({ tool: "list_runs" })).toBe(true);
    for (const tool of ["release_scope", "report_progress", "post_comment"]) expect(ok({ tool, args: {} })).toBe(true);
    expect(ok({ tool: "ask_designer", args: { question: "?" } })).toBe(false);
    expect(ok({ tool: "resolve_element" })).toBe(false);
    expect(ok({ client: "", tool: "list_runs" })).toBe(false);
    expect(ok({ tool: "list_runs", args: ["x"] })).toBe(false);
  });

  it("coordination.touch takes an optional client; its reply is { ok }", () => {
    expect(coordinationTouchCommand.request.safeParse({}).success).toBe(true);
    expect(coordinationTouchCommand.request.safeParse({ client: "cursor" }).success).toBe(true);
    expect(coordinationTouchCommand.response.parse({ ok: true })).toEqual({ ok: true });
    expect(coordinationCallCommand.response.safeParse({ ok: true, result: { content: [{ type: "text", text: "{}" }] } }).success).toBe(true);
  });
});
