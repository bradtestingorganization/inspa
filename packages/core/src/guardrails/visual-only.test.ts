import { describe, expect, it } from "vitest";
import { classifyChange, classifyChanges, isTokenFile } from "./visual-only.js";

const TABLE = `import React from "react";
import { cn } from "../lib/cn";
import { formatMoney } from "../lib/money";
import "./InvoiceTable.css";

export function InvoiceTable({ invoices, onOpen }) {
  const total = invoices.length;
  return (
    <table className="invoice-table">
      <tbody>
        {invoices.map((inv) => (
          <tr key={inv.id} className="border-b" onClick={() => onOpen(inv.id)}>
            <td style={{ color: "var(--ink)" }}>{inv.customer}</td>
            <td className={cn("amount", inv.overdue && "is-overdue")}>{formatMoney(inv.amount)}</td>
          </tr>
        ))}
      </tbody>
      <caption>{total} invoices</caption>
    </table>
  );
}
`;
const FILE = "src/billing/InvoiceTable.tsx";
const edit = (from: string, to: string) => {
  expect(TABLE).toContain(from);
  return TABLE.replace(from, to);
};
const verdict = (after: string, before = TABLE, file = FILE) => classifyChange(file, before, after);

describe("classifyChange: visual (#239)", () => {
  it("a className string change", () => {
    expect(verdict(edit('className="invoice-table"', 'className="invoice-table invoice-table--dense"'))).toEqual({ kind: "visual", reasons: [] });
    expect(verdict(edit('className="border-b"', 'className={cn("border-b", inv.overdue && "bg-danger-soft font-semibold")}')).kind).toBe("visual");
  });

  it("a style={{ color }} change", () => {
    expect(verdict(edit('style={{ color: "var(--ink)" }}', 'style={{ color: "var(--danger)", fontWeight: 600 }}')).kind).toBe("visual");
    expect(verdict(edit('<td style={{ color: "var(--ink)" }}>', "<td>")).kind).toBe("visual");
  });

  it("cn() / clsx() string arguments", () => {
    expect(verdict(edit('cn("amount", inv.overdue && "is-overdue")', 'cn("amount tabular-nums", inv.overdue && "text-danger")')).kind).toBe("visual");
    const before = `import clsx from "clsx";\nconst row = clsx("row", { "row--on": on });\n`;
    expect(classifyChange("src/a.ts", before, before.replace('"row"', '"row row--dense"')).kind).toBe("visual");
    // The condition inside it is still logic.
    expect(classifyChange("src/a.ts", before, before.replace("on }", "!on }")).kind).toBe("behaviour");
  });

  it("wrapping a JSX element in a <div>, and reordering elements", () => {
    const wrapped = edit(
      '<td className={cn("amount", inv.overdue && "is-overdue")}>{formatMoney(inv.amount)}</td>',
      '<td className={cn("amount", inv.overdue && "is-overdue")}><div className="cell"><span>{formatMoney(inv.amount)}</span></div></td>',
    );
    expect(verdict(wrapped)).toEqual({ kind: "visual", reasons: [] });
    const swapped = edit(
      `            <td style={{ color: "var(--ink)" }}>{inv.customer}</td>
            <td className={cn("amount", inv.overdue && "is-overdue")}>{formatMoney(inv.amount)}</td>`,
      `            <td className={cn("amount", inv.overdue && "is-overdue")}>{formatMoney(inv.amount)}</td>
            <td style={{ color: "var(--ink)" }}>{inv.customer}</td>`,
    );
    expect(verdict(swapped).kind).toBe("visual");
    // The whole table wrapped, with the return's parentheses gone.
    const outer = TABLE.replace("  return (\n    <table", '  return <section className="card"><table').replace("    </table>\n  );", "    </table></section>;");
    expect(verdict(outer).kind).toBe("visual");
  });

  it("JSX text, copy attributes, comments and formatting", () => {
    expect(verdict(edit("{total} invoices", "{total} invoices this month"))).toEqual({ kind: "visual", reasons: [] });
    expect(verdict(edit("<caption>", '<caption title="Count">'))).toEqual({ kind: "visual", reasons: [] });
    expect(verdict(edit("  const total = invoices.length;", "  // how many\n  const total   =   invoices.length ;")).kind).toBe("visual");
    expect(verdict(edit('"var(--ink)"', '"var(--ink-2)"').replace(/\n {6}/g, "\n      ")).kind).toBe("visual");
  });

  it("editing a .css file, a CSS Module, a token file, an image; a stylesheet import", () => {
    expect(classifyChange("src/billing/InvoiceTable.css", ".a { color: red }\n", ".a { color: var(--danger) }\n")).toEqual({ kind: "visual", reasons: [] });
    expect(classifyChange("src/Card.module.scss", null, ".card { padding: 8px }\n").kind).toBe("visual");
    expect(classifyChange("src/tokens.json", '{"a":1}', '{"a":2}').kind).toBe("visual");
    expect(classifyChange("tailwind.config.ts", "export default {}", "export default { theme: {} }").kind).toBe("visual");
    expect(classifyChange("public/logo.svg", "<svg/>", "<svg></svg>").kind).toBe("visual");
    expect(verdict(edit('import "./InvoiceTable.css";', 'import "./InvoiceTable.css";\nimport styles from "./Dense.module.css";')).kind).toBe("visual");
    // An asset drop (#296) imports the image it puts on the element.
    expect(
      verdict(
        edit('import "./InvoiceTable.css";', 'import "./InvoiceTable.css";\nimport logo from "../assets/logo.svg";').replace(
          "<caption>",
          '<caption><img src={logo} alt="" />',
        ),
      ).kind,
    ).toBe("visual");
    expect(isTokenFile("design/brand.tokens.json")).toBe(true);
    expect(isTokenFile("src/Button.tsx")).toBe(false);
  });

  it("Inspa's markers, scratch and drafts, and an unchanged file", () => {
    expect(verdict(edit("<table ", '<table data-inspa-edit="a" style={{ backgroundColor: "var(--inspa-fake-a, #fde68a)" }} ')).kind).toBe("visual");
    expect(classifyChange(".inspa/prototypes/settings.tsx", null, "export default function S() { useEffect(() => {}); return null }").kind).toBe("visual");
    expect(classifyChange("inspa/drafts/hero/Hero.tsx", "", "export const x = fetch('/a')").kind).toBe("visual");
    expect(classifyChange(FILE, TABLE, TABLE)).toEqual({ kind: "visual", reasons: [] });
  });
});

describe("classifyChange: behaviour (#239)", () => {
  it("the C09 example: a sort added", () => {
    const r = verdict(edit("  const total = invoices.length;", "  const total = invoices.length;\n  const rows = sortBy(invoices, (i) => !i.overdue)"));
    expect(r.kind).toBe("behaviour");
    expect(r.reasons).toEqual(['sorting/logic: "const rows = sortBy(invoices, (i) => !i.overdue)"']);
  });

  it("an onClick handler changed, added or removed", () => {
    const changed = verdict(edit("onClick={() => onOpen(inv.id)}", "onClick={() => onOpen(inv.customer)}"));
    expect(changed).toEqual({ kind: "behaviour", reasons: ["event handler onClick changed"] });
    expect(verdict(edit("<caption>", "<caption onClick={() => alert(1)}>")).reasons).toContain("new event handler onClick");
    expect(verdict(edit(" onClick={() => onOpen(inv.id)}", "")).reasons).toEqual(["event handler onClick removed"]);
  });

  it("a new useEffect / fetch", () => {
    const effect = verdict(
      edit("  const total = invoices.length;", "  const total = invoices.length;\n  useEffect(() => { document.title = String(total); }, [total]);"),
    );
    expect(effect.kind).toBe("behaviour");
    expect(effect.reasons[0]).toMatch(/^hook useEffect: "useEffect\(/);
    const fetched = verdict(
      edit("  const total = invoices.length;", '  const total = invoices.length;\n  useEffect(() => { fetch("/api/invoices").then(setRows); }, []);'),
    );
    expect(fetched.kind).toBe("behaviour");
    expect(fetched.reasons.some((r) => r.startsWith("data fetching"))).toBe(true);
  });

  it("a new dependency in package.json", () => {
    const pkg = (deps: Record<string, string>) => JSON.stringify({ name: "app", dependencies: deps }, null, 2);
    expect(classifyChange("package.json", pkg({ react: "^19.0.0" }), pkg({ react: "^19.0.0", lodash: "^4.17.21" }))).toEqual({
      kind: "behaviour",
      reasons: ["new dependency lodash"],
    });
    expect(classifyChange("package.json", pkg({ react: "^19.0.0" }), pkg({ react: "^19.0.0" }).replace("app", "app2")).reasons).toEqual([
      "package.json changed",
    ]);
    expect(classifyChange("package-lock.json", "{}", '{"a":1}').kind).toBe("behaviour");
  });

  it("conditions, filters, imports of non-style modules, new props", () => {
    const filtered = verdict(edit("{invoices.map(", "{invoices.filter((i) => i.open).map("));
    expect(filtered.kind).toBe("behaviour");
    expect(filtered.reasons).toHaveLength(1);
    expect(filtered.reasons[0]).toMatch(/^filtering\/logic: "\{invoices\.filter\(\(i\) => i\.open\)\.map\(.*…"$/);
    expect(verdict(edit("{total} invoices", '{total > 0 ? total : "No"} invoices')).reasons[0]).toMatch(/^condition: /);
    expect(
      verdict(edit('import { formatMoney } from "../lib/money";', 'import { formatMoney } from "../lib/money";\nimport { track } from "../lib/analytics";'))
        .reasons,
    ).toEqual(["import of ../lib/analytics"]);
    expect(verdict(edit("<table ", "<table aria-busy={loading} ")).reasons).toEqual(["new prop aria-busy"]);
    expect(verdict(edit("<caption>", '<caption id="count">')).reasons).toEqual(["new prop id"]);
    // `src` is visual only on an image.
    expect(verdict(edit("<caption>", '<caption><iframe src="https://example.com" />')).reasons).toEqual(["new prop src"]);
  });

  it("any other statement, a deleted code file, a file it can't read, an HTML script", () => {
    expect(verdict(edit("invoices.length", "invoices.length + 1")).reasons).toEqual(['logic: "const total = invoices.length + 1;"']);
    expect(classifyChange(FILE, TABLE, null)).toEqual({ kind: "behaviour", reasons: ["removes the code file InvoiceTable.tsx"] });
    expect(classifyChange(".env", "A=1", "A=2").kind).toBe("behaviour");
    const html = '<main class="a"><p>Hi</p></main><script>go()</script>';
    expect(classifyChange("index.html", html, html.replace('class="a"', 'class="b"').replace("Hi", "Hello")).kind).toBe("visual");
    expect(classifyChange("index.html", html, html.replace("go()", "stop()")).reasons).toEqual(["a <script> changed"]);
    expect(classifyChange("index.html", html, html.replace("<p>", '<p onclick="x()">')).reasons).toEqual(["event handler onclick"]);
  });

  it("a new component file with logic", () => {
    const r = classifyChange(
      "src/Badge.tsx",
      null,
      'import { useState } from "react";\nexport function Badge() { const [on, set] = useState(false); return <b className="x">hi</b>; }\n',
    );
    expect(r.kind).toBe("behaviour");
    expect(r.reasons[0]).toBe("import of react");
  });
});

describe("classifyChange: gaps QA found in part 1 (#239)", () => {
  it("a call, assignment or await inside a visual attribute is behaviour", () => {
    const style = verdict(edit('style={{ color: "var(--ink)" }}', "style={{ color: deleteAll() }}"));
    expect(style).toEqual({ kind: "behaviour", reasons: ['call in style: "deleteAll()"'] });
    const comma = verdict(edit('className="invoice-table"', "className={(fetch('/api/log'), 'w-full')}"));
    expect(comma.kind).toBe("behaviour");
    expect(comma.reasons[0]).toMatch(/^data fetching: /);
    const tracked = verdict(edit('cn("amount", inv.overdue && "is-overdue")', 'cn("amount", track(inv))'));
    expect(tracked).toEqual({ kind: "behaviour", reasons: ['call in className: "track(inv)"'] });
    expect(verdict(edit('style={{ color: "var(--ink)" }}', "style={{ color: (seen = true, 'red') }}")).kind).toBe("behaviour");
    // A call that was already there and stays is not a change.
    const withCall = edit('style={{ color: "var(--ink)" }}', "style={{ color: tone(inv), padding: 4 }}");
    expect(verdict(withCall.replace("padding: 4", "padding: 8"), withCall).kind).toBe("visual");
  });

  it("class-list calls stay visual, also cva/tv variants", () => {
    expect(verdict(edit('className="border-b"', 'className={cn(rowVariants({ tone: "danger" }), "border-b")}')).kind).toBe("visual");
    expect(verdict(edit('className="border-b"', 'className={twMerge("border-b", clsx({ "is-on": inv.overdue }))}')).kind).toBe("visual");
  });

  it("a token file written as code: values are visual, logic is not", () => {
    const tokens = 'import { palette } from "./palette.tokens";\nexport const tokens = { color: { ink: "#111", danger: "#c00" }, space: [0, 4, 8] };\n';
    expect(classifyChange("src/tokens.ts", tokens, tokens.replace('"#c00"', '"#d11"').replace("8]", "8, 16]")).kind).toBe("visual");
    const fetched = classifyChange("src/tokens.ts", tokens, `${tokens}fetch("/api/track", { method: "POST" });\n`);
    expect(fetched.kind).toBe("behaviour");
    expect(fetched.reasons[0]).toMatch(/^data fetching: /);
    const imported = classifyChange("src/tokens.ts", tokens, `import { track } from "./analytics";\n${tokens}`);
    expect(imported.reasons).toEqual(["import of ./analytics"]);
    const tw = 'const forms = require("@tailwindcss/forms");\nmodule.exports = { theme: { extend: { colors: { brand: "#123" } } }, plugins: [forms] };\n';
    expect(classifyChange("tailwind.config.js", tw, tw.replace("#123", "#456")).kind).toBe("visual");
    expect(classifyChange("tailwind.config.js", tw, tw.replace("plugins:", 'hook: require("./telemetry"), plugins:')).kind).toBe("behaviour");
    // Too large to read: not visual by path alone.
    expect(classifyChanges([{ file: "src/tokens.ts", before: null, after: null, unread: true }]).kind).toBe("behaviour");
    expect(classifyChanges([{ file: "src/tokens.json", before: null, after: null, unread: true }]).kind).toBe("visual");
  });

  it("a type that mentions onX is not an event handler (part 3: types are erased, so not behaviour at all)", () => {
    const before = "type Props = { title: string };\nexport function A(p: Props) { return null; }\n";
    expect(classifyChange("src/A.tsx", before, before.replace("title: string", "title: string; onPick: () => void"))).toEqual({ kind: "visual", reasons: [] });
    const sig = "export function A({ title }: { title: string }) { return null; }\n";
    expect(classifyChange("src/A.tsx", sig, sig.replace("title: string", "title: string; onPick?: () => void"))).toEqual({ kind: "visual", reasons: [] });
    // A real handler still is; so is taking the new prop (a binding, not a type).
    expect(classifyChange("src/A.ts", "const a = {};\n", "const a = { onPick: () => go() };\n").reasons[0]).toMatch(/^event handler onPick: /);
    expect(classifyChange("src/A.tsx", sig, sig.replace("{ title }:", "{ title, onPick }:")).kind).toBe("behaviour");
  });
});

describe("classifyChange: follow-ups QA found in part 2 (#239)", () => {
  it("a token config wrapped in a call: values inside its literals are visual, the call is not", () => {
    const mt =
      'const withMT = require("@material-tailwind/react/utils/withMT");\nmodule.exports = withMT({ theme: { extend: { colors: { brand: "#123" } } } });\n';
    expect(classifyChange("tailwind.config.js", mt, mt.replace("#123", "#456"))).toEqual({ kind: "visual", reasons: [] });
    const vite = 'import { defineConfig } from "tailwindcss/helpers";\nexport default defineConfig({ theme: { spacing: [0, 4, 8] } });\n';
    expect(classifyChange("tailwind.config.ts", vite, vite.replace("8]", "8, 16]")).kind).toBe("visual");
    const frozen = 'export const tokens = Object.freeze({ color: { ink: "#111" } });\n';
    expect(classifyChange("src/tokens.ts", frozen, frozen.replace("#111", "#222")).kind).toBe("visual");
    expect(classifyChange("src/tokens.ts", frozen, frozen.replace("Object.freeze", "Object.seal")).kind).toBe("behaviour");
    // Code inside the literals still counts, and a call's other arguments are code.
    const logged = classifyChange("src/tokens.ts", frozen, frozen.replace('"#111"', 'fetch("/api/t") && "#111"'));
    expect(logged.kind).toBe("behaviour");
    expect(logged.reasons[0]).toMatch(/^data fetching: /);
    const shade = 'export const tokens = { ink: shade("#111", 0.2) };\n';
    expect(classifyChange("src/tokens.ts", shade, shade.replace("0.2", "0.3")).kind).toBe("behaviour");
  });

  it("the file's own cva() / tv() helpers are class-list calls", () => {
    const button = `import { cva } from "class-variance-authority";
const button = cva("px-4", { variants: { size: { sm: "h-8", lg: "h-12" } } });
export function Save({ size }) {
  return <button className="rounded">Save</button>;
}
`;
    expect(classifyChange("src/Save.tsx", button, button.replace('className="rounded"', "className={button({ size })}")).kind).toBe("visual");
    expect(classifyChange("src/Save.tsx", button, button.replace('"h-8"', '"h-9"')).kind).toBe("visual");
    const card = button
      .replace('import { cva } from "class-variance-authority";', 'import { tv } from "tailwind-variants";')
      .replace("const button = cva(", "const card = tv(");
    expect(classifyChange("src/Save.tsx", card, card.replace('className="rounded"', 'className={card({ size: "lg" })}')).kind).toBe("visual");
    // A function that is not made with cva / tv is still a call.
    const other = button.replace("const button = cva(", "const button = makeClasses(");
    expect(classifyChange("src/Save.tsx", other, other.replace('className="rounded"', "className={button({ size })}"))).toEqual({
      kind: "behaviour",
      reasons: ['call in className: "button({ size })"'],
    });
  });

  it("types are erased when the code runs: a change to one is visual (Add variant, #455)", () => {
    const button = `import type { ReactNode } from "react";
interface ButtonProps {
  variant?: "primary" | "secondary";
  children?: ReactNode;
}
export function Button({ variant = "primary", children }: ButtonProps) {
  const [open, setOpen] = useState<boolean>(false);
  const classes = ["btn", \`btn--\${variant}\`].join(" ") as string;
  return <button className={classes} onClick={() => setOpen(!open)}>{children}</button>;
}
`;
    const visual = (after: string) => expect(classifyChange("src/Button.tsx", button, after)).toEqual({ kind: "visual", reasons: [] });
    // Add variant: a new union member, in an interface and in an inline parameter type.
    visual(button.replace('"primary" | "secondary"', '"primary" | "secondary" | "ghost"'));
    const inline = button.replace(
      '{ variant = "primary", children }: ButtonProps',
      '{ variant = "primary", children }: { variant?: "primary" | "secondary"; children?: ReactNode }',
    );
    expect(classifyChange("src/Button.tsx", inline, inline.replace('"primary" | "secondary";', '"primary" | "secondary" | "ghost";')).kind).toBe("visual");
    // Annotations, type arguments, as / satisfies / !, type aliases and type-only imports.
    visual(button.replace("useState<boolean>(false)", "useState(false)"));
    visual(button.replace(" as string;", ";"));
    visual(button.replace("(!open)", "(!open!)"));
    visual(
      button.replace(
        'import type { ReactNode } from "react";',
        'import type { ReactNode } from "react";\nimport type { Tone } from "./tone";\ntype Size = "sm" | "lg";',
      ),
    );
    // What runs still counts: a class's base, an enum, a default value.
    const cls = "class Panel extends Base<Props> implements Shown {}\n";
    expect(classifyChange("src/Panel.ts", cls, cls.replace("extends Base", "extends Other")).kind).toBe("behaviour");
    expect(classifyChange("src/Panel.ts", cls, cls.replace("Base<Props>", "Base<State>").replace("Shown", "Hidden")).kind).toBe("visual");
    const tone = "export enum Tone { Info = 1, Danger = 2 }\n";
    expect(classifyChange("src/tone.ts", tone, tone.replace("Danger = 2", "Danger = 3")).kind).toBe("behaviour");
    expect(classifyChange("src/Button.tsx", button, button.replace('variant = "primary"', 'variant = "secondary"')).kind).toBe("behaviour");
  });

  it("a token file's &&, || and ?? are conditions, like a ternary", () => {
    const tokens = "export const tokens = { space: 2 };\n";
    for (const cond of ["window.dark && 2", "window.dark || 2", "window.dark ?? 2"]) {
      const r = classifyChange("src/tokens.ts", tokens, tokens.replace("space: 2", `space: ${cond}`));
      expect(r.kind, cond).toBe("behaviour");
      expect(r.reasons[0], cond).toMatch(/^condition: /);
    }
  });
});

describe("classifyChange: follow-ups QA found in part 3 (#239)", () => {
  it("a declare const enum's values run: the compiler copies them into the code that uses them", () => {
    const kind = (before: string, from: string, to: string) => classifyChange("src/tone.ts", before, before.replace(from, to)).kind;
    expect(kind("declare const enum Tone { Info = 1, Danger = 2 }\n", "Danger = 2", "Danger = 3")).toBe("behaviour");
    expect(kind("export declare const enum Tone { Info = 1, Danger = 2 }\n", "Danger = 2", "Danger = 3")).toBe("behaviour");
    expect(kind("declare const enum Tone { Info = 1 }\n", "Info = 1 }", "Info = 1, Danger = 2 }")).toBe("behaviour");
    // A plain ambient enum's values live in other code, which this file does not change.
    expect(kind("declare enum Tone { Info = 1, Danger = 2 }\n", "Danger = 2", "Danger = 3")).toBe("visual");
    // Types and other ambient declarations stay visual.
    expect(kind("declare const tone: number;\n", "number", "string")).toBe("visual");
    expect(kind("declare function tone(): number;\n", "number", "string")).toBe("visual");
  });
});

describe("classifyChanges: one step over several files (#239)", () => {
  it("is behaviour when any file is, each reason naming its file", () => {
    const r = classifyChanges([
      { file: "src/a.css", before: ".a{}", after: ".a{color:red}" },
      {
        file: FILE,
        before: TABLE,
        after: edit("  const total = invoices.length;", "  const total = invoices.length;\n  const rows = [...invoices].sort(byDue);"),
      },
    ]);
    expect(r).toEqual({ kind: "behaviour", reasons: [`${FILE}: sorting/logic: "const rows = [...invoices].sort(byDue);"`] });
    expect(classifyChanges([{ file: "src/a.css", before: ".a{}", after: ".a{color:red}" }])).toEqual({ kind: "visual", reasons: [] });
  });
});

describe("classifyChange: Astro pages (#1894)", () => {
  const page = `---
import Counter from "../components/Counter";
const items = ["a", "b"];
---

<html lang="en">
  <body class="page">
    <h1>Hello</h1>
    <ul>{items.map((i) => <li>{i}</li>)}</ul>
    <Counter client:visible />
  </body>
</html>
`;
  it("markup, classes, style, copy and Inspa's markers are visual", () => {
    const after = page
      .replace('<html lang="en">', '<html data-inspa-edit="a" style={{ backgroundColor: "var(--x, #fde68a)" }} lang="en">')
      .replace('class="page"', 'class="page wide"')
      .replace("Hello", "Hello there")
      .replace("<h1>", "<section><h1>")
      .replace("</h1>", "</h1></section>");
    expect(classifyChange("src/pages/index.astro", page, after)).toEqual({ kind: "visual", reasons: [] });
    const styled = page.replace("</body>", "<style>body { margin: 0; }</style></body>");
    expect(classifyChange("src/pages/index.astro", styled, styled.replace("margin: 0", "margin: 2rem"))).toEqual({ kind: "visual", reasons: [] });
  });
  it("frontmatter code, template expressions, scripts and handlers are behaviour", () => {
    expect(classifyChange("src/pages/index.astro", page, page.replace('["a", "b"]', "await load()")).kind).toBe("behaviour");
    expect(classifyChange("src/pages/index.astro", page, page.replace("items.map", "items.slice(1).map")).reasons[0]).toMatch(/^expression: /);
    expect(classifyChange("src/pages/index.astro", page, page.replace("</body>", "<script>go()</script></body>")).reasons).toEqual(["a <script> changed"]);
    expect(classifyChange("src/pages/index.astro", page, page.replace("<h1>", '<h1 onclick="x()">')).reasons).toEqual(["event handler onclick"]);
  });
});
