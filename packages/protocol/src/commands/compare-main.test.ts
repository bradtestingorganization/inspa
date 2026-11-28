import { describe, expect, it } from "vitest";
import { findCommand } from "./index.js";

/** The answers below are shaped as cli `api.ts` `publicCompare` builds them. */
const cmd = (method: "GET" | "POST", path: string) => {
  const c = findCommand(method, path);
  if (!c) throw new Error(`no command for ${method} ${path}`);
  return c;
};

const ready = { state: "ready", url: "http://127.0.0.1:5174/", ref: "main", resolvedRef: "origin/main", commit: "0123456789abcdef0123456789abcdef01234567" };

describe("compare-main commands", () => {
  it("are found by method and path", () => {
    expect(findCommand("GET", "/api/compare-main")?.name).toBe("session.compareState");
    expect(findCommand("HEAD", "/api/compare-main")?.name).toBe("session.compareState");
    expect(findCommand("POST", "/api/compare-main")?.name).toBe("session.compare");
    expect(findCommand("PUT", "/api/compare-main")).toBeUndefined();
  });

  it("check each state of the base app", () => {
    for (const method of ["GET", "POST"] as const) {
      const { response } = cmd(method, "/api/compare-main");
      expect(response.safeParse({ state: "off" }).success).toBe(true);
      expect(response.safeParse({ state: "starting" }).success).toBe(true);
      expect(response.safeParse(ready).success).toBe(true);
      expect(response.safeParse({ state: "error", error: 'No branch "main" to compare with (tried main, origin/main).' }).success).toBe(true);
      const { commit: _c, ...noCommit } = ready;
      expect(response.safeParse(noCommit).success, "ready says what it runs").toBe(false);
      expect(response.safeParse({ state: "error" }).success, "error says why").toBe(false);
      expect(response.safeParse({ state: "stopping" }).success).toBe(false);
    }
  });

  it("check the switch", () => {
    const { request } = cmd("POST", "/api/compare-main");
    expect(request.safeParse({ on: true }).success).toBe(true);
    expect(request.safeParse({ on: false }).success).toBe(true);
    expect(request.safeParse({}).success).toBe(false);
    expect(request.safeParse({ on: "true" }).success).toBe(false);
    expect(cmd("GET", "/api/compare-main").request.safeParse({}).success).toBe(true);
  });
});
