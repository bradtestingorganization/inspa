import { expect, test } from "vitest";
import type { Design } from "@inspa/protocol";
import type { Frame } from "../doc.js";
import { designLine, whatOf } from "./model.js";

const design = (d: Partial<Design>): Design => ({
  slug: "a",
  name: "A",
  branch: "inspa/a",
  baseRef: "main",
  changes: 0,
  changedPages: [],
  prototypes: 0,
  status: "draft",
  created: "2026-12-01T00:00:00Z",
  lastUsed: "2026-12-01T00:00:00Z",
  ...d,
});
const frames = [{ id: "i", name: "Invoices", route: "/invoices" }] as Frame[];

test("a design's line says its pull request, else what is in it", () => {
  const line = (d: Partial<Design>) => designLine(design(d), frames).text;
  expect(line({})).toBe("No changes yet");
  expect(line({ changes: 3, changedPages: ["/invoices"] })).toBe("3 changes on Invoices");
  expect(line({ changes: 1, changedPages: ["/invoices", "/other"] })).toBe("1 change on 2 pages");
  expect(line({ prototypes: 1 })).toBe("1 prototype, not in your app");
  expect(line({ changes: 3, status: "shipped", pr: { number: 47 } })).toBe("Pull request 47, merged");
});

test("a difference is named in words", () => {
  expect(["h1", "StatusPill", "Main button", "Make it calmer"].map((what) => whatOf({ what }))).toEqual([
    "Heading",
    "Status pill",
    "Main button",
    "Make it calmer",
  ]);
});
