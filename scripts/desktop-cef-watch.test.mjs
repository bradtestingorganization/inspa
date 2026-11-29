import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CARGO_TOML, check, crateLink, reqMajor, stableVersions, tauriMajor } from "./desktop/cef-watch.mjs";

// Canned crates.io and GitHub answers, in the shapes the real APIs return (probed 29 Nov 2026).
const CARGO = 'tauri-build = { version = "2.7", features = [] }\ntauri = { version = "2.12", features = [] }\n';
const crateJson = (nums) => ({
  crate: { name: "tauri-runtime-cef", newest_version: nums[0]?.num ?? nums[0], max_stable_version: null },
  versions: nums.map((v) => (typeof v === "string" ? { num: v, yanked: false } : v)),
});
const depsJson = (tauriReq) => ({
  dependencies: [
    { crate_id: "cef", req: "=154.5.0", kind: "normal" },
    { crate_id: "tauri", req: tauriReq, kind: "normal" },
    { crate_id: "tauri-runtime", req: tauriReq.replace("^", "~"), kind: "normal" },
  ],
});
const response = (status, json) => ({ status, json: async () => json });

/** A fetch that answers from a URL-suffix map, records each URL, and 404s the rest. */
function fakeFetch(routes) {
  const calls = [];
  const fetch = async (url) => {
    calls.push(url);
    for (const [suffix, answer] of Object.entries(routes)) {
      if (url.endsWith(suffix)) {
        if (answer instanceof Error) throw answer;
        return answer;
      }
    }
    return response(404, { errors: [{ detail: "not found" }] });
  };
  return { fetch, calls };
}

describe("cef-watch (#226)", () => {
  it("no crate: not stable yet", async () => {
    const { fetch } = fakeFetch({});
    const v = await check({ fetch, cargoToml: CARGO });
    expect(v.status).toBe("not-stable");
    expect(v.line).toBe("not stable yet");
    expect(v.reason).toMatch(/no tauri-runtime-cef crate/);
  });

  it("prereleases only: not stable yet, and the dependencies are not fetched", async () => {
    const { fetch, calls } = fakeFetch({
      "/crates/tauri-runtime-cef": response(200, crateJson(["3.0.0-alpha.7", "3.0.0-alpha.6", "3.0.0-alpha.0"])),
    });
    const v = await check({ fetch, cargoToml: CARGO });
    expect(v).toMatchObject({ status: "not-stable", line: "not stable yet", newest: "3.0.0-alpha.7" });
    expect(v.reason).toMatch(/only prereleases/);
    expect(calls).toHaveLength(1);
  });

  it("a stable version for the shell's tauri major: stable, with the release link", async () => {
    const { fetch } = fakeFetch({
      "/crates/tauri-runtime-cef": response(200, crateJson(["2.1.0", "2.10.0", "2.10.1-beta.1", { num: "2.11.0", yanked: true }, "2.9.3"])),
      "/crates/tauri-runtime-cef/2.10.0/dependencies": response(200, depsJson("^2.12.0")),
      "/releases/tags/tauri-runtime-cef-v2.10.0": response(200, { html_url: "https://github.com/tauri-apps/tauri/releases/tag/tauri-runtime-cef-v2.10.0", prerelease: false }),
    });
    const v = await check({ fetch, cargoToml: CARGO });
    expect(v).toMatchObject({
      status: "stable",
      line: "stable: 2.10.0",
      version: "2.10.0",
      needsTauri: 2,
      shellMajor: 2,
      link: "https://github.com/tauri-apps/tauri/releases/tag/tauri-runtime-cef-v2.10.0",
    });
  });

  it("a stable version without a GitHub release still says stable, linking crates.io", async () => {
    const { fetch } = fakeFetch({
      "/crates/tauri-runtime-cef": response(200, crateJson(["2.0.0"])),
      "/crates/tauri-runtime-cef/2.0.0/dependencies": response(200, depsJson("^2")),
      "/releases/tags/tauri-runtime-cef-v2.0.0": new TypeError("fetch failed"),
    });
    const v = await check({ fetch, cargoToml: CARGO });
    expect(v).toMatchObject({ status: "stable", version: "2.0.0", link: crateLink("2.0.0") });
  });

  it("a stable version for another tauri major: not stable yet, and says which major it needs", async () => {
    const { fetch } = fakeFetch({
      "/crates/tauri-runtime-cef": response(200, crateJson(["3.0.0", "3.0.0-alpha.7"])),
      "/crates/tauri-runtime-cef/3.0.0/dependencies": response(200, depsJson("^3.0.0")),
    });
    const v = await check({ fetch, cargoToml: CARGO });
    expect(v).toMatchObject({ status: "not-stable", line: "not stable yet", version: "3.0.0", needsTauri: 3, shellMajor: 2 });
    expect(v.reason).toBe("stable tauri-runtime-cef 3.0.0 needs tauri 3; the shell is on tauri 2");
    expect(v.link).toBeUndefined();
  });

  it("a network error: unknown, never a throw", async () => {
    const { fetch } = fakeFetch({ "/crates/tauri-runtime-cef": new TypeError("fetch failed") });
    const v = await check({ fetch, cargoToml: CARGO });
    expect(v).toMatchObject({ status: "unknown", line: "unknown" });
    expect(v.reason).toMatch(/could not be reached \(fetch failed\)/);
  });

  it("a server error or failed dependency lookup: unknown, not a guess", async () => {
    expect((await check({ fetch: fakeFetch({ "/crates/tauri-runtime-cef": response(503, null) }).fetch, cargoToml: CARGO })).status).toBe("unknown");
    const { fetch } = fakeFetch({
      "/crates/tauri-runtime-cef": response(200, crateJson(["2.0.0"])),
      "/crates/tauri-runtime-cef/2.0.0/dependencies": new TypeError("fetch failed"),
    });
    expect(await check({ fetch, cargoToml: CARGO })).toMatchObject({ status: "unknown", version: "2.0.0" });
  });

  it("parses versions and requirements", () => {
    expect(reqMajor("^3.0.0-alpha.6")).toBe(3);
    expect(reqMajor("~2.1")).toBe(2);
    expect(reqMajor(">=2, <3")).toBe(2);
    expect(reqMajor("*")).toBeNull();
    expect(tauriMajor('tauri = "2"\n')).toBe(2);
    expect(tauriMajor('tauri-build = { version = "3.0" }\n')).toBeNull();
    expect(stableVersions(crateJson(["1.2.3", "1.10.0", "1.10.0-rc.1", { num: "9.0.0", yanked: true }]))).toEqual(["1.10.0", "1.2.3"]);
  });

  it("reads the shell's tauri major from the committed Cargo.toml", () => {
    expect(tauriMajor(readFileSync(CARGO_TOML, "utf8"))).toBe(2);
  });
});
