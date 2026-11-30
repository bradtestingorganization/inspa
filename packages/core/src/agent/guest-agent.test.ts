// A guest run's adapter (#198, Decisions › Guest agents): the agent the guest chose, run on the host's machine.
// Every env is passed explicitly, so nothing here reads or changes the test process's INSPA_AGENT.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getGuestAgent, isAgentName } from "./index.js";

let root: string;
let config: string;
/** No INSPA_AGENT, and a user settings folder of its own (no cloud provider saved). */
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "inspa-guest-agent-"));
  config = mkdtempSync(join(tmpdir(), "inspa-guest-agent-config-"));
  env = { INSPA_CONFIG_DIR: config };
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(config, { recursive: true, force: true });
});

const saveHostSettings = (s: object) => {
  mkdirSync(join(root, ".inspa"), { recursive: true });
  writeFileSync(join(root, ".inspa", "settings.json"), JSON.stringify({ schemaVersion: 1, ...s }));
};

describe("getGuestAgent (#198)", () => {
  it("runs the agent the guest chose, whatever the host's own agent is", () => {
    saveHostSettings({ provider: "claude" });
    expect(getGuestAgent(root, "openai", env).name).toBe("openai");
    expect(getGuestAgent(root, " Cursor ", env).name).toBe("cursor");
    expect(getGuestAgent(root, "fake", env).name).toBe("fake");
    expect(getGuestAgent(root, "claude", env).name).toBe("claude");
  });

  it("uses the host's saved model only for the host's own provider; otherwise the provider's default", () => {
    saveHostSettings({ provider: "claude", model: "sonnet" });
    expect(getGuestAgent(root, "claude", env).model).toBe("sonnet");
    // A Claude alias means nothing to Codex: the guest's openai run gets Codex's own default.
    expect(getGuestAgent(root, "openai", env).model).toBeUndefined();
    expect(getGuestAgent(root, "fake", env).model).toBeUndefined();
  });

  it("INSPA_AGENT in the host's env pins every guest run (tests and demos never start a real agent)", () => {
    const pinned = { ...env, INSPA_AGENT: "fake" };
    expect(getGuestAgent(root, "claude", pinned).name).toBe("fake");
    expect(getGuestAgent(root, "openai", pinned).name).toBe("fake");
    expect(getGuestAgent(root, "not-an-agent", pinned).name).toBe("fake");
  });

  it("refuses an agent the host's Inspa can't run", () => {
    expect(() => getGuestAgent(root, "gpt", env)).toThrow(/can't run the agent "gpt".*claude, fake, openai, cursor/);
    expect(isAgentName("gpt")).toBe(false);
    expect(isAgentName(" OpenAI ")).toBe(true);
  });
});
