import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkRebuilt, componentsWithSource, wrappedTag, type RebuiltComponent } from "./rebuilt.js";

const button: RebuiltComponent = {
  name: "Button",
  file: "src/components/Button.tsx",
  source: `export function Button({ className, ...rest }: Props) {
  return <button className={["btn", className].join(" ")} {...rest} />;
}
`,
};

const link: RebuiltComponent = {
  name: "AppLink",
  file: "src/ui/AppLink.tsx",
  source: `// A styled anchor.
export const AppLink = (p: Props) => (
  <a className="link" href={p.href}>{p.children}</a>
);
`,
};

const before = `export function Page() {
  return (
    <main>
      <h1>Invoices</h1>
    </main>
  );
}
`;
const withRaw = (line: string) => before.replace("      <h1>Invoices</h1>", `      <h1>Invoices</h1>\n${line}`);

describe("wrappedTag", () => {
  it("reads the returned root element, else goes by name", () => {
    expect(wrappedTag(button)).toBe("button");
    expect(wrappedTag(link)).toBe("a");
    expect(wrappedTag({ name: "Input", file: "x.tsx" })).toBe("input");
    expect(wrappedTag({ name: "Card", file: "x.tsx", source: "export function Card() { return <div />; }" })).toBeUndefined();
  });

  it("reads each export's own root in a file with several", () => {
    const source = `export function CardLink() { return <a href="#" />; }\nexport function Card() { return <section />; }\n`;
    expect(wrappedTag({ name: "Card", file: "Card.tsx", source })).toBeUndefined();
    expect(wrappedTag({ name: "CardLink", file: "Card.tsx", source })).toBe("a");
  });
});

describe("checkRebuilt", () => {
  it("flags an added raw <button> when Button wraps button", () => {
    const after = { "src/pages/Page.tsx": withRaw(`      <button className="btn">Pay</button>`) };
    expect(checkRebuilt({ before: { "src/pages/Page.tsx": before }, after, components: [button] })).toEqual([
      {
        file: "src/pages/Page.tsx",
        line: 5,
        kind: "rebuilt-component",
        value: "<button>",
        suggestion: "<Button> (src/components/Button.tsx)",
      },
    ]);
  });

  it("flags an added raw <a> when a link component wraps a", () => {
    const after = { "src/pages/Page.tsx": withRaw(`      <a href="/invoices/1">Open</a>`) };
    const out = checkRebuilt({ before: { "src/pages/Page.tsx": before }, after, components: [button, link] });
    expect(out.map((f) => [f.line, f.value, f.suggestion])).toEqual([[5, "<a>", "<AppLink> (src/ui/AppLink.tsx)"]]);
  });

  it("flags nothing without a wrapping component, or on lines that were already there", () => {
    const after = { "src/pages/Page.tsx": withRaw(`      <button>Pay</button>`) };
    expect(checkRebuilt({ before: { "src/pages/Page.tsx": before }, after, components: [link] })).toEqual([]);
    expect(checkRebuilt({ before: after, after, components: [button] })).toEqual([]);
    expect(checkRebuilt({ before: {}, after, components: [] })).toEqual([]);
  });

  it("never flags the component's own file, its folder, tests or stories", () => {
    const raw = `export const X = () => <button>Go</button>;\n`;
    const after = {
      "src/components/Button.tsx": raw,
      "src/components/IconButton.tsx": raw,
      "src/pages/Page.test.tsx": raw,
      "src/pages/Page.stories.tsx": raw,
      "src/pages/Page.tsx": raw,
    };
    const out = checkRebuilt({ before: {}, after, components: [button] });
    expect(out.map((f) => f.file)).toEqual(["src/pages/Page.tsx"]);
  });

  it("skips a raw element that spreads props (a wrapper being built), and comments", () => {
    const after = {
      "src/pages/Page.tsx": withRaw(`      <button {...props} />\n      {/* <button> */}\n      // <button>`),
    };
    expect(checkRebuilt({ before: { "src/pages/Page.tsx": before }, after, components: [button] })).toEqual([]);
  });

  it("does not mistake <abbr>, <article> or <Button> for raw elements", () => {
    const after = { "src/pages/Page.tsx": withRaw(`      <abbr>x</abbr><article /><Button>Pay</Button><table-row />`) };
    expect(checkRebuilt({ before: { "src/pages/Page.tsx": before }, after, components: [button, link] })).toEqual([]);
  });
});

describe("componentsWithSource", () => {
  it("reads discovered components with their source, prefixing paths", () => {
    const root = mkdtempSync(path.join(tmpdir(), "inspa-rebuilt-"));
    try {
      mkdirSync(path.join(root, "src/components"), { recursive: true });
      writeFileSync(path.join(root, "src/components/Button.tsx"), button.source!);
      const out = componentsWithSource(root, {}, "apps/web");
      expect(out).toHaveLength(1);
      expect(out[0]!.file).toBe("apps/web/src/components/Button.tsx");
      expect(wrappedTag(out[0]!)).toBe("button");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
