import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createProposal,
  discardProposal,
  listProposals,
  promoteProposal,
  promotedSource,
  proposalDraftFolders,
  proposalMatches,
  readProposalModule,
  renameProposal,
  repointImports,
} from "./proposals.js";

const FILE = "src/billing/InvoiceTable.tsx";
const TABLE = `import { StatusPill } from "../components/StatusPill.js";
import { formatAmount, type Invoice } from "../data/invoices.js";

export interface InvoiceTableProps {
  invoices: Invoice[];
}

export function InvoiceTable({ invoices }: InvoiceTableProps) {
  return (
    <table>
      <tbody>
        {invoices.map((inv) => (
          <tr key={inv.id}>
            <td className="num">{formatAmount(inv.amountCents)}</td>
            <td>
              <StatusPill status={inv.status} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
`;
const OTHER = "src/billing/Overdue.tsx";
const OVERDUE = `import { StatusPill } from "../components/StatusPill.js";
import type { Invoice } from "../data/invoices.js";

export function Overdue({ inv }: { inv: Invoice }) {
  return (
    <div>
      <td>
        <StatusPill status={inv.status} />
      </td>
    </div>
  );
}
`;

function at(code: string, needle: string): string {
  const i = code.indexOf(needle);
  const before = code.slice(0, i);
  return `${before.split("\n").length}:${i - (before.lastIndexOf("\n") + 1) + 1}`;
}

let root: string;
const read = (f: string) => readFile(join(root, f), "utf8");
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "inspa-proposals-"));
  await mkdir(join(root, "src/components"), { recursive: true });
  await mkdir(join(root, "src/billing"), { recursive: true });
  await mkdir(join(root, "src/data"), { recursive: true });
  await writeFile(join(root, "src/components/StatusPill.tsx"), `export function StatusPill({ status }: { status: string }) {\n  return <span>{status}</span>;\n}\n`);
  await writeFile(join(root, "src/data/invoices.ts"), `export interface Invoice { id: string; status: string; amountCents: number }\nexport const formatAmount = (c: number) => String(c);\n`);
  await writeFile(join(root, FILE), TABLE);
  await writeFile(join(root, OTHER), OVERDUE);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("component proposals", () => {
  it("create writes inspa/drafts/<kebab>/<Name>.tsx and its sidecar, never the source; list reads them back", async () => {
    const p = await createProposal(root, { src: `${FILE}:${at(TABLE, "<td>")}`, name: "StatusCell" });
    expect(await read(FILE)).toBe(TABLE);
    expect(existsSync(join(root, "src/components/StatusCell.tsx"))).toBe(false);
    const code = await read("inspa/drafts/status-cell/StatusCell.tsx");
    expect(code).toMatch(/^\/\/ Component proposal made with Inspa/);
    expect(existsSync(join(root, "inspa/drafts/status-cell/StatusCell.json"))).toBe(true);
    // Imports re-pointed from src/components to inspa/drafts/status-cell.
    expect(code).toContain(`import { StatusPill } from "../../../src/components/StatusPill.js";`);
    expect(code).toContain(`import type { InvoiceTableProps } from "../../../src/billing/InvoiceTable.js";`);
    expect(code).toContain("export function StatusCell({ inv }: StatusCellProps)");
    expect(code).toContain("export const proposalVariants");
    expect(p).toMatchObject({
      name: "StatusCell",
      file: FILE,
      tag: "td",
      target: "src/components/StatusCell.tsx",
      proposalFile: "inspa/drafts/status-cell/StatusCell.tsx",
      route: "/__inspa/proposal/StatusCell",
      from: `${FILE}:${at(TABLE, "<td>")}`,
      props: ["inv"],
      variants: ["Default"],
    });
    expect(p.rootSrc).toMatch(/^inspa\/drafts\/status-cell\/StatusCell\.tsx:\d+:5$/);
    expect(listProposals(root).map((x) => x.name)).toEqual(["StatusCell"]);
    // A taken name (a component or another proposal) is refused.
    await expect(createProposal(root, { src: `${FILE}:${at(TABLE, "<td>")}`, name: "StatusPill" })).rejects.toMatchObject({ reason: "exists" });
    await expect(createProposal(root, { src: `${FILE}:${at(TABLE, "<td>")}`, name: "StatusCell" })).rejects.toMatchObject({ reason: "exists" });
    await expect(createProposal(root, { src: `${FILE}:${at(TABLE, "<td>")}`, name: "cell" })).rejects.toMatchObject({ reason: "invalid-name" });
  });

  it("refuses a one-letter name: it is a take's file name, so `A` would be screen draft `a`'s A.tsx (#28)", async () => {
    const src = `${FILE}:${at(TABLE, "<td>")}`;
    for (const name of ["A", "B", "Z"]) {
      await expect(createProposal(root, { src, name })).rejects.toMatchObject({ reason: "invalid-name", message: expect.stringContaining("one letter") });
    }
    await createProposal(root, { src, name: "StatusCell" });
    await expect(renameProposal(root, "StatusCell", "A")).rejects.toMatchObject({ reason: "invalid-name" });
    expect(existsSync(join(root, "inspa/drafts/a"))).toBe(false);
    // A screen draft `a` (its take A.tsx) is not read as a proposal named `A`.
    await mkdir(join(root, "inspa/drafts/a"), { recursive: true });
    await writeFile(join(root, "inspa/drafts/a/A.tsx"), "export default () => null;\n");
    expect(listProposals(root).map((p) => p.name)).toEqual(["StatusCell"]);
    expect(proposalDraftFolders(root)).toEqual(new Map([["status-cell", "StatusCell"]]));
  });

  it("refuses a name with no draft folder: its kebab folder would be over 64 characters (#28)", async () => {
    const src = `${FILE}:${at(TABLE, "<td>")}`;
    // 33 two-letter words: 66 characters in PascalCase, a 98-character folder in kebab case.
    const long = "Ab".repeat(33);
    await expect(createProposal(root, { src, name: long })).rejects.toMatchObject({ reason: "invalid-name", message: expect.stringContaining("at most 64 characters") });
    // 64 characters of folder is still fine: `Ab` × 21 + `A` is `ab-ab-…-ab-a`, 64 characters.
    const fits = `${"Ab".repeat(21)}A`;
    expect((await createProposal(root, { src, name: fits })).name).toBe(fits);
    expect([...proposalDraftFolders(root).keys()]).toEqual([`${"ab-".repeat(21)}a`]);
    await expect(renameProposal(root, fits, long)).rejects.toMatchObject({ reason: "invalid-name" });
    expect(listProposals(root).map((p) => p.name)).toEqual([fits]);
    expect(await read(FILE)).toBe(TABLE);
  });

  it("refuses a name whose draft folder another proposal or a screen draft has (#28)", async () => {
    const src = `${FILE}:${at(TABLE, "<td>")}`;
    await createProposal(root, { src, name: "HtmlBox" });
    expect(proposalDraftFolders(root)).toEqual(new Map([["html-box", "HtmlBox"]]));
    // `HTMLBox` is `html-box` too.
    await expect(createProposal(root, { src, name: "HTMLBox" })).rejects.toMatchObject({ reason: "exists" });
    // Renaming another proposal onto the folder is refused; renaming the folder's own proposal is not.
    await createProposal(root, { src, name: "StatusCell" });
    await expect(renameProposal(root, "StatusCell", "HTMLBox")).rejects.toMatchObject({ reason: "exists" });
    expect((await renameProposal(root, "HtmlBox", "HtmlBoxWide")).name).toBe("HtmlBoxWide");
    expect(proposalDraftFolders(root)).toEqual(new Map([["html-box-wide", "HtmlBoxWide"], ["status-cell", "StatusCell"]]));

    // A + New screen called `pill-cell` has the folder `PillCell` would get.
    await mkdir(join(root, "inspa/drafts/pill-cell"), { recursive: true });
    await writeFile(join(root, "inspa/drafts/pill-cell/A.tsx"), "export default () => null;\n");
    await expect(createProposal(root, { src, name: "PillCell" })).rejects.toMatchObject({ reason: "exists", message: expect.stringContaining("pill-cell") });
    await expect(renameProposal(root, "StatusCell", "PillCell")).rejects.toMatchObject({ reason: "exists" });
    expect(listProposals(root).map((p) => p.name)).toEqual(["HtmlBoxWide", "StatusCell"]);
  });

  it("rename moves the files and renames the component and its props type", async () => {
    await createProposal(root, { src: `${FILE}:${at(TABLE, "<td>")}`, name: "StatusCell" });
    const r = await renameProposal(root, "StatusCell", "PillCell");
    expect(r).toMatchObject({ name: "PillCell", target: "src/components/PillCell.tsx" });
    const code = await read("inspa/drafts/pill-cell/PillCell.tsx");
    expect(code).toContain("export function PillCell({ inv }: PillCellProps)");
    expect(code).toContain("export interface PillCellProps");
    expect(existsSync(join(root, "inspa/drafts/pill-cell/PillCell.json"))).toBe(true);
    // The old draft folder is gone with its files.
    expect(existsSync(join(root, "inspa/drafts/status-cell"))).toBe(false);
    expect(listProposals(root).map((x) => x.name)).toEqual(["PillCell"]);
  });

  it("discard deletes the proposal; the source never changed", async () => {
    await createProposal(root, { src: `${FILE}:${at(TABLE, "<td>")}`, name: "StatusCell" });
    await discardProposal(root, "StatusCell");
    expect(listProposals(root)).toEqual([]);
    expect(existsSync(join(root, "inspa/drafts/status-cell"))).toBe(false);
    expect(await read(FILE)).toBe(TABLE);
    await expect(discardProposal(root, "StatusCell")).rejects.toMatchObject({ reason: "not-found" });
  });

  it("promote writes the component from the (edited) proposal and swaps the markup, here and at a confirmed match", async () => {
    await createProposal(root, { src: `${FILE}:${at(TABLE, "<td>")}`, name: "StatusCell" });
    // The table moved down a line since (an edit elsewhere): the markup is found again by its text.
    await writeFile(join(root, FILE), `// moved\n${TABLE}`);
    // The proposal was iterated: a variant added.
    const pf = "inspa/drafts/status-cell/StatusCell.tsx";
    await writeFile(join(root, pf), (await read(pf)).replace("  Default: {},", `  Default: {},\n  Paid: { inv: { id: "1", status: "paid" } },`));
    expect(readProposalModule(await read(pf), "StatusCell").variants).toEqual(["Default", "Paid"]);

    const matches = proposalMatches(root, "StatusCell");
    expect(matches.map((m) => m.file)).toEqual([OTHER]);
    const res = await promoteProposal(root, "StatusCell", { also: [matches[0]!.src] });
    expect(res).toMatchObject({ componentFile: "src/components/StatusCell.tsx", file: FILE, spots: 2, files: [FILE, OTHER, "src/components/StatusCell.tsx"] });
    const table = await read(FILE);
    expect(table).toContain("<StatusCell inv={inv} />");
    expect(table).toContain(`import { StatusCell } from "../components/StatusCell.js";`);
    expect(res.src).toBe(`${FILE}:${at(table, "<StatusCell")}`);
    const other = await read(OTHER);
    expect(other).toContain("<StatusCell inv={inv} />");
    const comp = await read("src/components/StatusCell.tsx");
    expect(comp).toContain(`import { StatusPill } from "./StatusPill.js";`);
    expect(comp).toContain("export function StatusCell");
    expect(comp).not.toContain("proposalVariants");
    expect(comp).not.toContain("Component proposal");
    expect(listProposals(root)).toEqual([]);
    expect(existsSync(join(root, "inspa/drafts/status-cell"))).toBe(false);
    expect(res.diffs.map((d) => d.file)).toEqual([FILE, OTHER, "src/components/StatusCell.tsx"]);
  });

  it("promote refuses, writing nothing, when the markup is gone", async () => {
    await createProposal(root, { src: `${FILE}:${at(TABLE, "<td>")}`, name: "StatusCell" });
    const changed = TABLE.replace("<StatusPill status={inv.status} />", "{inv.status}");
    await writeFile(join(root, FILE), changed);
    await expect(promoteProposal(root, "StatusCell")).rejects.toMatchObject({ reason: "moved" });
    expect(await read(FILE)).toBe(changed);
    expect(existsSync(join(root, "src/components/StatusCell.tsx"))).toBe(false);
    expect(listProposals(root).map((p) => p.name)).toEqual(["StatusCell"]);
  });

  it("re-points imports both ways and drops the proposal-only parts", () => {
    expect(repointImports(`import a from "./A.js";\nimport "../x.css";`, "src/components/B.tsx", "inspa/drafts/b/B.tsx")).toBe(
      `import a from "../../../src/components/A.js";\nimport "../../../src/x.css";`,
    );
    const code = `// Component proposal made with Inspa: a draft, not part of the app until it is promoted.\n// Promote writes it to src/components/B.tsx; until then the app's source is unchanged.\n\nimport a from "../../../src/components/A.js";\nexport function B() {\n  return <b />;\n}\n\n/** Inspa: sample props */\nexport const proposalVariants: Record<string, Record<string, unknown>> = {\n  Default: {},\n};\n`;
    expect(promotedSource(code, "B", "src/components/B.tsx")).toBe(`import a from "./A.js";\nexport function B() {\n  return <b />;\n}\n`);
  });
});
