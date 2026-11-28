import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { intentionalAt } from "../edit/mark-intentional.js";
import {
  checkRulesError,
  checkRulesFor,
  globProblem,
  isAllowedValue,
  judgeFinding,
  loadCheckRules,
  NO_CHECK_RULES,
  parseCheckRules,
  resetCheckRulesReports,
  severityFor,
  summarizeCheckRules,
} from "./config-rules.js";
import { applyRules } from "./rules.js";

let root: string;
const write = (p: string, text: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
};
const config = (check: unknown, at = "inspa.config.json") => write(at, JSON.stringify({ tokens: ["src/tokens.css"], check }));

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "inspa-config-rules-")));
  resetCheckRulesReports();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("parseCheckRules: the schema of \"check\" in inspa.config.json (#1496)", () => {
  it("reads rules, ignore and allow", () => {
    const { rules, errors } = parseCheckRules({
      rules: { spacing: "off", radius: "error", color: "warn" },
      ignore: ["src/legacy/**", " src/vendor "],
      allow: [{ kind: "color", value: "#ff0", note: "brand yellow" }, { kind: "spacing", value: "1px" }],
    });
    expect(errors).toEqual([]);
    expect(rules).toEqual({
      rules: { spacing: "off", radius: "error", color: "warn" },
      ignore: ["src/legacy/**", "src/vendor"],
      allow: [{ kind: "color", value: "#ff0", note: "brand yellow" }, { kind: "spacing", value: "1px" }],
    });
  });

  it("every key is optional", () => {
    expect(parseCheckRules({})).toEqual({ rules: { rules: {}, ignore: [], allow: [] }, errors: [] });
  });

  it("names the key in plain words: unknown kind, wrong severity, bad glob, unknown key", () => {
    const bad = (check: unknown) => parseCheckRules(check).errors.join("\n");
    expect(bad({ rules: { spacng: "off" } })).toContain('"check.rules.spacng" is not a kind the check knows (use "color", "spacing"');
    expect(bad({ rules: { spacing: "loud" } })).toBe('"check.rules.spacing" must be "off", "warn", "error" (got "loud")');
    expect(bad({ rules: { spacing: 2 } })).toContain('"check.rules.spacing" must be');
    expect(bad({ ignore: ["src/ok/**", "src/{a,b"] })).toBe('"check.ignore[1]" is a bad glob "src/{a,b": "{" and "}" do not match');
    expect(bad({ ignore: ["../other/**"] })).toContain('"check.ignore[0]" is a bad glob');
    expect(bad({ ignore: ["/abs/**"] })).toContain('"check.ignore[0]" is a bad glob');
    expect(bad({ ignore: [7] })).toContain('"check.ignore[0]" must be a glob string');
    expect(bad({ ignore: "src/legacy/**" })).toContain('"check.ignore" must be an array of globs');
    expect(bad({ allow: [{ kind: "colour", value: "#ff0" }] })).toContain('"check.allow[0].kind" is not a kind the check knows');
    expect(bad({ allow: [{ kind: "color" }] })).toContain('"check.allow[0].value" must be the value as written');
    expect(bad({ allow: [{ kind: "color", value: "#ff0", why: "x" }] })).toContain('"check.allow[0].why" is not a key the check knows');
    expect(bad({ severity: {} })).toContain('"check.severity" is not a key the check knows (use "rules", "ignore" and "allow")');
    expect(bad([])).toContain('"check" must be an object');
  });

  it("one error means the defaults, not half a rules file", () => {
    const { rules, errors } = parseCheckRules({ rules: { spacing: "off", radius: "nope" }, ignore: ["src/legacy/**"] });
    expect(errors).toHaveLength(1);
    expect(rules).toBe(NO_CHECK_RULES);
  });

  it("globProblem accepts what the matcher understands", () => {
    for (const ok of ["src/legacy/**", "src/vendor", "**/*.stories.tsx", "src/{a,b}/*.css", "src/?.css"]) expect(globProblem(ok)).toBeUndefined();
  });
});

describe("loadCheckRules: where the rules are read from", () => {
  it("no config, or a config without a check key, is no rules and no error", () => {
    expect(loadCheckRules(root)).toEqual({ rules: NO_CHECK_RULES, root, errors: [] });
    write("inspa.config.json", JSON.stringify({ tokens: ["src/tokens.css"] }));
    expect(loadCheckRules(root).file).toBeUndefined();
  });

  it("reads the project root's file", () => {
    config({ rules: { spacing: "off" } });
    const loaded = loadCheckRules(root);
    expect(loaded).toMatchObject({ file: join(root, "inspa.config.json"), dir: root, errors: [] });
    expect(loaded.rules.rules).toEqual({ spacing: "off" });
  });

  it("an app without rules of its own uses the nearest file above it, up to the repository top", () => {
    mkdirSync(join(root, ".git"));
    config({ ignore: ["apps/web/src/legacy/**"] });
    write("apps/web/inspa.config.json", JSON.stringify({ components: ["src/ui"] }));
    const loaded = loadCheckRules(join(root, "apps/web"));
    expect(loaded.file).toBe(join(root, "inspa.config.json"));
    // Globs are relative to the config's folder, finding paths to the app.
    expect(judgeFinding(loaded, { file: "src/legacy/Old.tsx", kind: "color", value: "#f00" })).toEqual({ action: "ignore" });
    expect(judgeFinding(loaded, { file: "src/Card.tsx", kind: "color", value: "#f00" })).toEqual({ action: "keep", severity: "error" });
    // ...or to whatever folder the caller says (`inspa check` names files from the repository top).
    expect(judgeFinding(loaded, { file: "apps/web/src/legacy/Old.tsx", kind: "color" }, root)).toEqual({ action: "ignore" });
  });

  it("the app's own rules win over the workspace root's, and nothing above the repository top is read", () => {
    config({ rules: { color: "off" } });
    mkdirSync(join(root, "repo/.git"), { recursive: true });
    write("repo/app/src/x.css", "");
    expect(loadCheckRules(join(root, "repo/app")).file).toBeUndefined();
    config({ rules: { color: "warn" } }, "repo/inspa.config.json");
    config({ rules: { color: "error" } }, "repo/app/inspa.config.json");
    expect(loadCheckRules(join(root, "repo/app")).rules.rules).toEqual({ color: "error" });
  });

  it("a broken file never throws: defaults plus an error that names the key", () => {
    config({ rules: { spacing: "loud" } });
    const loaded = loadCheckRules(root);
    expect(loaded.rules).toBe(NO_CHECK_RULES);
    expect(checkRulesError(loaded)).toBe('Invalid inspa.config.json: "check.rules.spacing" must be "off", "warn", "error" (got "loud")');
    write("inspa.config.json", "{ not json");
    expect(checkRulesError(loadCheckRules(root))).toContain("Invalid inspa.config.json: it is not valid JSON");
  });

  it("checkRulesFor reports a broken file once and goes on with the defaults", () => {
    config({ rules: { spacng: "off" } });
    const said: string[] = [];
    for (let i = 0; i < 3; i++) expect(checkRulesFor(root, (m) => said.push(m)).rules).toBe(NO_CHECK_RULES);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('inspa: Invalid inspa.config.json: "check.rules.spacng" is not a kind the check knows');
    expect(said[0]).toContain("using its defaults");
    // A different mistake is a new report.
    config({ rules: { spacing: "loud" } });
    checkRulesFor(root, (m) => said.push(m));
    expect(said).toHaveLength(2);
    // A logger that throws changes nothing.
    resetCheckRulesReports();
    expect(() =>
      checkRulesFor(root, () => {
        throw new Error("no console");
      }),
    ).not.toThrow();
  });

  it("summarizeCheckRules lists the level of every kind", () => {
    expect(summarizeCheckRules(loadCheckRules(root))).toBeUndefined();
    config({ rules: { spacing: "off", color: "warn" } });
    expect(summarizeCheckRules(loadCheckRules(root))).toMatchObject({ file: "inspa.config.json", levels: { color: "warn", spacing: "off", radius: "warn" } });
  });
});

describe("judging a finding", () => {
  it("severity: the configured level, else the default", () => {
    expect(severityFor(undefined, "color")).toBe("error");
    expect(severityFor(undefined, "spacing")).toBe("warn");
    expect(severityFor({ rules: { color: "warn", spacing: "error" } }, "color")).toBe("warn");
    expect(severityFor({ rules: { color: "warn", spacing: "error" } }, "spacing")).toBe("error");
    expect(severityFor({ rules: {} }, "something-new")).toBe("warn");
  });

  it("allowed values match by colour and by size, for their kind only", () => {
    const rules = { allow: [{ kind: "color" as const, value: "#ff0" }, { kind: "spacing" as const, value: "13px" }] };
    for (const v of ["#FF0", "#ffff00", "rgb(255, 255, 0)", " #ffff00ff "]) expect(isAllowedValue(rules, "color", v)).toBe(true);
    for (const v of ["13px", "13", "0.8125rem"]) expect(isAllowedValue(rules, "spacing", v)).toBe(true);
    expect(isAllowedValue(rules, "color", "#ff1")).toBe(false);
    expect(isAllowedValue(rules, "radius", "13px")).toBe(false);
    expect(isAllowedValue(rules, "spacing", "")).toBe(false);
    expect(isAllowedValue(rules, "spacing", undefined)).toBe(false);
  });

  it("applyRules: inline exceptions first, then ignore, off and allow; what is left carries its level", () => {
    config({ rules: { radius: "off", color: "warn", spacing: "error" }, ignore: ["src/legacy/**"], allow: [{ kind: "color", value: "#ff0" }] });
    const findings = [
      { file: "src/Card.css", line: 2, kind: "color", value: "#ff0000" },
      { file: "src/Card.css", line: 3, kind: "spacing", value: "13px" },
      { file: "src/Card.css", line: 4, kind: "radius", value: "5px" },
      { file: "src/Card.css", line: 5, kind: "color", value: "#ffff00" },
      { file: "src/Card.css", line: 6, kind: "spacing", value: "3px" },
      { file: "src/legacy/Old.css", line: 1, kind: "color", value: "#00ff00" },
    ];
    const contents = { "src/Card.css": ".card {\n  color: #ff0000;\n  padding: 13px;\n  border-radius: 5px;\n  background: #ffff00;\n  margin: 3px; /* inspa-ignore-line */\n}\n" };
    const out = applyRules(findings, { contents, rules: loadCheckRules(root) });
    expect(out.findings).toEqual([
      { ...findings[0], severity: "warn" },
      { ...findings[1], severity: "error" },
    ]);
    expect(out.intentional).toEqual([findings[4]]);
    expect(out.silenced).toEqual([findings[2], findings[3], findings[5]]);
    expect(out.silencedBy).toEqual({ ignore: 1, off: 1, allow: 1 });
  });

  it("applyRules without a rules file, or with a broken one, changes nothing but the inline exceptions", () => {
    const findings = [{ file: "a.css", line: 1, kind: "radius", value: "5px" }];
    expect(applyRules(findings, { contents: {} }).findings).toEqual(findings);
    expect(applyRules(findings, { contents: {}, rules: loadCheckRules(root) }).findings[0]).toBe(findings[0]);
    config({ rules: { radius: "off", nope: "off" } });
    const out = applyRules(findings, { contents: {}, rules: checkRulesFor(root, () => undefined) });
    expect(out.findings).toEqual(findings);
    expect(out.silenced).toEqual([]);
  });
});

describe("the live screen check's lookup (intentionalAt) honours the team rules", () => {
  const SRC = ["export function Card() {", "  return (", "    <div>", '      <p style={{ color: "#ff0000" }}>a</p>', "      {/* inspa-ignore-next-line spacing */}", "      <p style={{ margin: 3 }}>e</p>", "    </div>", "  );", "}", ""].join("\n");

  it("lists an off kind at every element, * for an ignored file, and kind=value for an allowed value", async () => {
    write("src/Card.tsx", SRC);
    write("src/legacy/Old.tsx", SRC);
    config({ rules: { radius: "off" }, ignore: ["src/legacy/**"], allow: [{ kind: "color", value: "#ff0" }] });
    const got = await intentionalAt(root, ["src/Card.tsx:4:7", "src/Card.tsx:6:7", "src/legacy/Old.tsx:4:7"], [
      { src: "src/Card.tsx:4:7", kind: "color", value: "rgb(255, 0, 0)" },
      { src: "src/Card.tsx:4:7", kind: "color", value: "rgb(255, 255, 0)" },
      { src: "src/Card.tsx:4:7", kind: "radius", value: "5px" },
      { src: "src/legacy/Old.tsx:4:7", kind: "color", value: "rgb(0, 255, 0)" },
    ]);
    expect(got).toEqual({
      "src/Card.tsx:4:7": ["radius", "color=rgb(255, 255, 0)"],
      "src/Card.tsx:6:7": ["spacing", "radius"],
      "src/legacy/Old.tsx:4:7": ["*"],
    });
  });

  it("a broken rules file leaves the inline exceptions working", async () => {
    write("src/Card.tsx", SRC);
    config({ rules: { radius: "sometimes" } });
    const warn = console.warn;
    const said: string[] = [];
    console.warn = (m: string) => void said.push(m);
    try {
      expect(await intentionalAt(root, ["src/Card.tsx:4:7", "src/Card.tsx:6:7"])).toEqual({ "src/Card.tsx:6:7": ["spacing"] });
      await intentionalAt(root, ["src/Card.tsx:4:7"]);
    } finally {
      console.warn = warn;
    }
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('"check.rules.radius" must be');
  });
});
