import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { clearComponentCache } from "@inspa/core";
import { afterEach, describe, expect, it } from "vitest";
import { CALL_SITE_CAP, closestNames, getComponent, tools } from "./get-component.js";

const INVOICES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../../examples/ledgerly");

function text(r: { content: Array<{ type: string; text?: string }> }): string {
  return r.content.map((c) => c.text ?? "").join("\n");
}

const tmps: string[] = [];
afterEach(() => {
  for (const d of tmps.splice(0)) {
    clearComponentCache(d);
    rmSync(d, { recursive: true, force: true });
  }
});
function tmpProject(files: Record<string, string>): string {
  const d = mkdtempSync(path.join(tmpdir(), "inspa-mcp-getc-"));
  tmps.push(d);
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(d, rel)), { recursive: true });
    writeFileSync(path.join(d, rel), body);
  }
  return d;
}

describe("get_component MCP tool", () => {
  it("exports the tool with an object schema requiring name", () => {
    expect(tools.map((t) => t.name)).toEqual(["get_component"]);
    expect(getComponent.inputSchema.type).toBe("object");
    expect(getComponent.inputSchema.required).toEqual(["name"]);
  });

  it("returns Button's file:line, props with union values and default, tokens and call sites", async () => {
    const r = await getComponent.run({ name: "Button" }, { root: INVOICES });
    expect(r.isError).toBeFalsy();
    const out = text(r);
    expect(out).toMatch(/^Button {2}\(src\/components\/Button\.tsx:\d+, shared, \d+ uses\)/);
    expect(out).toContain("Also accepts the props of: ButtonHTMLAttributes<HTMLButtonElement>");
    expect(out).toMatch(/- variant\?: .*optional, default primary, values "primary" \| "secondary"/);
    expect(out).toMatch(/Tokens \(\d+\):\n- --/);
    expect(out).toContain("--color-accent");
    expect(out).toMatch(/- src\/billing\/InvoicesPage\.tsx:\d+ {2}variant=secondary/);
    const siteLines = out.split("Call sites")[1]!.split("\n").filter((l) => l.startsWith("- "));
    expect(siteLines.length).toBeGreaterThan(0);
    expect(siteLines.length).toBeLessThanOrEqual(CALL_SITE_CAP);
  });

  it("prints expression props as written, braces once", async () => {
    const out = text(await getComponent.run({ name: "StatusPill" }, { root: INVOICES }));
    expect(out).toMatch(/- status: InvoiceStatus, required, values "Paid" \| "Pending" \| "Overdue"/);
    expect(out).toMatch(/- src\/billing\/InvoiceTable\.tsx:\d+ {2}status=\{inv\.status\}$/m);
  });

  it("caps call sites at 5 and says how many there are", async () => {
    const uses = Array.from({ length: 8 }, (_, i) => `      <Chip label="c${i}" />`).join("\n");
    const root = tmpProject({
      "src/components/Chip.tsx": `export function Chip({ label }: { label: string }) {\n  return <span style={{ color: "var(--chip-fg)" }}>{label}</span>;\n}\n`,
      "src/App.tsx": `import { Chip } from "./components/Chip";\nexport function App() {\n  return (\n    <div>\n${uses}\n    </div>\n  );\n}\n`,
    });
    const out = text(await getComponent.run({ name: "Chip" }, { root }));
    expect(out).toContain("Call sites (8, first 5):");
    expect(out).toMatch(/- label: string, required/);
    expect(out).toContain("- --chip-fg");
    expect(out).toContain("label=c0");
    expect(out.split("Call sites")[1]!.split("\n").filter((l) => l.startsWith("- src/App.tsx:"))).toHaveLength(5);
  });

  it("unknown name is an error listing up to 5 closest names", async () => {
    const r = await getComponent.run({ name: "Buton" }, { root: INVOICES });
    expect(r.isError).toBe(true);
    const out = text(r);
    expect(out).toContain('No component named "Buton"');
    const closest = out.match(/Closest: (.*)\./)![1]!.split(", ");
    expect(closest[0]).toBe("Button");
    expect(closest.length).toBeLessThanOrEqual(5);
  });

  it("ambiguous name without file lists the candidates; file picks one", async () => {
    const comp = (tag: string) => `export function Badge({ tone }: { tone?: "a" | "b" }) {\n  return <${tag}>{tone}</${tag}>;\n}\n`;
    const root = tmpProject({ "src/components/Badge.tsx": comp("span"), "src/legacy/Badge.tsx": comp("em") });
    const amb = await getComponent.run({ name: "Badge" }, { root });
    expect(amb.isError).toBe(true);
    expect(text(amb)).toContain('2 components are named "Badge"; pass `file` to pick one:');
    expect(text(amb)).toContain("- src/components/Badge.tsx:1");
    expect(text(amb)).toContain("- src/legacy/Badge.tsx:1");

    const one = await getComponent.run({ name: "Badge", file: "src/legacy/Badge.tsx" }, { root });
    expect(one.isError).toBeFalsy();
    expect(text(one)).toMatch(/^Badge {2}\(src\/legacy\/Badge\.tsx:1, 0 uses\)/);
    expect(text(one)).toContain('values "a" | "b"');

    const wrong = await getComponent.run({ name: "Badge", file: "src/other/Badge.tsx" }, { root });
    expect(wrong.isError).toBe(true);
    expect(text(wrong)).toContain("It is declared in: src/components/Badge.tsx:1, src/legacy/Badge.tsx:1");
  });

  it("refuses a file outside the project root", async () => {
    for (const file of ["../outside/Button.tsx", "/etc/passwd"]) {
      const r = await getComponent.run({ name: "Button", file }, { root: INVOICES });
      expect(r.isError).toBe(true);
      expect(text(r)).toMatch(/outside the project/);
    }
  });

  it("validates arguments", async () => {
    expect((await getComponent.run({}, { root: INVOICES })).isError).toBe(true);
    expect((await getComponent.run({ name: 3 }, { root: INVOICES })).isError).toBe(true);
    expect((await getComponent.run({ name: "Button", file: 1 }, { root: INVOICES })).isError).toBe(true);
  });

  it("closestNames prefers substring matches, then edit distance, and dedupes", () => {
    expect(closestNames("card", ["Card", "Card", "Cart", "Header", "CardList", "X", "Y", "Z"])).toEqual([
      "Card",
      "CardList",
      "Cart",
      "X",
      "Y",
    ]);
    expect(closestNames("Btn", ["App", "Card", "Button"])[0]).toBe("Button");
  });
});
