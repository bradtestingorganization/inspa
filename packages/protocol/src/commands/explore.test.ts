import { describe, expect, it } from "vitest";
import { findCommand } from "./index.js";
import { ExploreDesignSystemSchema } from "./explore.js";
import { ErrorReplySchema } from "./command.js";

/** The answers below are shaped as cli `proposals-api.ts` and core `exploreDesignSystem` build them. */
const repo = {
  source: "repo",
  components: [
    { name: "Button", file: "src/components/Button.tsx", line: 3 },
    { name: "Card", file: "src/components/Card.tsx", line: 1 },
  ],
  tokens: [{ name: "--space-4", value: "16px", file: "src/tokens.css" }],
};
const starter = { source: "starter", starterKit: "kit", components: [], tokens: [{ name: "--brand", value: "#0a7", file: "src/index.css" }] };

describe("explore commands", () => {
  it("are found by method and path", () => {
    const names: Array<["GET" | "POST" | "HEAD", string, string]> = [
      ["GET", "/api/explore", "project.explore"],
      ["HEAD", "/api/explore", "project.explore"],
    ];
    for (const [method, path, name] of names) expect(findCommand(method, path)?.name, `${method} ${path}`).toBe(name);
    expect(findCommand("POST", "/api/explore"), "405 Use GET").toBeUndefined();
    expect(findCommand("GET", "/api/explore/x"), "404").toBeUndefined();
  });

  it("check the repo's design system and the starter kit", () => {
    expect(ExploreDesignSystemSchema.safeParse(repo).success).toBe(true);
    expect(ExploreDesignSystemSchema.safeParse(starter).success).toBe(true);
    expect(ExploreDesignSystemSchema.safeParse({ ...starter, tokens: [] }).success, "a repo with no tokens").toBe(true);
    expect(ExploreDesignSystemSchema.safeParse({ ...starter, starterKit: undefined }).success, "starter names its kit").toBe(false);
    expect(ExploreDesignSystemSchema.safeParse({ ...starter, starterKit: "other" }).success).toBe(false);
    expect(ExploreDesignSystemSchema.safeParse({ ...repo, source: "elsewhere" }).success).toBe(false);
    expect(
      ExploreDesignSystemSchema.safeParse({ ...repo, components: [{ name: "Button", file: "src/components/Button.tsx", line: 0 }] }).success,
      "1-based",
    ).toBe(false);
    expect(ExploreDesignSystemSchema.safeParse({ ...repo, components: [{ name: 3, file: "a.tsx", line: 1 }] }).success).toBe(false);
    expect(ExploreDesignSystemSchema.safeParse({ ...repo, tokens: [{ name: "--x" }] }).success, "a token has a value and a file").toBe(false);
    expect(ExploreDesignSystemSchema.safeParse({ source: "repo" }).success).toBe(false);
  });

  it("check the answer and refuse with an error reply", () => {
    const explore = findCommand("GET", "/api/explore");
    if (!explore) throw new Error("no command for GET /api/explore");
    expect(explore.request.safeParse({}).success).toBe(true);
    expect(explore.response.safeParse({ designSystem: repo }).success).toBe(true);
    expect(explore.response.safeParse({ designSystem: starter }).success).toBe(true);
    expect(explore.response.safeParse({}).success).toBe(false);
    expect(explore.response.safeParse(repo).success, "wrapped in designSystem").toBe(false);
    expect(ErrorReplySchema.safeParse({ ok: false, error: "could not read src/components", reason: "explore-failed" }).success).toBe(true);
    expect(ErrorReplySchema.safeParse({ ok: false, error: "Use GET" }).success).toBe(true);
  });
});
