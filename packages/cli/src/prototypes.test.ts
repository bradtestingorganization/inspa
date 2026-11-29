import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ScreenshotsUnavailableError, type ScreenshotRequest, type Screenshotter } from "@inspa/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { afterPrototypeRun, queuePrototypeShot } from "./prototypes.js";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-proto-shots-"));
  mkdirSync(path.join(root, "inspa/drafts/pricing"), { recursive: true });
  writeFileSync(path.join(root, "inspa/drafts/pricing/A.tsx"), "export default function P() { return null; }\n");
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("queuePrototypeShot (#305)", () => {
  it("shoots the prototype's take from its hidden route into shots/A.png, in the background", async () => {
    const calls: ScreenshotRequest[] = [];
    const shoot: Screenshotter = async (requests) => {
      calls.push(...requests);
      for (const r of requests) writeFileSync(r.pageFile, PNG);
      return requests.map((r) => r.pageFile);
    };
    const queue = queuePrototypeShot(root, "pricing", "http://127.0.0.1:5173/", shoot);
    expect(calls).toHaveLength(0);
    await queue.idle();
    expect(calls.map((c) => c.url)).toEqual(["http://127.0.0.1:5173/__inspa/proto/pricing"]);
    expect(readFileSync(path.join(root, "inspa/drafts/pricing/shots/A.png"))).toEqual(PNG);
  });

  it("without a screenshot browser, the draft stays and nothing throws", async () => {
    const unavailable: Screenshotter = async () => {
      throw new ScreenshotsUnavailableError("no browser");
    };
    await expect(queuePrototypeShot(root, "pricing", "http://127.0.0.1:5173", unavailable).idle()).resolves.toBeUndefined();
    expect(existsSync(path.join(root, "inspa/drafts/pricing/A.tsx"))).toBe(true);
    expect(existsSync(path.join(root, "inspa/drafts/pricing/shots/A.png"))).toBe(false);
  });

  it("ignores a slug that isn't a draft name", async () => {
    let called = false;
    await queuePrototypeShot(root, "../x", "http://127.0.0.1:5173", async () => {
      called = true;
      return [];
    }).idle();
    expect(called).toBe(false);
  });
});

describe("afterPrototypeRun (#305)", () => {
  const recorder = () => {
    const calls: ScreenshotRequest[] = [];
    const shoot: Screenshotter = async (requests) => {
      calls.push(...requests);
      for (const r of requests) writeFileSync(r.pageFile, PNG);
      return requests.map((r) => r.pageFile);
    };
    return { calls, shoot };
  };

  it("a finished run on a server that takes shots writes shots/A.png from the app URL", async () => {
    const { calls, shoot } = recorder();
    const queue = afterPrototypeRun(root, "pricing", "done", { url: "http://127.0.0.1:5173", screenshot: shoot });
    expect(queue).toBeDefined();
    await queue!.idle();
    expect(calls.map((c) => c.url)).toEqual(["http://127.0.0.1:5173/__inspa/proto/pricing"]);
    expect(readFileSync(path.join(root, "inspa/drafts/pricing/shots/A.png"))).toEqual(PNG);
  });

  it("a failed, stopped or unfinished run, or a server without shots, queues nothing", () => {
    const { calls, shoot } = recorder();
    for (const status of ["error", "stopped", "running", undefined]) {
      expect(afterPrototypeRun(root, "pricing", status, { url: "http://127.0.0.1:5173", screenshot: shoot })).toBeUndefined();
    }
    expect(afterPrototypeRun(root, "pricing", "done", undefined)).toBeUndefined();
    expect(calls).toHaveLength(0);
    expect(existsSync(path.join(root, "inspa/drafts/pricing/shots"))).toBe(false);
  });

  it("without a screenshot browser, the run's draft stays and nothing throws", async () => {
    const unavailable: Screenshotter = async () => {
      throw new ScreenshotsUnavailableError("no browser");
    };
    await expect(afterPrototypeRun(root, "pricing", "done", { url: "http://127.0.0.1:5173", screenshot: unavailable })!.idle()).resolves.toBeUndefined();
    expect(existsSync(path.join(root, "inspa/drafts/pricing/A.tsx"))).toBe(true);
    expect(existsSync(path.join(root, "inspa/drafts/pricing/shots/A.png"))).toBe(false);
  });
});
