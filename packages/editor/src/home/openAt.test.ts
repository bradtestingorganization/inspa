import { expect, it } from "vitest";
import type { Frame } from "../doc.js";
import { frameAt } from "./openAt.js";

const frames = ["/", "/invoices", "/invoices/1044?tab=notes", "/invoices?status=paid"].map((route) => ({ id: route, route }) as Frame);

it("finds the screen of a page, a pattern's example, and an address with its query", () => {
  expect(frameAt(frames, "/invoices")?.id).toBe("/invoices");
  expect(frameAt(frames, "/invoices?status=paid")?.id).toBe("/invoices?status=paid");
  expect(frameAt(frames, "/invoices/:id")?.id).toBe("/invoices/1044?tab=notes");
  expect(frameAt(frames, "/customers/:id")).toBeUndefined();
  expect(frameAt(frames, "/invoices/9")).toBeUndefined();
});
