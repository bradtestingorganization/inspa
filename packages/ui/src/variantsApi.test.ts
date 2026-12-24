import { describe, expect, it } from "vitest";
import { createVariantsClient, slugify } from "./variantsApi.js";

describe("slugify / variantBranches", () => {
  it("matches the core slug rules", () => {
    expect(slugify("Dense pill, give me 3 options!")).toBe("dense-pill");
    expect(slugify("!!!")).toBe("variant");
    expect(slugify("a".repeat(50))).toHaveLength(40);
  });
});

describe("variants client: directions and what changed (#188)", () => {
  it("parses plan responses and the per-variant direction, scope flags, diffs and findings", async () => {
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const path = String(input);
      const body =
        path === "/api/variants/plan"
          ? { directions: [{ name: "Compact", changes: ["a", 1] }, { nope: true }], planned: true }
          : {
              plan: { planned: false, note: "fallback" },
              variants: [
                {
                  id: "x-a",
                  branch: "inspa/x-a",
                  url: "http://localhost:1/",
                  direction: { name: "Compact", changes: ["a"] },
                  outsideScope: ["src/tokens.css", 3],
                  diffs: [{ file: "a.tsx", status: "modified", diff: "", added: 1, removed: 0 }, { bad: 1 }],
                  findings: [{ file: "a.tsx", line: 1, kind: "color", value: "#fff" }],
                },
              ],
            };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch;
    const c = createVariantsClient("", fetchImpl);
    expect(await c.plan!({ prompt: "p", n: 1 })).toEqual({ directions: [{ name: "Compact", changes: ["a"] }], planned: true });
    const set = await c.create({ prompt: "p" });
    expect(set.plan).toEqual({ planned: false, note: "fallback" });
    expect(set[0]!.direction).toEqual({ name: "Compact", changes: ["a"] });
    expect(set[0]!.outsideScope).toEqual(["src/tokens.css"]);
    expect(set[0]!.diffs).toHaveLength(1);
    expect(set[0]!.findings).toHaveLength(1);
  });
});
