import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseTokenRename, planTokenRename, renameToken, renameTokenInText, TokenRenameError, tokenRenameStepPrompt } from "./rename-token.js";

const TOKENS_CSS = `/* --space-1 is the smallest step */
:root {
  --space-1: 4px;
  --space-10: 40px;
  --space-1-half: 6px;
  --color-ink: #111;
  --gap: var(--space-1);
}
:root[data-theme="dark"] {
  --space-1: 5px;
}
`;

let dir = "";
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

function project(files: Record<string, string>): string {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-rename-token-"));
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    writeFileSync(path.join(dir, f), text);
  }
  return dir;
}
const read = (f: string) => readFileSync(path.join(dir, f), "utf8");

describe("parseTokenRename", () => {
  it("accepts two token names", () => {
    expect(parseTokenRename({ from: "--blue-2", to: " --color-accent " })).toEqual({ from: "--blue-2", to: "--color-accent" });
  });
  it.each([
    [{ from: "--a", to: "b" }, "invalid"],
    [{ from: "--a", to: "--a b" }, "invalid"],
    [{ from: "a", to: "--b" }, "invalid"],
    [{ from: "--a", to: "--a" }, "same"],
    [null, "invalid"],
  ])("refuses %j", (raw, reason) => {
    try {
      parseTokenRename(raw);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(TokenRenameError);
      expect((e as TokenRenameError).reason).toBe(reason);
    }
  });
});

describe("renameTokenInText", () => {
  it("renames whole names only: --space-1 never touches --space-10 or --space-1-half", () => {
    const out = renameTokenInText(TOKENS_CSS, { from: "--space-1", to: "--space-xs" }, "tokens.css");
    expect(out).toContain("--space-xs: 4px;");
    expect(out).toContain("--space-10: 40px;");
    expect(out).toContain("--space-1-half: 6px;");
    expect(out).toContain("--gap: var(--space-xs);");
    expect(out).toContain("--space-xs: 5px;");
    expect(out).toContain("/* --space-xs is the smallest step */");
  });
  it("renames quoted bare names in JSON and TS, not in CSS", () => {
    const r = { from: "--space-1", to: "--space-xs" };
    expect(renameTokenInText(`{ "space-1": "4px", "space-10": "40px" }`, r, "tokens.json")).toBe(`{ "space-xs": "4px", "space-10": "40px" }`);
    expect(renameTokenInText(`t['space-1'] + t["space-10"] + "var(--space-1)"`, r, "a.ts")).toBe(`t['space-xs'] + t["space-10"] + "var(--space-xs)"`);
    expect(renameTokenInText(`.x { content: "space-1"; }`, r, "a.css")).toBe(`.x { content: "space-1"; }`);
  });
});

describe("renameToken", () => {
  const files = () => ({
    "src/tokens.css": TOKENS_CSS,
    "src/tokens.json": `{\n  "space-1": "4px",\n  "space-10": "40px"\n}\n`,
    "src/Card.css": `.card { padding: var(--space-1); margin: var(--space-10); }\n`,
    "src/theme.ts": `export const theme = {\n  pad: "var(--space-1)",\n  big: "var(--space-10)",\n};\nexport const raw = tokens["space-1"];\n`,
  });

  it("previews every changed line, then rewrites the definition and every CSS, TS and JSON reference", async () => {
    const root = project(files());
    const plan = planTokenRename(root, { from: "--space-1", to: "--space-xs" });
    expect(plan.truncated).toBe(false);
    expect(plan.files).toEqual(["src/Card.css", "src/theme.ts", "src/tokens.css", "src/tokens.json"]);
    expect(plan.changes).toContainEqual({
      file: "src/Card.css",
      line: 1,
      before: ".card { padding: var(--space-1); margin: var(--space-10); }",
      after: ".card { padding: var(--space-xs); margin: var(--space-10); }",
    });
    expect(plan.changes.filter((c) => c.file === "src/tokens.css").map((c) => c.line)).toEqual([1, 3, 7, 10]);
    expect(read("src/Card.css")).toContain("var(--space-1)"); // the preview writes nothing

    const result = await renameToken(root, { from: "--space-1", to: "--space-xs" });
    expect(result.count).toBe(plan.changes.length);
    expect(read("src/Card.css")).toBe(".card { padding: var(--space-xs); margin: var(--space-10); }\n");
    expect(read("src/theme.ts")).toContain(`pad: "var(--space-xs)"`);
    expect(read("src/theme.ts")).toContain(`big: "var(--space-10)"`);
    expect(read("src/theme.ts")).toContain(`tokens["space-xs"]`);
    expect(JSON.parse(read("src/tokens.json"))).toEqual({ "space-xs": "4px", "space-10": "40px" });
    expect(read("src/tokens.css")).toContain("--space-10: 40px;");
    expect(tokenRenameStepPrompt(result)).toBe("Design system: renamed --space-1 → --space-xs (4 files)");
  });

  it("refuses unknown, taken and in-use names, changing nothing", async () => {
    const root = project({ ...files(), "src/Other.css": `.o { color: var(--color-brand); }\n` });
    const reason = async (from: string, to: string) => {
      try {
        await renameToken(root, { from, to });
        return "ok";
      } catch (e) {
        return (e as TokenRenameError).reason;
      }
    };
    expect(await reason("--nope", "--x")).toBe("not-found");
    expect(await reason("--space-1", "--space-10")).toBe("taken");
    expect(await reason("--space-1", "--color-brand")).toBe("taken"); // used, though not defined
    expect(read("src/Card.css")).toContain("var(--space-1)");
  });

  it("refuses, not partly, when more lines would change than the cap", async () => {
    const root = project(files());
    const plan = planTokenRename(root, { from: "--space-1", to: "--space-xs" }, 3);
    expect(plan.truncated).toBe(true);
    expect(plan.changes).toHaveLength(3);
    await expect(renameToken(root, { from: "--space-1", to: "--space-xs" }, 3)).rejects.toMatchObject({ reason: "too-many" });
    expect(read("src/tokens.css")).toBe(TOKENS_CSS);
  });

  it("renames a nested JSON token's key and its aliases, but refuses moving it out of its group (#1505)", async () => {
    const json = `{ "color": { "ink": "#111", "text": { "$value": "{color.ink}" } } }\n`;
    const root = project({ "tokens.json": json, "a.css": `.a { color: var(--color-ink); }\n` });
    await expect(renameToken(root, { from: "--color-ink", to: "--brand-ink" })).rejects.toMatchObject({ reason: "unsupported" });
    expect(read("a.css")).toContain("var(--color-ink)");
    expect(read("tokens.json")).toBe(json);
    const r = await renameToken(root, { from: "--color-ink", to: "--color-body" });
    expect(r.files.sort()).toEqual(["a.css", "tokens.json"]);
    expect(read("tokens.json")).toBe(`{ "color": { "body": "#111", "text": { "$value": "{color.body}" } } }\n`);
    expect(read("a.css")).toContain("var(--color-body)");
  });
});
