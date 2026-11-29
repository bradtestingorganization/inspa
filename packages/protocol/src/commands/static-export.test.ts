/** The HTML/CSS Export commands (#381), shaped as cli `routes/static-export.ts` answers. */
import { describe, expect, it } from "vitest";
import { COMMANDS, findCommand } from "./index.js";

describe("static export commands", () => {
  it("describes GET and POST /api/static/export", () => {
    expect(findCommand("GET", "/api/static/export")?.name).toBe("share.staticExportTargets");
    expect(findCommand("POST", "/api/static/export")?.name).toBe("share.staticExport");
    expect(COMMANDS.filter((c) => c.path === "/api/static/export")).toHaveLength(2);
  });

  it("takes an optional target and answers with the zip's bytes", () => {
    const targets = findCommand("GET", "/api/static/export")!;
    expect(targets.response.safeParse({ static: true, targets: ["zip", "web-components"] }).success).toBe(true);
    expect(targets.response.safeParse({ static: false, targets: [] }).success).toBe(true);
    expect(targets.response.safeParse({ static: true }).success).toBe(false);
    const post = findCommand("POST", "/api/static/export")!;
    expect(post.request.safeParse({}).success).toBe(true);
    expect(post.request.safeParse({ target: "web-components" }).success).toBe(true);
    expect(post.request.safeParse({ target: 3 }).success).toBe(false);
    expect(post.response.safeParse(new Uint8Array([0x50, 0x4b])).success).toBe(true);
  });
});
