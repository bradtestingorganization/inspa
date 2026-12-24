/** The page tools open: the designer's app, never Inspa's own window (`.inspa/server.json` holds both addresses). */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeServerInfo } from "../../selection-api.js";
import { appPage } from "./screenshot.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-app-page-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const href = (raw?: string) => String(appPage(root, raw));

describe("appPage", () => {
  it("is the app, not the window around it", async () => {
    await writeServerInfo(root, { url: "http://127.0.0.1:4700", appUrl: "http://127.0.0.1:4701", pid: process.pid });
    expect(href()).toBe("http://127.0.0.1:4701/");
    expect(href("http://127.0.0.1:4700/settings?tab=1#a")).toBe("http://127.0.0.1:4701/settings?tab=1#a");
    expect(href("http://localhost:4700/")).toBe("http://127.0.0.1:4701/");
  });

  it("takes a path alone as a page of the app", async () => {
    expect(appPage(root, "/settings")).toBeUndefined();
    await writeServerInfo(root, { url: "http://127.0.0.1:4700", appUrl: "http://127.0.0.1:4701", pid: process.pid });
    expect(href("/settings?tab=1")).toBe("http://127.0.0.1:4701/settings?tab=1");
    expect(href("//example.com/")).not.toContain("4701");
  });

  it("leaves any other local address alone, and refuses one that isn't local", async () => {
    await writeServerInfo(root, { url: "http://127.0.0.1:4700", appUrl: "http://127.0.0.1:4701", pid: process.pid });
    expect(href("http://localhost:5173/settings")).toBe("http://localhost:5173/settings");
    expect(href("https://example.com/")).toMatch(/^Refusing/);
  });

  it("falls back to the one address an older Inspa wrote, and to nothing when it isn't running", async () => {
    expect(appPage(root, undefined)).toBeUndefined();
    await writeServerInfo(root, { url: "http://127.0.0.1:4700", pid: process.pid });
    expect(href()).toBe("http://127.0.0.1:4700/");
  });
});
