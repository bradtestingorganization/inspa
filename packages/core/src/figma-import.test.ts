import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listExploreDrafts, readExploreDraft } from "./explore-drafts.js";
import {
  FIGMA_API,
  FigmaImportError,
  fetchFigmaFrame,
  figmaNameKey,
  importFigmaFrame,
  discoverCodeConnect,
  libraryCodeConnect,
  componentRoles,
  figmaFrameToTsx,
  figmaLayerRole,
  mapFigmaFrame,
  type FigmaFetch,
  type FigmaNode,
  type FigmaNodesEntry,
} from "./figma-import.js";
import { createSession, type Session } from "./session/session.js";
import { figmaOnSystemScore } from "./figma-import.js";

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

// Not a real token, and not shaped like one.
const TOKEN = ["test", "figma", "token"].join("-");
const LINK = "https://www.figma.com/design/AbC123xyz/Invoices?node-id=1-2";
const IMAGE_URL = "https://figma-alpha-api.s3.us-west-2.amazonaws.com/images/frame-1-2.png";
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

let n = 0;
const inst = (name: string, componentId: string): FigmaNode => ({
  id: `9:${++n}`,
  name,
  type: "INSTANCE",
  componentId,
  children: [{ id: `9:${++n}`, name: "Label", type: "TEXT", characters: "x" }],
});
const text = (characters: string): FigmaNode => ({ id: `9:${++n}`, name: characters, type: "TEXT", characters });

/** A Figma "Invoices" frame with exactly 20 counted layers: 17 map to the repo's components, 3 don't. */
function invoicesFrame(): FigmaNodesEntry {
  n = 0;
  const row = (): FigmaNode => ({
    id: `9:${++n}`,
    name: "Row",
    type: "FRAME",
    layoutMode: "HORIZONTAL",
    itemSpacing: 12,
    children: [inst("Avatar", "c:avatar"), text("Acme Ltd"), inst("Status pill", "c:pill-overdue"), inst("Button", "c:btn-ghost")],
  });
  return {
    document: {
      id: "1:2",
      name: "Invoices",
      type: "FRAME",
      layoutMode: "VERTICAL",
      itemSpacing: 24,
      children: [
        {
          id: "2:1",
          name: "Header",
          type: "FRAME",
          layoutMode: "HORIZONTAL",
          children: [text("Invoices"), inst("Search", "c:search"), inst("Btn", "c:btn-primary"), inst("Me", "c:avatar")],
        },
        { id: "2:2", name: "Filters", type: "GROUP", children: [inst("Tabs", "c:tabs"), inst("Chip", "c:chip")] },
        { id: "2:3", name: "List", type: "FRAME", layoutMode: "VERTICAL", children: [row(), row(), row()] },
        { id: "2:4", name: "Divider", type: "RECTANGLE" },
        { id: "2:5", name: "Sparkline", type: "VECTOR" },
        inst("Tooltip", "c:tooltip"),
        // A plain frame named after a repo component counts as that component.
        { id: "2:7", name: "Card", type: "FRAME", children: [text("Total due")] },
        inst("Pagination", "c:pagination"),
        inst("Footer link", "c:link"),
      ],
    },
    components: {
      "c:avatar": { key: "k-avatar", name: "Avatar" },
      "c:pill-overdue": { key: "k-pill", name: "State=Overdue", componentSetId: "s:pill" },
      "c:btn-ghost": { key: "k-btn-ghost", name: "Button/Ghost" },
      "c:btn-primary": { key: "k-btn-primary", name: "Button/Primary" },
      "c:search": { key: "k-search", name: "Search field" },
      "c:tabs": { key: "k-tabs", name: "Tabs" },
      "c:chip": { key: "k-chip", name: "Chip" },
      "c:tooltip": { key: "k-tooltip", name: "Tooltip" },
      "c:pagination": { key: "k-pagination", name: "Pagination" },
      "c:link": { key: "k-link", name: "Footer link" },
    },
    componentSets: { "s:pill": { key: "ks-pill", name: "StatusPill" } },
  };
}

const REPO_COMPONENTS = ["Avatar", "StatusPill", "Button", "SearchField", "Tabs", "Chip", "Pagination", "Card", "TextLink"];

/** A fake Figma REST API: records every request and answers from fixtures. Never touches the network. */
function fakeFigma(entry: FigmaNodesEntry) {
  const calls: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
  const reply = (status: number, body: unknown, bytes?: Uint8Array) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    arrayBuffer: async () => (bytes ?? new Uint8Array()).slice().buffer as ArrayBuffer,
  });
  const fetch: FigmaFetch = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers });
    if (url.startsWith(`${FIGMA_API}/v1/files/AbC123xyz/nodes?ids=1%3A2`)) return reply(200, { nodes: { "1:2": entry } });
    if (url.startsWith(`${FIGMA_API}/v1/images/AbC123xyz?ids=1%3A2`)) return reply(200, { images: { "1:2": IMAGE_URL } });
    if (url === IMAGE_URL) return reply(200, null, PNG);
    return reply(404, {});
  };
  return { fetch, calls };
}

let dir: string;
let root: string;
let s: Session;

const write = (f: string, body: string) => {
  mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
  writeFileSync(path.join(root, f), body);
};

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-figma-import-"));
  root = path.join(dir, "work");
  execFileSync("git", ["init", "--quiet", "-b", "main", root]);
  sh(root, "config", "user.email", "designer@example.com");
  sh(root, "config", "user.name", "Dee Signer");
  sh(root, "config", "commit.gpgsign", "false");
  write(".gitignore", ".inspa/\n");
  for (const c of REPO_COMPONENTS) write(`src/components/${c}.tsx`, `export function ${c}() {\n  return <div />;\n}\n`);
  sh(root, "add", ".");
  sh(root, "commit", "--quiet", "-m", "init");
  s = await createSession(root, { name: "Figma import" });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const components = () => REPO_COMPONENTS.map((name) => ({ name, file: `src/components/${name}.tsx`, line: 1 }));

describe("Figma frame on-ramp (#557, FR-20, P1-1)", () => {
  it("names a Figma component by its family", () => {
    expect(figmaNameKey("Button/Primary")).toBe("button");
    expect(figmaNameKey("State=Overdue, Size=L")).toBe("state");
    expect(figmaNameKey(" Status pill ")).toBe("statuspill");
  });

  it("maps a 20-layer fixture frame at least 80% to repo components and lists the rest", () => {
    const mapping = mapFigmaFrame(invoicesFrame(), components(), { "k-search": "SearchField", "k-link": "TextLink" });
    expect(mapping.mapped.length + mapping.unmapped.length).toBe(20);
    expect(mapping.score).toBeGreaterThanOrEqual(0.8);
    expect(mapping.score).toBe(17 / 20);
    expect(mapping.unmapped).toEqual([
      { id: "2:4", name: "Divider", type: "RECTANGLE" },
      { id: "2:5", name: "Sparkline", type: "VECTOR" },
      { id: expect.any(String), name: "Tooltip", type: "INSTANCE" },
    ]);
    const via = Object.fromEntries(mapping.mapped.map((m) => [m.name, `${m.component}:${m.via}`]));
    expect(via).toMatchObject({
      Search: "SearchField:code-connect",
      "Footer link": "TextLink:code-connect",
      "Status pill": "StatusPill:component-set",
      Btn: "Button:component",
      Card: "Card:layer-name",
    });
  });

  it("without Code Connect, falls back to names and lists what it couldn't map", () => {
    const mapping = mapFigmaFrame(invoicesFrame(), components());
    expect(mapping.unmapped.map((l) => l.name)).toEqual(["Divider", "Sparkline", "Tooltip"]);
    // "Footer link" isn't a repo component's exact name; its nearest by name is TextLink, marked as such.
    expect(mapping.mapped.find((l) => l.name === "Footer link")).toMatchObject({ component: "TextLink", via: "layer-name", nearest: true });
    expect(mapping.mapped.filter((l) => l.nearest).map((l) => l.name)).toEqual(["Footer link"]);
    expect(mapping.score).toBe(17 / 20);
  });

  it("lands as a lo-fi explore draft with the frame beside it, git untouched and only GETs sent to Figma", async () => {
    const before = { status: sh(root, "status", "--porcelain"), head: sh(root, "rev-parse", "HEAD") };
    const figma = fakeFigma(invoicesFrame());
    const { draft, mapping } = await importFigmaFrame(root, s.id, LINK, {
      token: TOKEN,
      fetch: figma.fetch,
      by: "Dee Signer",
      codeConnect: { "k-search": "SearchField", "k-link": "TextLink" },
    });

    expect(mapping.score).toBeGreaterThanOrEqual(0.8);
    expect(draft).toMatchObject({ id: "invoices", fidelity: "lo-fi", parent: null, intent: { by: "Dee Signer", references: [LINK] } });
    expect(draft.files).toEqual(["A.tsx", "figma.json", "reference.png"]);
    expect((await listExploreDrafts(root, s.id)).map((d) => d.id)).toEqual(["invoices"]);

    const read = await readExploreDraft(root, s.id, "invoices");
    const tsx = read!.files.get("A.tsx")!.toString("utf8");
    expect(tsx).toContain('import { StatusPill } from "../../../src/components/StatusPill";');
    expect(tsx).toContain("<StatusPill />");
    expect(tsx).toContain("Figma layer not mapped to a component: Sparkline (VECTOR)");
    expect(tsx).toContain("<p>Acme Ltd</p>");
    expect(tsx).not.toMatch(/#[0-9a-f]{3,6}\b/i);
    expect(JSON.parse(read!.files.get("figma.json")!.toString("utf8")).unmapped.map((l: { name: string }) => l.name)).toEqual([
      "Divider",
      "Sparkline",
      "Tooltip",
    ]);
    expect(new Uint8Array(read!.files.get("reference.png")!)).toEqual(PNG);

    // Nothing reached the working tree, the branch or the index.
    expect({ status: sh(root, "status", "--porcelain"), head: sh(root, "rev-parse", "HEAD") }).toEqual(before);
    // One way in: every request was a read.
    expect(figma.calls.length).toBe(3);
    for (const c of figma.calls) expect(c.method).toBe("GET");
    expect(figma.calls.filter((c) => c.url.startsWith(FIGMA_API)).every((c) => c.headers["X-Figma-Token"] === TOKEN)).toBe(true);
    // The token is never sent anywhere but Figma's API.
    expect(figma.calls.find((c) => c.url === IMAGE_URL)!.headers).toEqual({});
  });

  it("scores the import's code the way the check pass scores a step (RN-12): components on-system, raw values raw", () => {
    const tsx = [
      'import { Button } from "../../../src/components/Button";',
      "export default function FigmaFrame() {",
      "  return (",
      '    <div data-figma-layer="Row" style={{ display: "flex", flexDirection: "row", gap: 12 }}>',
      "      <Button />",
      "      <Button />",
      '      <div style={{ padding: "var(--space-2)" }} />',
      "    </div>",
      "  );",
      "}",
    ].join("\n");
    const tokens = { "--space-2": "8px", "--space-3": "12px" };
    const score = figmaOnSystemScore(tsx, [{ name: "Button" }], tokens);
    // The unmapped row's `gap: 12` is the one raw value: 3 of 4 values are on-system.
    expect(score).toEqual({ tokens: 1, components: 2, raw: 1, share: 0.75 });
    // A frame that is all components is fully on-system.
    expect(figmaOnSystemScore("<Button />\n<Button />\n", [{ name: "Button" }])).toEqual({ tokens: 0, components: 2, raw: 0, share: 1 });
  });

  it("keeps the on-system score in figma.json and returns it", async () => {
    write("src/tokens.css", ":root {\n  --space-2: 8px;\n  --space-3: 12px;\n}\n");
    const figma = fakeFigma(invoicesFrame());
    const { draft, mapping, onSystem } = await importFigmaFrame(root, s.id, LINK, {
      token: TOKEN,
      fetch: figma.fetch,
      codeConnect: { "k-search": "SearchField", "k-link": "TextLink" },
    });
    const read = await readExploreDraft(root, s.id, draft.id);
    const tsx = read!.files.get("A.tsx")!.toString("utf8");
    const uses = (tsx.match(/<[A-Z]\w*/g) ?? []).length;
    // Every mapped layer is one component use in the code.
    expect(onSystem.components).toBe(uses);
    expect(onSystem.components).toBe(mapping.mapped.length);
    expect(onSystem.share).toBeGreaterThan(0);
    expect(onSystem.share).toBeLessThanOrEqual(1);
    expect(JSON.parse(read!.files.get("figma.json")!.toString("utf8")).onSystem).toEqual(onSystem);
  });

  it("refuses links without a frame, a missing token, and frames Figma doesn't have", async () => {
    const figma = fakeFigma(invoicesFrame());
    await expect(fetchFigmaFrame("https://example.com/x", { token: TOKEN, fetch: figma.fetch })).rejects.toMatchObject({ code: "bad-link" });
    await expect(fetchFigmaFrame("https://www.figma.com/design/AbC123xyz/Invoices", { token: TOKEN, fetch: figma.fetch })).rejects.toMatchObject({
      code: "bad-link",
    });
    await expect(fetchFigmaFrame(LINK, { token: " ", fetch: figma.fetch })).rejects.toMatchObject({ code: "no-token" });
    await expect(fetchFigmaFrame("https://www.figma.com/design/Other/x?node-id=1-2", { token: TOKEN, fetch: figma.fetch })).rejects.toBeInstanceOf(
      FigmaImportError,
    );
    expect(figma.calls.every((c) => c.method === "GET")).toBe(true);
    expect(await listExploreDrafts(root, s.id)).toEqual([]);
  });
});

describe("Code Connect discovery (#557, FR-20)", () => {
  it("reads figma.connect(Component, url) from *.figma.tsx files, skipping node_modules", () => {
    write(
      "src/components/Button.figma.tsx",
      `import figma from "@figma/code-connect";\nimport { Button } from "./Button";\nfigma.connect(Button, "https://www.figma.com/design/AbC123xyz/Kit?node-id=10-20", { props: {} });\n`,
    );
    write("src/components/Card.figma.tsx", `figma.connect(\n  Card,\n  'https://figma.com/design/AbC123xyz/Kit?node-id=30-40',\n)\n`);
    write("node_modules/x/Fake.figma.tsx", `figma.connect(Fake, "https://www.figma.com/design/AbC123xyz/Kit?node-id=50-60")\n`);
    expect(discoverCodeConnect(root)).toEqual({ "10:20": "Button", "30:40": "Card" });
  });

  it("maps an instance whose component set is Code Connected in the repo", () => {
    write("src/components/Chip.figma.tsx", `figma.connect(Chip, "https://www.figma.com/design/AbC123xyz/Kit?node-id=70-1")\n`);
    const entry: FigmaNodesEntry = {
      document: { id: "1:2", name: "Frame", type: "FRAME", children: [{ id: "5:1", name: "Tag", type: "INSTANCE", componentId: "70:2" }] },
      components: { "70:2": { key: "kv", name: "Size=Small", componentSetId: "70:1" } },
      componentSets: { "70:1": { key: "ks", name: "Tag" } },
    };
    const m = mapFigmaFrame(entry, components(), discoverCodeConnect(root, "AbC123xyz"));
    expect(m.mapped).toEqual([expect.objectContaining({ id: "5:1", component: "Chip", via: "code-connect" })]);
    expect(m.unmapped).toEqual([]);
  });

  it("never maps through a link into another Figma file, even when the node id matches", () => {
    write("src/components/Chip.figma.tsx", `figma.connect(Chip, "https://www.figma.com/design/OtherLib9/Kit?node-id=5-2")\n`);
    expect(discoverCodeConnect(root)).toEqual({ "5:2": "Chip" });
    expect(discoverCodeConnect(root, "AbC123xyz")).toEqual({});
    const entry: FigmaNodesEntry = {
      document: { id: "1:2", name: "Frame", type: "FRAME", children: [{ id: "5:2", name: "Divider", type: "RECTANGLE" }] },
    };
    const m = mapFigmaFrame(entry, components(), discoverCodeConnect(root, "AbC123xyz"));
    expect(m.mapped).toEqual([]);
    expect(m.unmapped.map((l) => l.id)).toEqual(["5:2"]);
  });
});

describe("nearest component by name and structure (#557, PF-Explore)", () => {
  const repo = (files: Record<string, string>) => {
    for (const [name, body] of Object.entries(files)) write(`src/components/${name}.tsx`, body);
    return Object.keys(files).map((name) => ({ name, file: `src/components/${name}.tsx`, line: 1 }));
  };
  const frame = (...children: FigmaNode[]): FigmaNodesEntry => ({ document: { id: "1:2", name: "F", type: "FRAME", children } });
  const box = (width: number, height: number) => ({ absoluteBoundingBox: { width, height } });
  const label = (id: string): FigmaNode => ({ id, name: "Label", type: "TEXT", characters: "Go" });

  it("reads each repo component's root element as its role", () => {
    const comps = repo({
      PayButton: `export function PayButton() {\n  return (\n    <button className="b">Pay</button>\n  );\n}\n`,
      Separator: `export const Separator = () => <hr />;\n`,
      Panel: `export function Panel() {\n  return <div />;\n}\n`,
    });
    expect(componentRoles(root, comps)).toEqual({ PayButton: "button", Separator: "divider" });
  });

  it("reads a layer's role from its shape alone", () => {
    expect(figmaLayerRole({ id: "1", name: "x", type: "RECTANGLE", ...box(320, 1) })).toBe("divider");
    expect(figmaLayerRole({ id: "1", name: "x", type: "RECTANGLE", fills: [{ type: "IMAGE" }] })).toBe("image");
    expect(figmaLayerRole({ id: "1", name: "x", type: "FRAME", ...box(120, 40), children: [label("2")] })).toBe("control");
    expect(figmaLayerRole({ id: "1", name: "x", type: "FRAME", ...box(320, 200), children: [label("2")] })).toBeUndefined();
    expect(figmaLayerRole({ id: "1", name: "x", type: "RECTANGLE", ...box(80, 80) })).toBeUndefined();
  });

  it("maps a layer to the nearest component by name words and synonyms, when its shape agrees", () => {
    const comps = repo({
      PayButton: `export function PayButton() {\n  return <button />;\n}\n`,
      Separator: `export const Separator = () => <hr />;\n`,
      StatusBadge: `export function StatusBadge() {\n  return <span />;\n}\n`,
    });
    const m = mapFigmaFrame(
      frame(
        // "CTA" is a button word, and the 40 px box with one label is a control: PayButton.
        { id: "3:1", name: "CTA / Primary", type: "INSTANCE", componentId: "c:cta", ...box(140, 40), children: [label("3:9")] },
        // "Rule" is a divider word and the 1 px rectangle is a divider: Separator.
        { id: "3:2", name: "Rule", type: "RECTANGLE", ...box(600, 1) },
        // "Overdue pill" shares "pill" (a badge word) with StatusBadge; a span says nothing against it.
        { id: "3:3", name: "Overdue pill", type: "INSTANCE", componentId: "c:pill" },
      ),
      comps,
      {},
      componentRoles(root, comps),
    );
    expect(m.mapped.map((l) => [l.name, l.component, l.via, l.nearest])).toEqual([
      ["CTA / Primary", "PayButton", "layer-name", true],
      ["Rule", "Separator", "layer-name", true],
      ["Overdue pill", "StatusBadge", "layer-name", true],
    ]);
    expect(m.unmapped).toEqual([]);
  });

  it("never maps when the shape contradicts the name, or two components are equally near", () => {
    const comps = repo({
      PayButton: `export function PayButton() {\n  return <button />;\n}\n`,
      HelpLink: `export const HelpLink = () => <a href="/help">Help</a>;\n`,
      HelpCard: `export function HelpCard() {\n  return <section />;\n}\n`,
    });
    const m = mapFigmaFrame(
      frame(
        // Named like a button, but a 1 px rule: a button component would be a wrong guess.
        { id: "4:1", name: "Button line", type: "RECTANGLE", ...box(600, 1) },
        // "Help" is as near to HelpLink as to HelpCard and the shape says nothing: listed, not guessed.
        { id: "4:2", name: "Help", type: "INSTANCE", componentId: "c:help" },
        // A short box with one label agrees with HelpLink's <a>: that breaks the tie.
        { id: "4:3", name: "Help", type: "INSTANCE", componentId: "c:help2", ...box(80, 24), children: [label("4:9")] },
        // No shared words at all.
        { id: "4:4", name: "Sparkline", type: "VECTOR" },
      ),
      comps,
      {},
      componentRoles(root, comps),
    );
    expect(m.mapped.map((l) => [l.id, l.component])).toEqual([["4:3", "HelpLink"]]);
    expect(m.unmapped.map((l) => l.id)).toEqual(["4:1", "4:2", "4:4"]);
  });

  it("never nearest-matches a plain container: structure, not a part", () => {
    const comps = repo({ InvoiceList: `export function InvoiceList() {\n  return <ul />;\n}\n` });
    const m = mapFigmaFrame(
      frame({ id: "5:1", name: "Invoice rows", type: "FRAME", children: [{ id: "5:2", name: "Bar", type: "RECTANGLE", ...box(80, 80) }] }),
      comps,
      {},
      componentRoles(root, comps),
    );
    expect(m.mapped).toEqual([]);
    expect(m.unmapped.map((l) => l.id)).toEqual(["5:2"]);
  });

  it("import keeps the nearest matches in figma.json, marked", async () => {
    write("src/components/TextLink.tsx", `export const TextLink = () => <a href="#">x</a>;\n`);
    const figma = fakeFigma(invoicesFrame());
    const { draft, mapping } = await importFigmaFrame(root, s.id, LINK, { token: TOKEN, fetch: figma.fetch, image: false });
    expect(mapping.mapped.find((l) => l.name === "Footer link")).toMatchObject({ component: "TextLink", nearest: true });
    const read = await readExploreDraft(root, s.id, draft.id);
    const json = JSON.parse(read!.files.get("figma.json")!.toString("utf8"));
    expect(json.mapped.filter((l: { nearest?: boolean }) => l.nearest).map((l: { name: string }) => l.name)).toEqual(["Footer link"]);
    expect(json.unmapped.map((l: { name: string }) => l.name)).toEqual(["Divider", "Sparkline", "Tooltip"]);
  });
});

describe("Code Connect across files: published library components (#557, FR-20)", () => {
  // The frame's file uses two library components: a Badge set and a lone Divider, plus one the token can't read.
  const libraryFrame = (): FigmaNodesEntry => ({
    document: {
      id: "1:2",
      name: "Invoices",
      type: "FRAME",
      children: [
        // Layer names that match no repo component, so only Code Connect can map them.
        { id: "3:1", name: "Overdue marker", type: "INSTANCE", componentId: "33:9" },
        { id: "3:2", name: "Rule", type: "INSTANCE", componentId: "44:1" },
        { id: "3:3", name: "Mystery", type: "INSTANCE", componentId: "55:1" },
        // A remote component whose library link points at a different node: never mapped by id alone.
        { id: "3:4", name: "Lookalike", type: "INSTANCE", componentId: "66:1" },
      ],
    },
    components: {
      "33:9": { key: "lib-badge-red", name: "Tone=Red", componentSetId: "33:1", remote: true },
      "44:1": { key: "lib-divider", name: "Line", remote: true },
      "55:1": { key: "lib-secret", name: "Secret", remote: true },
      "66:1": { key: "lib-other", name: "Other", remote: true },
    },
    componentSets: { "33:1": { key: "lib-badge-set", name: "Tone", remote: true } },
  });

  const libraryFigma = (entry: FigmaNodesEntry) => {
    const base = fakeFigma(entry);
    const meta: Record<string, { file_key: string; node_id: string }> = {
      "component_sets/lib-badge-set": { file_key: "LibKit42", node_id: "100:1" },
      "components/lib-badge-red": { file_key: "LibKit42", node_id: "100:3" },
      "components/lib-divider": { file_key: "LibKit42", node_id: "200:7" },
      "components/lib-other": { file_key: "LibKit42", node_id: "300:1" },
    };
    const fetch: FigmaFetch = async (url, init) => {
      const m = url.match(/^https:\/\/api\.figma\.com\/v1\/(components|component_sets)\/([^/?]+)$/);
      if (m) {
        base.calls.push({ url, method: init.method, headers: init.headers });
        const body = meta[`${m[1]}/${decodeURIComponent(m[2]!)}`];
        // An unreadable library answers 403, as Figma does.
        const status = body ? 200 : 403;
        return { ok: status === 200, status, json: async () => (body ? { meta: body } : {}), arrayBuffer: async () => new ArrayBuffer(0) };
      }
      return base.fetch(url, init);
    };
    return { fetch, calls: base.calls };
  };

  it("maps library instances through the repo's Code Connect links into the library file, with GETs only", async () => {
    write("src/components/Chip.figma.tsx", `figma.connect(Chip, "https://www.figma.com/design/LibKit42/Kit?node-id=100-1")\n`);
    write("src/components/Card.figma.tsx", `figma.connect(Card, "https://www.figma.com/design/LibKit42/Kit?node-id=200-7")\n`);
    // Same node id as the "Other" library component, but in another file: must not match it.
    write("src/components/Tabs.figma.tsx", `figma.connect(Tabs, "https://www.figma.com/design/SomeOther1/Kit?node-id=300-1")\n`);
    const figma = libraryFigma(libraryFrame());
    const { mapping } = await importFigmaFrame(root, s.id, LINK, { token: TOKEN, fetch: figma.fetch, image: false });

    expect(mapping.mapped).toEqual([
      expect.objectContaining({ id: "3:1", component: "Chip", via: "code-connect" }),
      expect.objectContaining({ id: "3:2", component: "Card", via: "code-connect" }),
    ]);
    expect(mapping.unmapped.map((l) => l.name)).toEqual(["Mystery", "Lookalike"]);
    for (const c of figma.calls) expect(c.method).toBe("GET");
    expect(figma.calls.filter((c) => c.url.startsWith(FIGMA_API)).every((c) => c.headers["X-Figma-Token"] === TOKEN)).toBe(true);
    // The set is looked up before its variants, and each key once.
    const lookups = figma.calls.map((c) => c.url).filter((u) => /\/v1\/(components|component_sets)\//.test(u));
    expect(lookups[0]).toBe(`${FIGMA_API}/v1/component_sets/lib-badge-set`);
    expect(new Set(lookups).size).toBe(lookups.length);
  });

  it("sends no library lookups when the repo has no Code Connect links into another file", async () => {
    write("src/components/Chip.figma.tsx", `figma.connect(Chip, "https://www.figma.com/design/AbC123xyz/Kit?node-id=70-1")\n`);
    const figma = libraryFigma(libraryFrame());
    const { mapping } = await importFigmaFrame(root, s.id, LINK, { token: TOKEN, fetch: figma.fetch, image: false });
    expect(figma.calls.map((c) => c.url)).toEqual([`${FIGMA_API}/v1/files/AbC123xyz/nodes?ids=1%3A2`]);
    expect(mapping.mapped).toEqual([]);
  });

  it("libraryCodeConnect returns component key → repo component, and skips keys Figma refuses", async () => {
    const links = [
      { fileKey: "LibKit42", nodeId: "200:7", component: "Card" },
      { fileKey: "LibKit42", nodeId: "999:9", component: "Avatar" },
    ];
    const figma = libraryFigma(libraryFrame());
    expect(await libraryCodeConnect(libraryFrame(), "AbC123xyz", links, { token: TOKEN, fetch: figma.fetch })).toEqual({ "lib-divider": "Card" });
  });
});

describe("figmaFrameToTsx with hostile Figma names (#1280)", () => {
  // Every string here comes from a shared Figma file, so any of them may be written to break out of the draft's code.
  const HOSTILE = [
    'quote " inside',
    'back\\slash and \\" escaped quote',
    'x" data-x={globalThis.pwned = 1} y="',
    "{braces} and {globalThis.pwned = 1}",
    "ends */ a comment {globalThis.pwned = 1} /* again",
    "</p></div>{globalThis.pwned = 1}<div>",
    "<script>alert(1)</script> & &amp; > <",
    "back`tick` ${globalThis.pwned = 1}",
    "new\nline\r\nand\u2028separator",
    "**/ star slash",
    "trailing star *",
  ];
  const BENIGN = HOSTILE.map((_, i) => `Layer ${i}`);

  /** One frame that puts each name in every place the generator writes one: unmapped layer, container, text, header. */
  const frame = (names: readonly string[]): { entry: FigmaNodesEntry; mapping: Parameters<typeof figmaFrameToTsx>[1] } => {
    const kids: FigmaNode[] = names.map((n, i) => ({
      id: `row-${i}`,
      name: n,
      type: "FRAME",
      layoutMode: "HORIZONTAL",
      itemSpacing: 8,
      children: [
        { id: `miss-${i}`, name: n, type: "VECTOR" },
        { id: `text-${i}`, name: "Label", type: "TEXT", characters: n },
        { id: `text-name-${i}`, name: n, type: "TEXT" },
        { id: `hit-${i}`, name: n, type: "INSTANCE" },
      ],
    }));
    const entry: FigmaNodesEntry = { document: { id: "0:1", name: names.join(" | "), type: "FRAME", children: kids } };
    return {
      entry,
      mapping: {
        mapped: names.map((n, i) => ({
          id: `hit-${i}`,
          name: n,
          type: "INSTANCE",
          component: "Button",
          file: "src/components/Button.tsx",
          via: "layer-name" as const,
        })),
        unmapped: names.map((n, i) => ({ id: `miss-${i}`, name: n, type: "VECTOR" })),
        score: 0.5,
      },
    };
  };

  const parse = (tsx: string) => ts.createSourceFile("A.tsx", tsx, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const diagnostics = (tsx: string) =>
    (ts.transpileModule(tsx, { fileName: "A.tsx", reportDiagnostics: true, compilerOptions: { jsx: ts.JsxEmit.Preserve } }).diagnostics ?? []).map((d) =>
      ts.flattenDiagnosticMessageText(d.messageText, "\n"),
    );
  const walk = (node: ts.Node, visit: (n: ts.Node) => void) => {
    visit(node);
    node.forEachChild((c) => walk(c, visit));
  };
  /** The code's shape, without the words: every identifier and how many elements and attributes there are. */
  const shape = (sf: ts.SourceFile) => {
    const ids: string[] = [];
    const counts: Record<string, number> = {};
    walk(sf, (n) => {
      if (ts.isIdentifier(n)) ids.push(n.text);
      if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxAttribute(n) || ts.isCallExpression(n) || ts.isBinaryExpression(n))
        counts[ts.SyntaxKind[n.kind]] = (counts[ts.SyntaxKind[n.kind]] ?? 0) + 1;
    });
    return { ids: ids.sort(), counts };
  };
  const literal = (init: ts.JsxAttributeValue | undefined): string | undefined =>
    init && ts.isJsxExpression(init) && init.expression && ts.isStringLiteral(init.expression) ? init.expression.text : undefined;
  /** What a `<p>` renders: its text and string-literal children, in order. */
  const pText = (el: ts.JsxElement) =>
    el.children
      .map((c) =>
        ts.isJsxText(c) ? c.text : ts.isJsxExpression(c) && c.expression && ts.isStringLiteral(c.expression) ? c.expression.text : `<${ts.SyntaxKind[c.kind]}>`,
      )
      .join("");

  it("writes code that compiles cleanly and has the same shape as with plain names: no name can add code", () => {
    const benign = figmaFrameToTsx(frame(BENIGN).entry, frame(BENIGN).mapping);
    const hostile = figmaFrameToTsx(frame(HOSTILE).entry, frame(HOSTILE).mapping);
    expect(diagnostics(benign)).toEqual([]);
    expect(diagnostics(hostile)).toEqual([]);
    expect(shape(parse(hostile))).toEqual(shape(parse(benign)));
  });

  it("keeps every layer name exactly, as a string inside an expression, never a quoted JSX attribute", () => {
    const { entry, mapping } = frame(HOSTILE);
    const sf = parse(figmaFrameToTsx(entry, mapping));
    const layers: string[] = [];
    const texts: string[] = [];
    walk(sf, (n) => {
      if (ts.isJsxAttribute(n)) {
        // No `name="..."` form anywhere in the draft's code.
        expect(n.initializer && ts.isStringLiteral(n.initializer)).toBeFalsy();
        if (n.name.getText(sf) === "data-figma-layer") layers.push(literal(n.initializer)!);
      }
      if (ts.isJsxElement(n) && n.openingElement.tagName.getText(sf) === "p") texts.push(pText(n));
    });
    // The frame itself, then each row: its container, then its unmapped layer.
    expect(layers).toEqual([entry.document.name, ...HOSTILE.flatMap((n) => [n, n])]);
    // Each row: the text's characters, then a text layer with no characters (its name).
    expect(texts).toEqual(HOSTILE.flatMap((n) => [n, n]));
  });

  it("keeps names inside their comments and drops a layer type that isn't a plain word", () => {
    const { entry, mapping } = frame(HOSTILE);
    mapping.unmapped[0] = { ...mapping.unmapped[0]!, type: "VECTOR */ {globalThis.pwned = 1} /*" };
    entry.document.children![0]!.children![0]!.type = "VECTOR */ {globalThis.pwned = 1} /*";
    const tsx = figmaFrameToTsx(entry, mapping);
    expect(diagnostics(tsx)).toEqual([]);
    expect(shape(parse(tsx))).toEqual(shape(parse(figmaFrameToTsx(frame(BENIGN).entry, frame(BENIGN).mapping))));
    // The comments the parser sees are exactly the generator's: the header and one per unmapped layer, each one line.
    const sf = parse(tsx);
    const comments = new Map<number, string>();
    walk(sf, (n) => {
      for (const r of ts.getLeadingCommentRanges(tsx, n.pos) ?? []) comments.set(r.pos, tsx.slice(r.pos, r.end));
      // A JSX comment is an empty expression container: what the parser put between its braces.
      if (ts.isJsxExpression(n) && !n.expression) comments.set(n.getStart(sf), tsx.slice(n.getStart(sf) + 1, n.end - 1));
    });
    expect(comments.size).toBe(1 + HOSTILE.length);
    for (const c of comments.values()) expect(c).toMatch(/^\/\*\*? (Brought in from Figma: |Figma layer not mapped to a component: )[^\r\n\u2028\u2029]*\*\/$/);
    expect([...comments.values()].filter((c) => c.includes("(layer)"))).toHaveLength(1);
  });

  it("only writes a component that is a plain identifier; anything else comes in as plain markup", () => {
    const { entry, mapping } = frame(["Row"]);
    mapping.mapped[0] = { ...mapping.mapped[0]!, component: "Button />{globalThis.pwned = 1}<Button" };
    const tsx = figmaFrameToTsx(entry, mapping);
    expect(diagnostics(tsx)).toEqual([]);
    expect(tsx).not.toContain("pwned");
    expect(tsx).not.toContain("import ");
    expect(tsx).toContain('<div data-figma-layer={"Row"} />');
  });
});
