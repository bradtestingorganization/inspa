import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { frameUpdatesFor, hasNodeModules, isDeployedPreview, type FrameUpdatesInput } from "./frame-updates.js";

const vite: FrameUpdatesInput["project"] = { framework: "vite", devScript: { name: "dev", command: "vite" }, packageManager: "npm" };
const preview = "https://preview.example.dev/";

describe("isDeployedPreview (#851)", () => {
  it("is an https: address given with --url", () => {
    expect(isDeployedPreview(preview, "url")).toBe(true);
    expect(isDeployedPreview("https://127.0.0.1:8443", "url")).toBe(true);
  });
  it("is never a dev server: http:, found or started", () => {
    expect(isDeployedPreview("http://localhost:5173", "url")).toBe(false);
    expect(isDeployedPreview(preview, "attached")).toBe(false);
    expect(isDeployedPreview(preview, "started")).toBe(false);
    expect(isDeployedPreview("not a url", "url")).toBe(false);
  });
});

describe("frameUpdatesFor (#851)", () => {
  it("says nothing for a dev server, which hot-reloads", () => {
    expect(frameUpdatesFor({ url: "http://localhost:5173", how: "url", project: vite, hasNodeModules: true })).toBeUndefined();
    expect(frameUpdatesFor({ url: "http://localhost:5173", how: "started", project: vite, hasNodeModules: true })).toBeUndefined();
  });

  it("local: the clone can run its own dev server, named with its command", () => {
    const how = frameUpdatesFor({ url: preview, how: "url", project: { ...vite, packageManager: "pnpm" }, hasNodeModules: true });
    expect(how).toMatchObject({ via: "local", preview: "https://preview.example.dev", command: "pnpm run dev" });
    expect(how!.message).toContain("after the preview is deployed again");
    expect(how!.message).toContain("(pnpm run dev)");
  });

  it.each([
    ["its packages aren't installed", { project: vite, hasNodeModules: false }],
    ["it has no dev script", { project: { ...vite, devScript: null }, hasNodeModules: true }],
    ["its app type isn't recognised", { project: { ...vite, framework: "unknown" as const }, hasNodeModules: true }],
  ])("redeploy when %s", (why, rest) => {
    const how = frameUpdatesFor({ url: preview, how: "url", ...rest });
    expect(how).toMatchObject({ via: "redeploy", preview: "https://preview.example.dev" });
    expect(how!.message).toBe(
      `Edits are saved to this folder. The frame shows https://preview.example.dev, which updates after the preview is deployed again (no local dev server: ${why}).`,
    );
  });

  it("uses no git words (Decisions › No git words)", () => {
    for (const hasNodeModules of [true, false]) {
      const how = frameUpdatesFor({ url: preview, how: "url", project: vite, hasNodeModules })!;
      expect(how.message).not.toMatch(/\b(push|commit|branch|pull|merge|PR)\b/i);
    }
  });
});

describe("hasNodeModules (#851)", () => {
  const repo = join("/", "work", "repo");
  const app = join(repo, "apps", "web");
  it("finds node_modules in the folder or above it, up to the repo's root", () => {
    expect(hasNodeModules(app, (p) => p === join(app, "node_modules"))).toBe(true);
    expect(hasNodeModules(app, (p) => p === join(repo, "node_modules") || p === join(repo, ".git"))).toBe(true);
  });
  it("stops at the repo's root", () => {
    expect(hasNodeModules(app, (p) => p === join(repo, ".git") || p === join("/", "work", "node_modules"))).toBe(false);
    expect(hasNodeModules(app, () => false)).toBe(false);
  });
});
