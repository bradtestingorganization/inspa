import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FIGMA_API, type FigmaFetch } from "./figma-import.js";
import {
  acceptTokenProposals,
  fetchFigmaTokenCandidates,
  fetchFigmaVariables,
  figmaCandidateProposalsFor,
  figmaModeToThemeId,
  figmaStyleCandidates,
  figmaTokenProposalsFor,
  figmaVariableToCssName,
  type FigmaVariablesResponse,
} from "./figma-tokens.js";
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

  it("accepting a changed colour keeps the repo's notation (TK-5)", async () => {
    const css = TOKENS_CSS.replace("--color-ink: #1c1b18;", "--color-ink: oklch(0.236 0.006 84.6);");
    writeFileSync(path.join(root, "src/tokens.css"), css);
    sh(root, "commit", "--quiet", "-am", "oklch ink");
    const proposals = figmaTokenProposalsFor(root, tenVariables());
    expect(proposals.find((p) => p.name === "--color-ink")).toMatchObject({ status: "changed", value: "#111111" });
    await acceptTokenProposals(s, proposals, ["--color-ink"]);
    const after = readFileSync(path.join(root, "src/tokens.css"), "utf8");
    expect(after).toBe(css.replace("--color-ink: oklch(0.236 0.006 84.6);", "--color-ink: oklch(0.178 0 84.6);"));
  });

  it("refuses to accept a conflict and writes nothing", async () => {
    const proposals = figmaTokenProposalsFor(root, tenVariables());
    await expect(acceptTokenProposals(s, proposals, ["--color-danger", "--color-accent"])).rejects.toThrow(/conflicts/);
    expect(readFileSync(path.join(root, "src/tokens.css"), "utf8")).toBe(TOKENS_CSS);
  });
});

/** The file's styles, as `GET /v1/files/:key/styles` and `/nodes` answer them. */
const STYLE_LIST = {
  meta: {
    styles: [
      { node_id: "1:1", name: "color/ink", style_type: "FILL" },
      { node_id: "1:2", name: "color/warning", style_type: "FILL" },
      { node_id: "1:3", name: "Heading", style_type: "TEXT" },
      { node_id: "1:4", name: "Card shadow", style_type: "EFFECT" },
      { node_id: "1:5", name: "Hero gradient", style_type: "FILL" },
    ],
  },
};
const STYLE_NODES = {
  nodes: {
    "1:1": { document: { name: "color/ink", fills: [{ type: "SOLID", color: rgb("#111111") }] } },
    "1:2": { document: { name: "color/warning", fills: [{ type: "SOLID", opacity: 0.5, color: rgb("#ff9900") }] } },
    "1:3": { document: { name: "Heading", style: { fontFamily: "Inter", fontWeight: 600, fontSize: 24, lineHeightPx: 32, letterSpacing: 0 } } },
    "1:5": { document: { name: "Hero gradient", fills: [{ type: "GRADIENT_LINEAR" }] } },
  },
};

function fakeFigma(opts: { variables: number | (() => unknown) }) {
  const calls: Array<{ url: string; method: string }> = [];
  const fetch: FigmaFetch = async (url, init) => {
    calls.push({ url, method: init.method });
    const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body, arrayBuffer: async () => new ArrayBuffer(0) });
    if (url.endsWith("/variables/local")) return typeof opts.variables === "number" ? reply(opts.variables, {}) : reply(200, opts.variables());
    if (url.endsWith("/styles")) return reply(200, STYLE_LIST);
    if (url.includes("/nodes?ids=")) return reply(200, STYLE_NODES);
    return reply(404, {});
  };
  return { fetch, calls };
}

describe("Figma styles as token proposals (#557, P1-1)", () => {
  it("turns fill and text styles into candidates; effects and gradients are skipped", () => {
    const nodes = Object.fromEntries(Object.entries(STYLE_NODES.nodes).map(([k, v]) => [k, v.document]));
    const c = figmaStyleCandidates({ styles: STYLE_LIST.meta.styles, nodes: nodes as never });
    expect(c.map((x) => [x.name, x.value])).toEqual([
      ["--color-ink", "#111111"],
      ["--color-warning", "#ff990080"],
      ["--heading-font-family", "Inter"],
      ["--heading-font-size", "24px"],
      ["--heading-font-weight", "600"],
      ["--heading-line-height", "32px"],
    ]);
  });

  it("without the variables endpoint (not Enterprise: 403), styles still come in, with GETs only", async () => {
    const { fetch, calls } = fakeFigma({ variables: 403 });
    const proposals = figmaCandidateProposalsFor(root, await fetchFigmaTokenCandidates("AbC123xyz", { token: TOKEN, fetch }));
    expect(proposals.find((p) => p.name === "--color-ink")).toMatchObject({ status: "changed", current: "#1c1b18", value: "#111111" });
    expect(proposals.find((p) => p.name === "--color-warning")).toMatchObject({ status: "new" });
    expect(proposals.filter((p) => p.name.startsWith("--heading-"))).toHaveLength(4);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    expect(calls.map((c) => c.url.replace(FIGMA_API, ""))).toEqual([
      "/v1/files/AbC123xyz/variables/local",
      "/v1/files/AbC123xyz/styles",
      `/v1/files/AbC123xyz/nodes?ids=${encodeURIComponent("1:1,1:2,1:3,1:5")}`,
    ]);

    const res = await acceptTokenProposals(s, proposals, ["--color-warning", "--heading-font-size"]);
    expect(res.accepted.map((p) => p.name)).toEqual(["--color-warning", "--heading-font-size"]);
    const css = readFileSync(path.join(root, "src/tokens.css"), "utf8");
    expect(css).toContain("--color-warning: #ff990080;");
    expect(css).toContain("--heading-font-size: 24px;");
    expect(css).not.toContain("--heading-line-height");
  });

  it("variables win over a style of the same name", async () => {
    const { fetch } = fakeFigma({ variables: tenVariables });
    const proposals = figmaCandidateProposalsFor(root, await fetchFigmaTokenCandidates("AbC123xyz", { token: TOKEN, fetch }));
    expect(proposals.filter((p) => p.name === "--color-ink")).toHaveLength(1);
    expect(proposals.find((p) => p.name === "--color-ink")?.figma).toBe("color/ink");
    expect(proposals.find((p) => p.name === "--space-8")).toMatchObject({ status: "new" });
    expect(proposals.find((p) => p.name === "--color-warning")).toMatchObject({ status: "new" });
  });

  it("a refused token still says so when styles fail too", async () => {
    const fetch: FigmaFetch = async () => ({ ok: false, status: 403, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) });
    await expect(fetchFigmaTokenCandidates("AbC123xyz", { token: TOKEN, fetch })).rejects.toThrow(/refused the token reading the file's styles/);
  });
});

const THEMED_CSS = `:root {
  --color-bg: #ffffff;
  --color-ink: #1c1b18;
  --space-2: 8px;
}

[data-theme="dark"] {
  --color-bg: #111111;
  --color-ink: #eeeeee;
}
`;

/** Four variables in a Light / Dark collection (Light is the default). */
function themedVariables(): FigmaVariablesResponse {
  const defs: Array<[string, "COLOR" | "FLOAT", unknown, unknown]> = [
    ["color/bg", "COLOR", rgb("#ffffff"), rgb("#111111")], // same in both modes
    ["color/ink", "COLOR", rgb("#1c1b18"), rgb("#dddddd")], // only dark differs
    ["color/line", "COLOR", rgb("#e5e5e5"), rgb("#333333")], // new, with a dark value
    ["space/2", "FLOAT", 8, 8], // same base; the repo has no dark --space-2
  ];
  const variables: FigmaVariablesResponse["meta"]["variables"] = {};
  defs.forEach(([name, resolvedType, light, dark], i) => {
    variables[`v:${i}`] = { id: `v:${i}`, name, resolvedType, variableCollectionId: "c:1", valuesByMode: { "m:l": light as never, "m:d": dark as never } };
  });
  return {
    meta: {
      variables,
      variableCollections: {
        "c:1": {
          id: "c:1",
          name: "Theme",
          defaultModeId: "m:l",
          modes: [
            { modeId: "m:l", name: "Light" },
            { modeId: "m:d", name: "Dark" },
          ],
        },
      },
    },
  };
}

describe("Figma modes as theme values (#557)", () => {
  const useThemed = () => {
    writeFileSync(path.join(root, "src/tokens.css"), THEMED_CSS);
    sh(root, "commit", "--quiet", "-am", "themed tokens");
  };

  it("names a mode as a theme id", () => {
    expect(figmaModeToThemeId("Dark")).toBe("dark");
    expect(figmaModeToThemeId(" High Contrast ")).toBe("high-contrast");
    expect(figmaModeToThemeId("🌙")).toBe("");
  });

  it("a token whose dark value differs is changed; matching modes stay the same", () => {
    useThemed();
    const proposals = figmaTokenProposalsFor(root, themedVariables());
    const by = (name: string) => proposals.find((p) => p.name === name);
    expect(by("--color-bg")).toMatchObject({ status: "same", modes: { dark: { value: "#111111", current: "#111111" } } });
    expect(by("--color-ink")).toMatchObject({
      status: "changed",
      value: "#1c1b18",
      current: "#1c1b18",
      modes: { dark: { value: "#dddddd", current: "#eeeeee" } },
    });
    expect(by("--color-line")).toMatchObject({ status: "new", value: "#e5e5e5", modes: { dark: { value: "#333333" } } });
    // No dark --space-2 in the repo, so dark inherits the base; Figma's dark equals its base, so nothing changes.
    expect(by("--space-2")).toMatchObject({ status: "same" });
    expect(by("--space-2")!.modes).toBeUndefined();
  });

  it("a repo with no dark theme ignores Figma's other modes", () => {
    const vars = tenVariables();
    vars.meta.variableCollections["c:1"]!.modes = [
      { modeId: "m:light", name: "Light" },
      { modeId: "m:dark", name: "Dark" },
    ];
    const proposals = figmaTokenProposalsFor(root, vars);
    const count = (status: string) => proposals.filter((p) => p.status === status).length;
    expect([count("new"), count("changed"), count("conflict"), count("same")]).toEqual([3, 2, 1, 4]);
    expect(proposals.every((p) => p.modes === undefined)).toBe(true);
  });

  it("accepting a dark-only change writes exactly the dark line; a new token gets its dark value too", async () => {
    useThemed();
    const proposals = figmaTokenProposalsFor(root, themedVariables());
    const before = readFileSync(path.join(root, "src/tokens.css"), "utf8").split("\n");
    const res = await acceptTokenProposals(s, proposals, ["--color-ink", "--color-line"]);
    const text = readFileSync(path.join(root, "src/tokens.css"), "utf8");
    const after = text.split("\n");
    expect(res.files).toEqual(["src/tokens.css"]);
    expect(res.skippedModes).toEqual([]);
    expect(before.filter((l) => !after.includes(l))).toEqual(["  --color-ink: #eeeeee;"]);
    expect(after.filter((l) => !before.includes(l)).sort()).toEqual(["  --color-ink: #dddddd;", "  --color-line: #333333;", "  --color-line: #e5e5e5;"]);
    // Base in :root, dark in the dark block.
    const cut = text.indexOf('[data-theme="dark"]');
    expect(text.slice(cut)).toContain("--color-ink: #dddddd;");
    expect(text.slice(cut)).toContain("--color-line: #333333;");
    expect(text.slice(0, cut)).toContain("--color-line: #e5e5e5;");
  });

  it("writes a dark value into a separate dark tokens file", async () => {
    writeFileSync(path.join(root, "src/tokens.css"), ":root {\n  --color-ink: #1c1b18;\n}\n");
    writeFileSync(path.join(root, "src/tokens-dark.css"), '[data-theme="dark"] {\n  --color-ink: #eeeeee;\n}\n');
    writeFileSync(path.join(root, "inspa.config.json"), JSON.stringify({ tokens: ["src/tokens.css", "src/tokens-dark.css"] }));
    sh(root, "add", ".");
    sh(root, "commit", "--quiet", "-m", "split tokens");
    const proposals = figmaTokenProposalsFor(root, themedVariables());
    expect(proposals.find((p) => p.name === "--color-ink")).toMatchObject({ status: "changed", modes: { dark: { value: "#dddddd", current: "#eeeeee" } } });
    const res = await acceptTokenProposals(s, proposals, ["--color-ink"]);
    expect(res.files).toEqual(["src/tokens-dark.css"]);
    expect(res.skippedModes).toEqual([]);
    expect(readFileSync(path.join(root, "src/tokens.css"), "utf8")).toBe(":root {\n  --color-ink: #1c1b18;\n}\n");
    expect(readFileSync(path.join(root, "src/tokens-dark.css"), "utf8")).toBe('[data-theme="dark"] {\n  --color-ink: #dddddd;\n}\n');
  });
});

describe("Figma values that would break out of the tokens file (#1325)", () => {
  /** Values a shared Figma file could hold that end the declaration and write CSS of their own. */
  const UNSAFE = ["Inter; } body { display: none } :root { --y: z", "Inter }", "Inter {", "Inter */", "Inter /* x", "Inter\n--y: z"];

  /** One STRING variable in a Light / Dark collection. */
  const stringVariable = (name: string, light: string, dark: string): FigmaVariablesResponse => ({
    meta: {
      variables: { "v:0": { id: "v:0", name, resolvedType: "STRING", variableCollectionId: "c:1", valuesByMode: { "m:l": light, "m:d": dark } } },
      variableCollections: {
        "c:1": {
          id: "c:1",
          name: "Theme",
          defaultModeId: "m:l",
          modes: [
            { modeId: "m:l", name: "Light" },
            { modeId: "m:d", name: "Dark" },
          ],
        },
      },
    },
  });

  const useThemedFont = () => {
    writeFileSync(path.join(root, "src/tokens.css"), THEMED_CSS.replace("--space-2: 8px;", "--space-2: 8px;\n  --font-body: Inter;"));
    sh(root, "commit", "--quiet", "-am", "themed tokens with a font");
    return readFileSync(path.join(root, "src/tokens.css"), "utf8");
  };

  it.each(UNSAFE)("refuses a changed token whose value is %j and writes nothing", async (value) => {
    const vars = tenVariables();
    const font = Object.values(vars.meta.variables).find((v) => v.name === "font/body")!;
    font.valuesByMode["m:light"] = value;
    const fromFigma = figmaTokenProposalsFor(root, vars);
    expect(fromFigma.find((p) => p.name === "--font-body")).toMatchObject({ status: "changed", value, current: "Inter" });
    await expect(acceptTokenProposals(s, fromFigma, ["--font-body", "--color-danger"])).rejects.toThrow(/--font-body.*Nothing was written/s);
    expect(readFileSync(path.join(root, "src/tokens.css"), "utf8")).toBe(TOKENS_CSS);
    expect(s.checkpoints).toHaveLength(1);
  });

  it.each(UNSAFE)("refuses a mode value %j on a token whose base is unchanged and writes nothing", async (value) => {
    const before = useThemedFont();
    const proposals = figmaTokenProposalsFor(root, stringVariable("font/body", "Inter", value));
    const p = proposals.find((x) => x.name === "--font-body")!;
    expect(p).toMatchObject({ status: "changed", value: "Inter", current: "Inter", modes: { dark: { value } } });
    await expect(acceptTokenProposals(s, proposals, ["--font-body"])).rejects.toThrow(/dark value for --font-body.*Nothing was written/s);
    expect(readFileSync(path.join(root, "src/tokens.css"), "utf8")).toBe(before);
    expect(s.checkpoints).toHaveLength(1);
  });

  it.each(UNSAFE)("refuses a new token whose value is %j and writes nothing", async (value) => {
    const proposals = figmaTokenProposalsFor(root, stringVariable("font/display", value, "Inter"));
    expect(proposals.find((p) => p.name === "--font-display")).toMatchObject({ status: "new", value });
    await expect(acceptTokenProposals(s, proposals, ["--font-display"])).rejects.toThrow(/--font-display.*Nothing was written/s);
    expect(readFileSync(path.join(root, "src/tokens.css"), "utf8")).toBe(TOKENS_CSS);
    expect(s.checkpoints).toHaveLength(1);
  });

  it("still writes a safe STRING value, base and dark", async () => {
    useThemedFont();
    const proposals = figmaTokenProposalsFor(root, stringVariable("font/body", "Inter, sans-serif", '"Inter Dark", serif'));
    const res = await acceptTokenProposals(s, proposals, ["--font-body"]);
    const text = readFileSync(path.join(root, "src/tokens.css"), "utf8");
    expect(res.files).toEqual(["src/tokens.css"]);
    const cut = text.indexOf('[data-theme="dark"]');
    expect(text.slice(0, cut)).toContain("--font-body: Inter, sans-serif;");
    expect(text.slice(cut)).toContain('--font-body: "Inter Dark", serif;');
  });
});
