import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyLegacyEnv, resetLegacyConfigNotice, resetLegacyEnvWarning, resolveConfigFile } from "./legacy-names.js";
import { loadConfig } from "./context.js";
import { loadCheckRules } from "./guardrails/config-rules.js";
import { parseIgnores } from "./guardrails/rules.js";

const block = (path: string) => {
  const s = readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
  return s.slice(s.indexOf("// ---- applyLegacyEnv"), s.indexOf("// ---- end applyLegacyEnv ----"));
};

describe("applyLegacyEnv (#1641)", () => {
  beforeEach(() => resetLegacyEnvWarning());

  it("reads INSPA_X first and falls back to INPLACE_X, warning once", () => {
    const env: Record<string, string | undefined> = { INPLACE_AGENT: "fake", INPLACE_MODEL: "old", INSPA_MODEL: "new", PATH: "/bin" };
    const warnings: string[] = [];
    expect(applyLegacyEnv(env, (m) => warnings.push(m))).toEqual(["INPLACE_AGENT"]);
    expect(env.INSPA_AGENT).toBe("fake");
    expect(env.INSPA_MODEL).toBe("new");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("INPLACE_AGENT -> INSPA_AGENT");
    applyLegacyEnv({ INPLACE_PREVIEW: "1" }, (m) => warnings.push(m));
    expect(warnings).toHaveLength(1);
  });

  it("does nothing when no old names are set", () => {
    const warnings: string[] = [];
    expect(applyLegacyEnv({ INSPA_AGENT: "fake" }, (m) => warnings.push(m))).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("is the same code in the cloud app and the Vite plugin (one helper, copied where @inspa/core is not a dependency)", () => {
    const core = block("./legacy-names.ts");
    expect(core.length).toBeGreaterThan(200);
    // Inspa Cloud lives outside product/ (the private repo's cloud/); the public source repo has no copy to compare.
    if (existsSync(new URL("../../../../cloud/src/legacy-names.ts", import.meta.url))) expect(block("../../../../cloud/src/legacy-names.ts")).toBe(core);
    expect(block("../../vite-plugin/src/legacy-env.ts")).toBe(core);
  });
});

describe("Design Check ignore comments written before the rename", () => {
  it("still count", () => {
    const code = ["// inplace-ignore-next-line spacing", "<a style={{ padding: 13 }} />", "x; /* inspa-ignore-line */"].join("\n");
    expect(parseIgnores(code).map((d) => [d.form, d.kinds, d.from])).toEqual([["next-line", ["spacing"], 2], ["line", null, 3]]);
  });
});

describe("the team config under its pre-rename name", () => {
  it("is read when inspa.config.json is absent, with one notice; the new file wins when both exist", () => {
    const dir = mkdtempSync(join(tmpdir(), "inspa-legacy-config-"));
    try {
      resetLegacyConfigNotice();
      writeFileSync(join(dir, "inplace.config.json"), JSON.stringify({ contextLines: 7, check: { rules: { spacing: "off", color: "off" } } }));
      const said: string[] = [];
      expect(resolveConfigFile(dir, (m) => said.push(m))).toBe(join(dir, "inplace.config.json"));
      resolveConfigFile(dir, (m) => said.push(m));
      expect(said).toHaveLength(1);
      expect(said[0]).toContain("git mv inplace.config.json inspa.config.json");
      expect(loadConfig(dir).contextLines).toBe(7);
      const rules = loadCheckRules(dir);
      expect(rules.file).toBe(join(dir, "inplace.config.json"));
      expect(rules.rules.rules).toMatchObject({ spacing: "off", color: "off" });
      writeFileSync(join(dir, "inspa.config.json"), JSON.stringify({ contextLines: 3 }));
      expect(resolveConfigFile(dir)).toBe(join(dir, "inspa.config.json"));
      expect(loadConfig(dir).contextLines).toBe(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
