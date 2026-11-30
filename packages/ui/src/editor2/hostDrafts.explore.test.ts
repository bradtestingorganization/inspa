import type { ExploreDraftRecord } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import { withDrafts } from "./hostDrafts.js";

const record: ExploreDraftRecord = {
  id: "plans",
  parent: null,
  intent: { asked: "Plans page", references: [] },
  fidelity: "lo-fi",
  createdAt: "2026-11-30T11:00:00Z",
  files: ["intent.md", "A.tsx"],
};
const page = "/__inspa/component?name=Plans&file=.inspa%2Fexplore%2Fs--plans--1%2FA.tsx&single=1";

describe("explore draft frames (#315)", () => {
  it("load the render's page from the app, not from inspa's own origin", () => {
    const { frames } = withDrafts([], [], [record], "http://localhost:5173/", { plans: page });
    expect(frames.find((f) => f.id === "explore:plans")?.src).toBe(`http://localhost:5173${page}`);
  });

  it("have no page while the app is not up or the draft has not rendered", () => {
    expect(withDrafts([], [], [record], null, { plans: page }).frames[0]?.src).toBeNull();
    expect(withDrafts([], [], [record], "http://localhost:5173/", {}).frames[0]?.src).toBeNull();
  });
});
