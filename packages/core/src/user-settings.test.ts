import { mkdtemp, readFile, rm, stat, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readAgentProvider, userConfigDir, userSettingsPath, writeAgentProvider } from "./user-settings.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-user-settings-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("userConfigDir (#241)", () => {
  it("is the same folder as the Cloud login: INSPA_CONFIG_DIR, XDG_CONFIG_HOME, APPDATA, ~/.config", () => {
    expect(userConfigDir({ INSPA_CONFIG_DIR: "/x" }, "linux", "/home/a")).toBe("/x");
    expect(userConfigDir({ XDG_CONFIG_HOME: "/xdg" }, "linux", "/home/a")).toBe("/xdg/inspa");
    expect(userConfigDir({ APPDATA: "C:\\Users\\a\\AppData\\Roaming" }, "win32", "C:\\Users\\a")).toBe("C:\\Users\\a\\AppData\\Roaming\\inspa");
    expect(userConfigDir({}, "darwin", "/Users/a")).toBe("/Users/a/.config/inspa");
    expect(userSettingsPath({}, "linux", "/home/a")).toBe("/home/a/.config/inspa/settings.json");
  });
});

describe("readAgentProvider / writeAgentProvider (#241)", () => {
  it("is anthropic with no file; saves a provider readable by the user only, outside any project", async () => {
    const env = { INSPA_CONFIG_DIR: join(dir, "cfg") };
    expect(readAgentProvider({ env })).toMatchObject({ ok: true, provider: { kind: "anthropic" }, saved: false });
    await writeAgentProvider({ kind: "bedrock", region: "eu-west-1" }, { env });
    const file = join(dir, "cfg", "settings.json");
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ schemaVersion: 1, agentProvider: { kind: "bedrock", region: "eu-west-1" } });
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(readAgentProvider({ env })).toEqual({ ok: true, provider: { kind: "bedrock", region: "eu-west-1" }, file, saved: true });
  });

  it("keeps other user settings, and refuses a bad provider without writing", async () => {
    const env = { INSPA_CONFIG_DIR: dir };
    await writeFile(join(dir, "settings.json"), JSON.stringify({ schemaVersion: 1, other: true }));
    await writeAgentProvider({ kind: "vertex", projectId: "acme-design-42", region: "us-east5" }, { env });
    expect(JSON.parse(await readFile(join(dir, "settings.json"), "utf8"))).toMatchObject({ other: true, agentProvider: { kind: "vertex" } });
    await expect(writeAgentProvider({ kind: "vertex", region: "us-east5" }, { env })).rejects.toThrow(/projectId/);
    expect(readAgentProvider({ env })).toMatchObject({ ok: true, provider: { kind: "vertex", projectId: "acme-design-42" } });
  });

  it("reports a broken file or provider as a plain problem, never throws", async () => {
    const env = { INSPA_CONFIG_DIR: join(dir, "c") };
    await mkdir(join(dir, "c"));
    await writeFile(join(dir, "c", "settings.json"), "{ nope");
    const bad = readAgentProvider({ env });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.message).toContain("isn't valid JSON");
    const missing = readAgentProvider({ env, readFile: () => JSON.stringify({ agentProvider: { kind: "azure-openai", endpoint: "https://a.openai.azure.com" } }) });
    expect(missing).toMatchObject({ ok: false, error: { field: "deployment" } });
  });
});
