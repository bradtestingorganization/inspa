// Screen runs (#1138, SR-2): `POST /api/edit` takes `screen: { route, page?, own? }`; page and own are only hints.
import { describe, expect, it } from "vitest";
import { parseEditRequest, parseScreenRequest } from "./request.js";

describe("parseScreenRequest", () => {
  it("keeps the route and the in-project own files", () => {
    expect(parseScreenRequest({ route: "/projects", page: "src/App.tsx", own: ["./src/a.tsx", "/etc/passwd", "../x.ts", "src\\b.tsx", 3] })).toEqual({
      route: "/projects",
      own: ["src/a.tsx", "src/b.tsx"],
    });
  });

  it("drops a malformed screen", () => {
    expect(parseScreenRequest({ route: "projects" })).toBeUndefined();
    expect(parseScreenRequest("/projects")).toBeUndefined();
    expect(parseScreenRequest(undefined)).toBeUndefined();
  });
});

describe("parseEditRequest with a screen", () => {
  it("takes a screen with no selection, and records its route", () => {
    const input = parseEditRequest(JSON.stringify({ prompt: "louder", screen: { route: "/projects" } }));
    expect(input).toMatchObject({ selection: { src: "" }, screen: { route: "/projects" }, route: "/projects", prompt: "louder" });
  });

  it("still needs a selection without a screen", () => {
    expect(() => parseEditRequest(JSON.stringify({ prompt: "louder" }))).toThrow(/selection is required/);
  });
});
