import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { clearComponentCache, extractComponents } from "../components.js";
import { editSlot, inspectSlots, parseSlotOp, readJsxSlots, requiredDefaults, rewriteSlot, SlotEditError, slotJsx, type SlotOp } from "./slots.js";

const CARD = extractComponents(`
  import type { ReactNode } from "react";
  export interface CardProps {
    title?: ReactNode;
    footer?: ReactNode;
    media: JSX.Element;
    renderBadge?: (n: number) => ReactNode;
    tone?: "plain" | "raised";
    children?: ReactNode;
  }
  export function Card({ title, footer, children }: CardProps) { return <section>{title}{children}{footer}</section>; }
`)[0]!;

const PAGE = `import { Card } from "./Card";

export function Page() {
  return (
    <Card title={<Heading>Invoices</Heading>} footer={<><Button>Save</Button><Button>Cancel</Button></>} media={<img />} renderBadge={(n) => <Badge n={n} />}>
      Paid this month
      <Badge tone="success" />
      {total}
    </Card>
  );
}
`;
const AT = { line: 5, column: 5 };

function rw(code: string, op: SlotOp, at = AT) {
  return rewriteSlot(code, "src/Page.tsx", at, op, CARD).code;
}

function refusal(f: () => unknown): string | undefined {
  try {
    f();
  } catch (e) {
    if (e instanceof SlotEditError) return e.reason;
    throw e;
  }
  return undefined;
}

describe("readJsxSlots", () => {
  it("lists children and the declared slot props with their contents and locations", () => {
    const info = readJsxSlots(PAGE, "src/Page.tsx", 5, 5, CARD);
    expect(info.tag).toBe("Card");
    const by = Object.fromEntries(info.slots.map((s) => [s.name, s]));
    expect(Object.keys(by)).toEqual(["children", "title", "footer", "media", "renderBadge"]);
    expect(by.children).toMatchObject({
      kind: "children",
      written: "jsx",
      editable: true,
      required: false,
      line: 6,
      items: [
        { kind: "text", text: "Paid this month" },
        { kind: "element", tag: "Badge", src: "src/Page.tsx:7:7", component: true },
        { kind: "expression", text: "total" },
      ],
    });
    expect(by.title!.items).toEqual([{ kind: "element", tag: "Heading", src: "src/Page.tsx:5:18", component: true }]);
    expect(by.footer!.items.map((i) => i.tag)).toEqual(["Button", "Button"]);
    expect(by.media).toMatchObject({ required: true, items: [{ kind: "element", tag: "img" }] });
    expect(by.renderBadge).toMatchObject({ render: true, written: "code", editable: false, items: [{ kind: "expression", text: "(n) => <Badge n={n} />" }] });
  });

  it("shows empty declared slots, string props as text, and JSX props the types don't declare", () => {
    const code = `const a = <Card title="Hello" extra={<Tag />} />;\n`;
    const by = Object.fromEntries(readJsxSlots(code, "a.tsx", 1, 11, CARD).slots.map((s) => [s.name, s]));
    expect(by.children).toMatchObject({ written: "empty", items: [], declared: true });
    expect(by.title).toMatchObject({ written: "text", items: [{ kind: "text", text: "Hello" }] });
    expect(by.footer).toMatchObject({ written: "empty", items: [] });
    expect(by.extra).toMatchObject({ declared: false, written: "jsx", items: [{ kind: "element", tag: "Tag" }] });
  });

  it("lists children for a component the catalog doesn't know when it has some", () => {
    const code = `const a = <Ext>\n  <B />\n</Ext>;\n`;
    expect(readJsxSlots(code, "a.tsx", 1, 11).slots).toMatchObject([{ name: "children", declared: false, items: [{ tag: "B", src: "a.tsx:2:3" }] }]);
  });
});

describe("rewriteSlot: children", () => {
  it("adds after the last item on its own line", () => {
    expect(rw(PAGE, { op: "insert", slot: "children", jsx: "<Icon />" })).toContain("      {total}\n      <Icon />\n    </Card>");
  });

  it("replaces, edits text, removes and reorders items", () => {
    expect(rw(PAGE, { op: "replace", slot: "children", index: 1, jsx: '<Tag label="x" />' })).toContain('      Paid this month\n      <Tag label="x" />\n');
    expect(rw(PAGE, { op: "text", slot: "children", index: 0, text: "Paid {now} <b>" })).toContain('      Paid {"{"}now{"}"} &lt;b&gt;\n');
    expect(rw(PAGE, { op: "clear", slot: "children", index: 1 })).toContain("      Paid this month\n      {total}\n    </Card>");
    expect(rw(PAGE, { op: "move", slot: "children", index: 1, to: 0 })).toContain('      <Badge tone="success" />\n      Paid this month\n      {total}\n');
    expect(refusal(() => rw(PAGE, { op: "text", slot: "children", index: 1, text: "x" }))).toBe("not-text");
  });

  it("fills and clears: a self-closing element gets a closing tag, and closes itself again", () => {
    const code = `const a = <Card media={<img />} />;\n`;
    const at = { line: 1, column: 11 };
    const filled = rw(code, { op: "fill", slot: "children", jsx: "<Badge />" }, at);
    expect(filled).toBe(`const a = <Card media={<img />}><Badge /></Card>;\n`);
    expect(rw(filled, { op: "clear", slot: "children" }, at)).toBe(code);
    expect(rw(code, { op: "text", slot: "children", text: "Hi" }, at)).toBe(`const a = <Card media={<img />}>Hi</Card>;\n`);
    expect(refusal(() => rw(code, { op: "clear", slot: "children" }, at))).toBe("unchanged");
  });

  it("keeps the one-per-line layout when filling, and closes a multi-line element on its last line", () => {
    const code = `const a = (\n  <Card\n    media={<img />}\n  >\n    old\n  </Card>\n);\n`;
    const at = { line: 2, column: 3 };
    expect(rw(code, { op: "fill", slot: "children", jsx: "<Badge />" }, at)).toBe(`const a = (\n  <Card\n    media={<img />}\n  >\n    <Badge />\n  </Card>\n);\n`);
    expect(rw(code, { op: "clear", slot: "children" }, at)).toBe(`const a = (\n  <Card\n    media={<img />}\n  />\n);\n`);
  });

  it("never overwrites code: children that are only code are the agent's, and fill/replace refuse to delete it", () => {
    const code = `const a = <Card media={<img />}>{loading ? <Spinner /> : <List />}</Card>;\n`;
    const at = { line: 1, column: 11 };
    expect(readJsxSlots(code, "a.tsx", 1, 11, CARD).slots[0]).toMatchObject({ name: "children", written: "code", editable: false });
    expect(refusal(() => rw(code, { op: "fill", slot: "children", jsx: "<Badge />" }, at))).toBe("code");
    expect(refusal(() => rw(code, { op: "text", slot: "children", text: "x" }, at))).toBe("code");
    expect(refusal(() => rw(PAGE, { op: "replace", slot: "children", index: 2, jsx: "<Badge />" }))).toBe("code");
    expect(rw(code, { op: "insert", slot: "children", jsx: "<Badge />" }, at)).toContain("<List />}<Badge /></Card>");
  });

  it("refuses to clear required children", () => {
    const needs = extractComponents(`export function Box({ children }: { children: React.ReactNode }) { return <div>{children}</div>; }`)[0]!;
    const code = `const a = <Box>x</Box>;\n`;
    expect(refusal(() => rewriteSlot(code, "a.tsx", { line: 1, column: 11 }, { op: "clear", slot: "children" }, needs))).toBe("required");
  });
});

describe("rewriteSlot: prop slots", () => {
  it("fills an unset prop, replaces an element, and turns one element into a fragment on add", () => {
    const code = `const a = <Card media={<img />} />;\n`;
    const at = { line: 1, column: 11 };
    expect(rw(code, { op: "fill", slot: "footer", jsx: "<Button />" }, at)).toBe(`const a = <Card media={<img />} footer={<Button />} />;\n`);
    expect(rw(code, { op: "replace", slot: "media", index: 0, jsx: "<Avatar />" }, at)).toBe(`const a = <Card media={<Avatar />} />;\n`);
    expect(rw(code, { op: "insert", slot: "media", jsx: "<Badge />" }, at)).toBe(`const a = <Card media={<><img /><Badge /></>} />;\n`);
  });

  it("edits a fragment's items: add, move, remove, and removes the prop with the last one", () => {
    const at = AT;
    expect(rw(PAGE, { op: "insert", slot: "footer", jsx: "<Link />" })).toContain("footer={<><Button>Save</Button><Button>Cancel</Button><Link /></>}");
    expect(rw(PAGE, { op: "move", slot: "footer", index: 0, to: 1 })).toContain("footer={<><Button>Cancel</Button><Button>Save</Button></>}");
    const one = rw(PAGE, { op: "clear", slot: "footer", index: 0 }, at);
    expect(one).toContain("footer={<><Button>Cancel</Button></>}");
    expect(rw(one, { op: "clear", slot: "footer", index: 0 }, at)).not.toContain("footer=");
  });

  it("sets text as a string attribute and clears a prop", () => {
    expect(rw(PAGE, { op: "text", slot: "title", text: 'Say "hi"' })).toContain('<Card title={"Say \\"hi\\""} footer=');
    expect(rw(PAGE, { op: "text", slot: "title", text: "Hello" })).toContain('<Card title="Hello" footer=');
    expect(rw(PAGE, { op: "clear", slot: "title" })).toContain("<Card footer=");
    expect(refusal(() => rw(PAGE, { op: "clear", slot: "media" }))).toBe("required");
  });

  it("leaves render props to the agent, except clearing them", () => {
    expect(refusal(() => rw(PAGE, { op: "fill", slot: "renderBadge", jsx: "<X />" }))).toBe("code");
    expect(rw(PAGE, { op: "clear", slot: "renderBadge" })).not.toContain("renderBadge");
  });

  it("adds the component's import and reports where the instance starts now", () => {
    const r = rewriteSlot(PAGE, "src/Page.tsx", AT, { op: "insert", slot: "children", jsx: "<Icon />" }, CARD, { name: "Icon", from: "./Icon" });
    expect(r.code.startsWith(`import { Card } from "./Card";\nimport { Icon } from "./Icon";\n`)).toBe(true);
    expect(r).toMatchObject({ line: 6, column: 5, summary: "<Card> children: added <Icon>", importAdded: 'import { Icon } from "./Icon";' });
    expect(refusal(() => rewriteSlot(`import { Icon } from "lucide";\n${PAGE}`, "src/Page.tsx", { line: 6, column: 5 }, { op: "insert", slot: "children", jsx: "<Icon />" }, CARD, { name: "Icon", from: "./Icon" }))).toBe("name-clash");
  });
});

describe("slot JSX and request parsing", () => {
  it("defaults required props: first union value, false, 0, a stand-in for text; leaves the rest to the designer", () => {
    const c = extractComponents(`export function Tag({ a }: { tone: "info" | "warn"; on: boolean; n: number; label: string; icon: ReactNode; onPick: () => void; opt?: string; children?: ReactNode }) { return <b />; }`)[0]!;
    expect(requiredDefaults(c)).toEqual({ props: { tone: "info", on: false, n: 0, label: "Label", icon: "Icon" }, missing: ["onPick"] });
    expect(slotJsx(c).jsx).toBe('<Tag tone="info" on={false} n={0} label="Label" icon="Icon">Tag</Tag>');
  });

  it("parses only well-formed ops", () => {
    expect(parseSlotOp({ op: "fill", slot: "footer", component: { name: "B", file: "src/B.tsx" } })).toEqual({ op: "fill", slot: "footer", component: { name: "B", file: "src/B.tsx" } });
    expect(parseSlotOp({ op: "move", slot: "children", index: 0, to: 1 })).toEqual({ op: "move", slot: "children", index: 0, to: 1 });
    expect(parseSlotOp({ op: "move", slot: "children", index: 0, to: 3 })).toBeNull();
    expect(parseSlotOp({ op: "fill", slot: "footer", jsx: "<script />" })).toBeNull();
    expect(parseSlotOp({ op: "clear", slot: "a b" })).toBeNull();
  });
});

describe("editSlot / inspectSlots on disk", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
    clearComponentCache();
  });

  it("reads an instance's slots and fills one with a library component, importing it", async () => {
    dir = mkdtempSync(join(tmpdir(), "inspa-slots-"));
    mkdirSync(join(dir, "src/components"), { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", dependencies: { react: "*" } }));
    writeFileSync(
      join(dir, "src/components/Card.tsx"),
      `import type { ReactNode } from "react";\nexport function Card({ title, children }: { title?: ReactNode; children?: ReactNode }) {\n  return <section>{title}{children}</section>;\n}\n`,
    );
    writeFileSync(join(dir, "src/components/Badge.tsx"), `export function Badge({ tone }: { tone: "info" | "warn" }) {\n  return <span className={tone} />;\n}\n`);
    writeFileSync(join(dir, "src/App.tsx"), `import { Card } from "./components/Card";\n\nexport function App() {\n  return <Card title="Hi">Body</Card>;\n}\n`);
    const info = await inspectSlots(dir, "src/App.tsx:4:10");
    expect(info.component).toEqual({ name: "Card", file: "src/components/Card.tsx" });
    expect(info.slots.map((s) => [s.name, s.written])).toEqual([["children", "jsx"], ["title", "text"]]);
    const r = await editSlot(dir, { src: "src/App.tsx:4:10", op: { op: "fill", slot: "title", component: { name: "Badge", file: "src/components/Badge.tsx" } } });
    expect(readFileSync(join(dir, "src/App.tsx"), "utf8")).toBe(
      `import { Card } from "./components/Card";\nimport { Badge } from "./components/Badge";\n\nexport function App() {\n  return <Card title={<Badge tone="info" />}>Body</Card>;\n}\n`,
    );
    expect(r).toMatchObject({ file: "src/App.tsx", src: "src/App.tsx:5:10", tag: "Card", slot: "title", summary: "<Card> title: filled with <Badge>", missing: [] });
    expect(r.diff.diff).toContain('+  return <Card title={<Badge tone="info" />}>Body</Card>;');
  });
});
