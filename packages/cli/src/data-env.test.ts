import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { dataEnv } from "./data-env.js";

const registerUrl = pathToFileURL("C:/Program Files/inspa/data/dist/register.js").href;
const yes = { registerUrl, hasLayout: () => true };

describe("dataEnv", () => {
  it("sets the preload and the fixtures folder", () => {
    const e = dataEnv("/proj", {}, yes);
    expect(e.NODE_OPTIONS).toBe(`--import ${registerUrl}`);
    expect(e.NODE_OPTIONS).not.toMatch(/ \S*Program Files/); // spaces are %20 in the URL: no quoting needed
    expect(e.INSPA_DATA_FIXTURES?.replace(/\\/g, "/")).toBe("/proj/inspa/fixtures");
  });
  it("appends to an existing NODE_OPTIONS, once", () => {
    const e = dataEnv("/proj", { NODE_OPTIONS: "--max-old-space-size=4096" }, yes);
    expect(e.NODE_OPTIONS).toBe(`--max-old-space-size=4096 --import ${registerUrl}`);
    expect(dataEnv("/proj", { NODE_OPTIONS: e.NODE_OPTIONS }, yes).NODE_OPTIONS).toBe(e.NODE_OPTIONS);
  });
  it("sets nothing without the new fixtures layout", () => {
    expect(dataEnv("/proj", {}, { registerUrl, hasLayout: () => false })).toEqual({});
    expect(dataEnv("/nonexistent-inspa-proj", {}, { registerUrl })).toEqual({});
  });
  it("accepts a plain path and turns it into a file URL", () => {
    expect(
      dataEnv("/proj", {}, { registerUrl: "C:/Program Files/x/register.js".replace("C:", process.platform === "win32" ? "C:" : "/c"), hasLayout: () => true })
        .NODE_OPTIONS,
    ).toMatch(/--import file:\/\/\/.*Program%20Files/);
  });
});
