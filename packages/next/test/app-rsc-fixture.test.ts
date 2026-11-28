// The Server Components fixture (#1432) and the audit that measures it (test/rsc-audit.mjs).
// No browser and no dev server here: the fixture's expected places are checked against its files, and
// the audit's rules are checked on hand-made page snapshots. The real runs are
//   node scripts/compat/run.mjs packages/next/test/fixtures/compat/app-rsc --mode plugin
//   node packages/next/test/rsc-audit.mjs [--turbopack]
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain .mjs script with no type declarations
import { FIXTURE, isClientModule, judge, notWrittenAsJsx, parseStamp, pointsAtTag, shape, writtenByTheFramework } from "./rsc-audit.mjs";

interface ManifestElement {
  id: string;
  selector: string;
  source: string;
  server?: boolean;
}
interface PageElement {
  tag: string;
  depth: number;
  parentTag: string | null;
  fromHtml: boolean;
  src: string | null;
  usage: string | null;
  component: string | null;
  attrs: string;
  text: string;
  ancestors: string[];
  inspa: boolean;
}

const fixtureDir: string = FIXTURE;
const read = (rel: string) => readFileSync(path.join(fixtureDir, rel), "utf8");
const manifest = JSON.parse(read("compat.json")) as { name: string; elements: ManifestElement[]; edit: { element: string; file?: string }; modes: Record<string, unknown> };

describe("the app-rsc fixture (#1432)", () => {
  it("lives where the compat matrix finds it and names itself after its folder", () => {
    expect(fileURLToPath(new URL("./fixtures/compat/app-rsc", import.meta.url))).toBe(fixtureDir);
    expect(manifest.name).toBe(path.basename(fixtureDir));
    expect(existsSync(path.join(fixtureDir, "package-lock.json"))).toBe(true);
    // Plugin mode only: without the plugin no lookup can place a Server Component's element (next-app-client covers that mode).
    expect(Object.keys(manifest.modes)).toEqual(["plugin"]);
  });

  it("has the 20 expected places the ticket asks for, each the opening tag of the element its selector names", () => {
    expect(manifest.elements).toHaveLength(20);
    for (const el of manifest.elements) {
      const at = parseStamp(el.source);
      expect(at, el.id).not.toBeNull();
      // The tag the selector picks: the element name of its last compound selector (quoted text and `>> nth=` aside).
      const last = el.selector.split(" >> ")[0]!.replace(/"[^"]*"/g, '""').trim().split(/\s+|>/).filter(Boolean).at(-1) ?? "";
      const tag = /^[a-z][a-z0-9]*/.exec(last)?.[0] ?? null;
      expect(tag, `${el.id}: no tag in "${el.selector}"`).not.toBeNull();
      // An element written inside a package (the <a> of next/link) is expected where the app uses that component.
      const text = read(at.file);
      expect(pointsAtTag(text, at.line, at.column, tag) || pointsAtTag(text, at.line, at.column, null), `${el.id}: ${el.source} is not a <${tag}> or a component`).toBe(true);
    }
    const atUsage = manifest.elements.filter((el) => {
      const at = parseStamp(el.source);
      return pointsAtTag(read(at.file), at.line, at.column, null);
    });
    expect(atUsage.map((el) => el.id)).toEqual(["nav-link"]);
  });

  it("marks exactly the elements a Server Component renders, and covers each kind of them", () => {
    for (const el of manifest.elements) {
      const file = parseStamp(el.source).file as string;
      expect(el.server === true, `${el.id} (${file})`).toBe(!isClientModule(read(file)));
    }
    const files = new Set(manifest.elements.map((el) => parseStamp(el.source).file as string));
    // A server layout, an async page, an async table, a component behind Suspense, a client island,
    // a Server Component handed to a Client Component as `children`, and the Client Component around it.
    for (const file of ["app/(desk)/layout.tsx", "app/(desk)/page.tsx", "components/OrderTable.tsx", "components/Totals.tsx", "components/FilterBar.tsx", "components/ShippingNotes.tsx", "components/Disclosure.tsx"])
      expect(files.has(file), file).toBe(true);
    expect(read("components/ShippingNotes.tsx")).toMatch(/^export async function ShippingNotes/m);
    expect(read("app/(desk)/page.tsx")).toMatch(/<Disclosure[^>]*>\s*<ShippingNotes \/>\s*<\/Disclosure>/);
    expect(read("app/(desk)/page.tsx")).toMatch(/<Suspense[\s\S]*?>\s*<Totals \/>\s*<\/Suspense>/);
    expect(read("app/(desk)/page.tsx")).toMatch(/^export default async function/m);
  });

  it("edits a Server Component's text", () => {
    const el = manifest.elements.find((e) => e.id === manifest.edit.element)!;
    expect(el.server).toBe(true);
    expect(manifest.edit.file).toBe(parseStamp(el.source).file);
  });
});

describe("the audit's rules (rsc-audit.mjs)", () => {
  const page = `export default function P() {\n  return (\n    <main>\n      <h1>Title</h1>\n      <Link href="/">x</Link>\n    </main>\n  );\n}\n`;
  const client = `"use client";\nexport function C({ children }) {\n  return <section>{children}</section>;\n}\n`;
  const files: Record<string, string> = { "app/page.tsx": page, "components/C.tsx": client };
  const el = (over: Partial<PageElement>): PageElement => ({ tag: "div", depth: 0, parentTag: "body", fromHtml: false, src: null, usage: null, component: null, attrs: "", text: "", ancestors: [], inspa: false, ...over });
  const run = (elements: PageElement[]) => judge(elements, "/nowhere", (file: string) => files[file] ?? null);

  it("knows a client module by its directive only", () => {
    expect(isClientModule(client)).toBe(true);
    expect(isClientModule(`// a comment\n/* another */\n'use client';\n`)).toBe(true);
    expect(isClientModule(page)).toBe(false);
    expect(isClientModule(`const a = "use client";\n`)).toBe(false);
  });

  it("calls a stamp exact only when the file has that element's opening tag there", () => {
    expect(pointsAtTag(page, 4, 7, "h1")).toBe(true);
    expect(pointsAtTag(page, 4, 7, "h2")).toBe(false);
    expect(pointsAtTag(page, 4, 8, "h1")).toBe(false);
    expect(pointsAtTag(page, 5, 7, null)).toBe(true); // a component's usage
    expect(pointsAtTag(page, 4, 7, null)).toBe(false);
    expect(pointsAtTag(page, 99, 1, "h1")).toBe(false);
  });

  it("sorts elements into server, client and server-inside-client, and finds wrong and unexplained ones", () => {
    const { rows, counts, wrong, unexplained } = run([
      el({ tag: "h1", src: "app/page.tsx:4:7" }),
      el({ tag: "section", src: "components/C.tsx:3:10" }),
      el({ tag: "h1", src: "app/page.tsx:4:7", ancestors: ["components/C.tsx:3:10"] }),
      el({ tag: "a", src: "app/page.tsx:5:7", usage: "app/page.tsx:5:7" }), // next/link: the overlay copies the usage
      el({ tag: "p", src: "app/page.tsx:3:5" }), // stamped with the place of a <main>
      el({ tag: "p", src: "/home/me/app/page.tsx:4:7" }),
      el({ tag: "script" }),
      el({ tag: "p", attrs: 'class="note"' }),
    ]);
    expect(rows.map((r: { verdict: string }) => r.verdict)).toEqual(["exact", "exact", "exact", "usage only", "wrong", "wrong", "unstamped", "unstamped"]);
    expect(counts.server).toMatchObject({ exact: 1 });
    expect(counts.client).toMatchObject({ exact: 1 });
    expect(counts.boundary).toMatchObject({ exact: 1 });
    expect(wrong.map((r: { why: string }) => r.why)).toEqual([expect.stringContaining("not the opening tag of a <p>"), "the stamp is not a path inside the project"]);
    expect(unexplained.map((r: { attrs: string }) => r.attrs)).toEqual(['class="note"']);
  });

  it("names what React and Next write, and the two kinds of app elements no JSX wrote", () => {
    expect(writtenByTheFramework(el({ tag: "div", attrs: 'hidden=""', parentTag: "body" }))).toMatch(/hidden holder/);
    expect(writtenByTheFramework(el({ tag: "div", attrs: 'hidden="" id="S:1"', parentTag: "body" }))).toMatch(/hidden holder/);
    expect(writtenByTheFramework(el({ tag: "div", attrs: 'hidden=""', parentTag: "main" }))).toBeNull();
    expect(writtenByTheFramework(el({ tag: "input", attrs: 'name="$ACTION_ID_ab12" type="hidden"' }))).toMatch(/Server Action/);
    expect(writtenByTheFramework(el({ tag: "input", attrs: 'name="sku"' }))).toBeNull();
    expect(notWrittenAsJsx(el({ tag: "em", fromHtml: true }))).toMatch(/dangerouslySetInnerHTML/);
    expect(notWrittenAsJsx(el({ tag: "p", attrs: 'class="created"' }))).toMatch(/createElement/);
  });

  it("an element re-stamped after hydration at an enclosing component's usage is wrong, with no allowance (#1729)", () => {
    const layout = `"use client";\nexport default function L({ children }) {\n  return <Providers>{children}</Providers>;\n}\n`;
    const judged = (one: PageElement) => judge([one], "/nowhere", (file: string) => ({ ...files, "app/layout.tsx": layout })[file] ?? null);
    const section = { tag: "section", depth: 4, attrs: "", text: "" };
    // Right in the server's HTML: a usage stamp of its own, at a component tag (where the page writes <Link>, here).
    expect(judged(el({ ...section, src: null, usage: "app/page.tsx:5:7" })).wrong).toHaveLength(0);
    // After hydration that same place as its source: still that place.
    expect(judged(el({ ...section, src: "app/page.tsx:5:7", usage: "app/page.tsx:5:7" })).wrong).toHaveLength(0);
    // Given the usage of a component around it instead (where <Providers> is written): wrong.
    expect(judged(el({ ...section, src: "app/layout.tsx:3:10", usage: "app/page.tsx:5:7" })).wrong).toHaveLength(1);
  });

  it("compares pages without the stamps, the overlay or a Server Action's id", () => {
    const a = [el({ tag: "main", depth: 2 }), el({ tag: "input", depth: 3, attrs: 'name="$ACTION_ID_aa" type="hidden"' })];
    const b = [el({ tag: "main", depth: 2, src: "app/page.tsx:3:5" }), el({ tag: "input", depth: 3, attrs: 'name="$ACTION_ID_bb" type="hidden"' }), el({ tag: "div", depth: 3, inspa: true })];
    expect(shape(b)).toEqual(shape(a));
    expect(shape([el({ tag: "main", depth: 2, text: "changed" })])).not.toEqual(shape(a.slice(0, 1)));
  });
});
