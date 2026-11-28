import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { addLibc, expectedLibc, libcProblems, LOCKFILE } from "./lockfile-libc.mjs";

const linux = (cpu, extra = {}) => ({ version: "1.0.0", cpu: [cpu], optional: true, os: ["linux"], ...extra });

describe("lockfile libc (#199)", () => {
  it("derives libc from the package name and its -musl sibling", () => {
    const keys = new Set(["node_modules/@a/sdk-linux-x64", "node_modules/@a/sdk-linux-x64-musl", "node_modules/b-linux-arm-gnueabihf"]);
    expect(expectedLibc("node_modules/@a/sdk-linux-x64-musl", linux("x64"), keys)).toEqual(["musl"]);
    expect(expectedLibc("node_modules/@a/sdk-linux-x64", linux("x64"), keys)).toEqual(["glibc"]);
    expect(expectedLibc("node_modules/c-linux-x64-gnu", linux("x64"), keys)).toEqual(["glibc"]);
    // No musl counterpart, and upstream declares no libc: leave it alone.
    expect(expectedLibc("node_modules/b-linux-arm-gnueabihf", linux("arm"), keys)).toBeNull();
    // Not a Linux build.
    expect(expectedLibc("node_modules/@a/sdk-darwin-x64-musl", { os: ["darwin"] }, keys)).toBeNull();
  });

  it("adds libc right after os and is idempotent", () => {
    const lock = {
      packages: {
        "": { name: "root" },
        "node_modules/@a/sdk-linux-x64": linux("x64", { license: "MIT" }),
        "node_modules/@a/sdk-linux-x64-musl": linux("x64", { license: "MIT" }),
      },
    };
    expect(libcProblems(lock)).toHaveLength(2);
    expect(addLibc(lock)).toEqual(["node_modules/@a/sdk-linux-x64", "node_modules/@a/sdk-linux-x64-musl"]);
    expect(Object.keys(lock.packages["node_modules/@a/sdk-linux-x64"])).toEqual(["version", "cpu", "optional", "os", "libc", "license"]);
    expect(lock.packages["node_modules/@a/sdk-linux-x64-musl"].libc).toEqual(["musl"]);
    expect(libcProblems(lock)).toEqual([]);
    expect(addLibc(lock)).toEqual([]);
  });

  it("the committed lockfile declares libc, so npm ci installs one Claude SDK binary on Linux", () => {
    const lock = JSON.parse(readFileSync(LOCKFILE, "utf8"));
    expect(libcProblems(lock)).toEqual([]);
    expect(lock.packages["node_modules/@anthropic-ai/claude-agent-sdk-linux-x64"].libc).toEqual(["glibc"]);
    expect(lock.packages["node_modules/@anthropic-ai/claude-agent-sdk-linux-x64-musl"].libc).toEqual(["musl"]);
  });
});
