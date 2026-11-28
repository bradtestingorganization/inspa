import { describe, expect, it } from "vitest";
import { shotUrl } from "./edit-api.js";

describe("shotUrl (#291): step screenshots follow the step's route and data state", () => {
  it("resolves the route against the app URL", () => {
    expect(shotUrl("http://127.0.0.1:5173/", "/invoices?state=empty")).toBe("http://127.0.0.1:5173/invoices?state=empty");
    expect(shotUrl("http://127.0.0.1:5173/", "/settings")).toBe("http://127.0.0.1:5173/settings");
  });
  it("keeps the app URL without a route", () => {
    expect(shotUrl("http://127.0.0.1:5173/", undefined)).toBe("http://127.0.0.1:5173/");
  });
  it("never leaves the app's origin", () => {
    expect(shotUrl("http://127.0.0.1:5173/", "//evil.example/x")).toBe("http://127.0.0.1:5173/");
  });
});
