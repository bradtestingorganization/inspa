import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { countUsages } from "@inspa/core";
import { afterEach, describe, expect, it } from "vitest";
import { USAGE_CAP, callSites, closestNames, findUsages, getCanvas, tools } from "./app-map.js";

const INVOICES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../../examples/ledgerly");

function text(r: { content: Array<{ type: string; text?: string }> }): string {
  return r.content.map((c) => c.text ?? "").join("\n");
}

const tmps: string[] = [];
afterEach(() => {
  for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tmpProject(): string {
  const d = mkdtempSync(path.join(tmpdir(), "inspa-mcp-appmap-"));
  tmps.push(d);
  return d;
}

describe("app-map MCP tools", () => {
  it("exports both tools with object schemas", () => {
    expect(tools.map((t) => t.name)).toEqual(["get_canvas", "find_usages"]);
    for (const t of tools) expect(t.inputSchema.type).toBe("object");
  });

  describe("get_canvas", () => {
    it("lists the invoices app's routes with label and declaring file:line", async () => {
      const r = await getCanvas.run({}, { root: INVOICES });
      expect(r.isError).toBeFalsy();
      const t = text(r);
      expect(t).toMatch(/^4 routes \(from links\):/);
      expect(t).toMatch(/\/invoices {2}"Invoices" {2}\(src\/layout\/Sidebar\.tsx:\d+\)/);
      expect(t).toContain("/settings");
    });

    it("says so when an app has no routes", async () => {
      const r = await getCanvas.run({}, { root: tmpProject() });
      expect(r.isError).toBeFalsy();
      expect(text(r)).toContain("No routes found");
    });

    it("marks dynamic routes", async () => {
      const root = tmpProject();
      mkdirSync(path.join(root, "src/pages/invoices"), { recursive: true });
      writeFileSync(path.join(root, "src/pages/invoices/[id].tsx"), "export default function P() { return null; }\n");
      const t = text(await getCanvas.run({}, { root }));
      expect(t).toContain("/invoices/:id");
      expect(t).toContain("[dynamic]");
    });

    it("says which page file draws each route and its layouts (SR-1)", async () => {
      const root = tmpProject();
      mkdirSync(path.join(root, "src/pages"), { recursive: true });
      writeFileSync(
        path.join(root, "src/App.tsx"),
        [
          `import { Routes, Route } from "react-router-dom";`,
          `import Shell from "./Shell";`,
          `import Invoices from "./pages/Invoices";`,
          `export default () => <Routes><Route element={<Shell />}><Route path="/invoices" element={<Invoices />} /></Route></Routes>;`,
        ].join("\n"),
      );
      writeFileSync(path.join(root, "src/Shell.tsx"), "export default function Shell() { return null; }\n");
      writeFileSync(path.join(root, "src/pages/Invoices.tsx"), "export default function Invoices() { return null; }\n");
      const t = text(await getCanvas.run({}, { root }));
      expect(t).toContain("(src/App.tsx:4)  drawn by src/pages/Invoices.tsx:1 (Invoices)  in src/Shell.tsx");
    });
  });

  describe("find_usages", () => {
    it("lists a known component's JSX call sites, matching core countUsages", async () => {
      const r = await findUsages.run({ component: "Button" }, { root: INVOICES });
      expect(r.isError).toBeFalsy();
      const n = countUsages(INVOICES, "Button");
      expect(n).toBeGreaterThan(0);
      expect(callSites(INVOICES, "Button")).toHaveLength(n);
      const t = text(r);
      expect(t.split("\n")[0]).toBe(`<Button>: ${n} use${n === 1 ? "" : "s"}:`);
      expect(t).toMatch(/src\/[\w/]+\.tsx:\d+ {2}.*<Button/);
    });

    it("counts multi-line JSX tags (name alone on its line) at the tag's line", async () => {
      // examples/ledgerly writes `<StateMessage` with props on the following lines.
      const n = countUsages(INVOICES, "StateMessage");
      expect(n).toBe(2);
      expect(callSites(INVOICES, "StateMessage")).toHaveLength(n);
      expect(callSites(INVOICES, "PageHeader")).toHaveLength(countUsages(INVOICES, "PageHeader"));
      const r = await findUsages.run({ component: "StateMessage" }, { root: INVOICES });
      expect(text(r).split("\n")[0]).toBe("<StateMessage>: 2 uses:");

      const d = tmpProject();
      mkdirSync(path.join(d, "src"));
      writeFileSync(
        path.join(d, "src", "App.tsx"),
        ["export function App() {", "  return (", "    <Card", '      title="a"', "    />", "  );", "}", "const x = <Card>hi</Card>;", ""].join("\r\n"),
      );
      const sites = callSites(d, "Card");
      expect(sites).toHaveLength(countUsages(d, "Card"));
      expect(sites.map((s) => [s.file, s.line, s.text])).toEqual([
        ["src/App.tsx", 3, "<Card"],
        ["src/App.tsx", 8, "const x = <Card>hi</Card>;"],
      ]);
    });

    it("lists a known token's references, declarations last", async () => {
      const r = await findUsages.run({ token: "--color-accent" }, { root: INVOICES });
      expect(r.isError).toBeFalsy();
      const lines = text(r).split("\n");
      expect(lines[0]).toMatch(/^--color-accent: \d+ uses?, \d+ declarations?:/);
      expect(lines.some((l) => /\.css:\d+ {2}.*var\(--color-accent\)/.test(l))).toBe(true);
      const firstDecl = lines.findIndex((l) => l.includes("[declaration]"));
      expect(firstDecl).toBeGreaterThan(0);
      expect(lines.slice(firstDecl).every((l) => l.includes("[declaration]"))).toBe(true);
      expect(text(r)).not.toContain("--color-accent-hover:");
    });

    it("suggests the closest names for an unknown component or token", async () => {
      const c = await findUsages.run({ component: "Buton" }, { root: INVOICES });
      expect(c.isError).toBeFalsy();
      expect(text(c)).toMatch(/^No component named Buton; did you mean .*Button/);
      const t = await findUsages.run({ token: "--color-acent" }, { root: INVOICES });
      expect(t.isError).toBeFalsy();
      expect(text(t)).toMatch(/^No token named --color-acent; did you mean .*--color-accent/);
    });

    it("rejects both args, no args, and non-string args", async () => {
      for (const args of [{}, { component: "Button", token: "--color-accent" }, { component: 3 }, { token: "  " }]) {
        const r = await findUsages.run(args, { root: INVOICES });
        expect(r.isError, JSON.stringify(args)).toBe(true);
      }
    });

    it(`caps the list at ${USAGE_CAP} with a count of the rest`, async () => {
      const root = tmpProject();
      mkdirSync(path.join(root, "src"), { recursive: true });
      writeFileSync(path.join(root, "src/Many.tsx"), Array.from({ length: USAGE_CAP + 5 }, () => "<Chip />").join("\n"));
      const t = text(await findUsages.run({ component: "Chip" }, { root }));
      expect(t.split("\n")[0]).toBe(`<Chip>: ${USAGE_CAP + 5} uses:`);
      expect(t).toContain("… and 5 more.");
      expect(t.split("\n")).toHaveLength(USAGE_CAP + 2);
    });
  });

  it("closestNames prefers substrings, then small edit distance", () => {
    expect(closestNames("card", ["Card", "Cart", "Zebra"])).toEqual(["Card", "Cart"]);
    expect(closestNames("xyzzyq", ["Button"])).toEqual([]);
  });
});
