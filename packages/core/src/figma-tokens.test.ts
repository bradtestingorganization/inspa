import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FIGMA_API, type FigmaFetch } from "./figma-import.js";
import { acceptTokenProposals, fetchFigmaVariables, figmaTokenProposalsFor, figmaVariableToCssName, type FigmaVariablesResponse } from "./figma-tokens.js";
import { createSession, type Session } from "./session/session.js";

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const TOKEN = ["test", "figma", "token"].join("-");

const TOKENS_CSS = `:root {
  --color-brand: #2448d8;
  --color-ink: #1c1b18;
  --color-accent: var(--color-brand);
  --space-2: 8px;
  --space-4: 16px;
  --radius-sm: 4px;
  --font-body: Inter;
}
`;

const rgb = (hex: string) => ({ r: parseInt(hex.slice(1, 3), 16) / 255, g: parseInt(hex.slice(3, 5), 16) / 255, b: parseInt(hex.slice(5, 7), 16) / 255, a: 1 });

/** Ten Figma variables: 3 new, 2 changed, 1 conflict, 4 the same as the repo. */
function tenVariables(): FigmaVariablesResponse {
  const defs: Array<[string, "COLOR" | "FLOAT" | "STRING", unknown]> = [
    ["color/brand", "COLOR", rgb("#2448d8")],
    ["color/ink", "COLOR", rgb("#111111")],
    ["color/accent", "COLOR", rgb("#ff3366")],
    ["color/danger", "COLOR", rgb("#c0392b")],
    ["space/2", "FLOAT", 8],
    ["space/4", "FLOAT", 20],
    ["space/8", "FLOAT", 32],
    ["radius/sm", "FLOAT", 4],
    ["radius/lg", "FLOAT", 12],
    ["font/body", "STRING", "Inter"],
  ];
  const variables: FigmaVariablesResponse["meta"]["variables"] = {};
  defs.forEach(([name, resolvedType, value], i) => {
    variables[`v:${i}`] = { id: `v:${i}`, name, resolvedType, variableCollectionId: "c:1", valuesByMode: { "m:light": value as never, "m:dark": 0 as never } };
  });
  return { meta: { variables, variableCollections: { "c:1": { id: "c:1", name: "Tokens", defaultModeId: "m:light" } } } };
}

let dir: string;
let root: string;
let s: Session;

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-figma-tokens-"));
  root = path.join(dir, "work");
  execFileSync("git", ["init", "--quiet", "-b", "main", root]);
  sh(root, "config", "user.email", "designer@example.com");
  sh(root, "config", "user.name", "Dee Signer");
  sh(root, "config", "commit.gpgsign", "false");
  writeFileSync(path.join(root, ".gitignore"), ".inspa/\n");
  mkdirSync(path.join(root, "src"), { recursive: true });
  writeFileSync(path.join(root, "src/tokens.css"), TOKENS_CSS);
  sh(root, "add", ".");
  sh(root, "commit", "--quiet", "-m", "init");
  s = await createSession(root, { name: "Figma tokens" });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("Figma variables as token proposals (#557, P1-1)", () => {
  it("names a variable as a CSS custom property", () => {
    expect(figmaVariableToCssName("color/brand/primary")).toBe("--color-brand-primary");
    expect(figmaVariableToCssName("Space / Large Gap")).toBe("--space-large-gap");
    expect(figmaVariableToCssName("color/brandPrimary")).toBe("--color-brand-primary");
  });

  it("reads variables with GETs only and the user's token", async () => {
    const calls: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
    const fetch: FigmaFetch = async (url, init) => {
      calls.push({ url, ...init });
      return { ok: true, status: 200, json: async () => tenVariables(), arrayBuffer: async () => new ArrayBuffer(0) };
    };
    const vars = await fetchFigmaVariables("AbC123xyz", { token: TOKEN, fetch });
    expect(Object.keys(vars.meta.variables)).toHaveLength(10);
    expect(calls).toEqual([{ url: `${FIGMA_API}/v1/files/AbC123xyz/variables/local`, method: "GET", headers: { "X-Figma-Token": TOKEN } }]);
    await expect(fetchFigmaVariables("AbC123xyz", { token: "", fetch })).rejects.toMatchObject({ code: "no-token" });
  });

  it("a fixture with 10 variables shows 3 new, 2 changed and 1 conflict", () => {
    const proposals = figmaTokenProposalsFor(root, tenVariables());
    const by = (status: string) => proposals.filter((p) => p.status === status).map((p) => p.name);
    expect(proposals).toHaveLength(10);
    expect(by("new")).toEqual(["--color-danger", "--radius-lg", "--space-8"]);
    expect(by("changed")).toEqual(["--color-ink", "--space-4"]);
    expect(by("conflict")).toEqual(["--color-accent"]);
    expect(by("same")).toEqual(["--color-brand", "--font-body", "--radius-sm", "--space-2"]);
    expect(proposals.find((p) => p.name === "--space-4")).toMatchObject({ value: "20px", current: "16px" });
    expect(proposals.find((p) => p.name === "--color-danger")).toMatchObject({ value: "#c0392b" });
  });

  it("accepting two writes exactly those two to the token file, as one session step", async () => {
    const proposals = figmaTokenProposalsFor(root, tenVariables());
    const before = readFileSync(path.join(root, "src/tokens.css"), "utf8").split("\n");
    const res = await acceptTokenProposals(s, proposals, ["--color-danger", "--space-4"]);
    const after = readFileSync(path.join(root, "src/tokens.css"), "utf8").split("\n");

    expect(res.files).toEqual(["src/tokens.css"]);
    expect(after.filter((l) => !before.includes(l))).toEqual(["  --color-danger: #c0392b;", "  --space-4: 20px;"]);
    expect(before.filter((l) => !after.includes(l))).toEqual(["  --space-4: 16px;"]);
    // One step on the session branch, touching only the tokens file.
    expect(s.checkpoints).toHaveLength(2);
    expect(sh(root, "diff", "--name-only", `${s.checkpoints[0]!.sha}`, `${res.step.sha}`)).toBe("src/tokens.css");
    expect(res.step.summary).toBe("Tokens from Figma: --color-danger, --space-4");
  });

  it("refuses to accept a conflict and writes nothing", async () => {
    const proposals = figmaTokenProposalsFor(root, tenVariables());
    await expect(acceptTokenProposals(s, proposals, ["--color-danger", "--color-accent"])).rejects.toThrow(/conflicts/);
    expect(readFileSync(path.join(root, "src/tokens.css"), "utf8")).toBe(TOKENS_CSS);
  });
});
