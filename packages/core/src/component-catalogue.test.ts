import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  catalogueProps,
  componentCatalogue,
  componentVariants,
  exportNameIn,
  pageFilesByName,
  storyVariants,
  stillUrl,
  usedOnRoutes,
} from "./component-catalogue.js";
import { extractComponents } from "./components.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const LEDGERLY = path.resolve(here, "../../../examples/ledgerly");

const one = (text: string, file = "C.tsx") => {
  const [c] = extractComponents(text, file);
  if (!c) throw new Error("no component");
  return c;
};

describe("catalogue props (#1607)", () => {
  it("reads union literals as values and as one variant per value", () => {
    const c = one(`
      export interface ButtonProps { variant?: "primary" | "secondary"; label: string }
      export function Button({ variant = "primary", label }: ButtonProps) { return <button>{label}</button>; }
    `);
    const props = catalogueProps(c.props);
    expect(props.find((p) => p.name === "variant")).toEqual({
      name: "variant",
      type: '"primary" | "secondary"',
      required: false,
      default: "primary",
      values: ["primary", "secondary"],
    });
    expect(props.find((p) => p.name === "label")).toMatchObject({ required: true });
    expect(componentVariants(c).map((v) => [v.label, v.props])).toEqual([
      ["primary", { variant: "primary" }],
      ["secondary", { variant: "secondary" }],
    ]);
  });

  it("a prop with a default is not required, even when its type says so", () => {
    const c = one(`
      type Size = "sm" | "md";
      export function Chip({ size = "md", tone }: { size: Size; tone?: string }) { return <i />; }
    `);
    const props = catalogueProps(c.props);
    expect(props.find((p) => p.name === "size")).toMatchObject({ required: false, default: "md", values: ["sm", "md"] });
    expect(props.find((p) => p.name === "tone")).toMatchObject({ required: false });
    expect(props.find((p) => p.name === "tone")?.default).toBeUndefined();
  });

  it("reads props through forwardRef", () => {
    const c = one(`
      import { forwardRef } from "react";
      export interface InputProps { size?: "sm" | "lg"; placeholder?: string }
      export const Input = forwardRef<HTMLInputElement, InputProps>(function Input({ size = "sm", placeholder }, ref) {
        return <input ref={ref} placeholder={placeholder} />;
      });
    `);
    expect(c.name).toBe("Input");
    expect(catalogueProps(c.props).find((p) => p.name === "size")).toMatchObject({ values: ["sm", "lg"], default: "sm", required: false });
    expect(componentVariants(c).map((v) => v.label)).toEqual(["sm", "lg"]);
  });

  it("reads props through memo", () => {
    const c = one(`
      import { memo } from "react";
      export const Badge = memo(function Badge({ tone, count = 0 }: { tone: "info" | "warn"; count?: number }) {
        return <span>{count}</span>;
      });
    `);
    const props = catalogueProps(c.props);
    expect(props.find((p) => p.name === "tone")).toMatchObject({ required: true, values: ["info", "warn"] });
    expect(props.find((p) => p.name === "count")).toMatchObject({ required: false, default: "0" });
  });

  it("labels several union props by prop, and falls back to one Default", () => {
    const c = one(`export function T({ a, b }: { a?: "x" | "y"; b?: 1 | 2 }) { return <i />; }`);
    expect(componentVariants(c).map((v) => v.label)).toEqual(["a: x", "a: y", "b: 1", "b: 2"]);
    expect(componentVariants(c)[2]?.props).toEqual({ b: 1 });
    const plain = one(`export function P({ title }: { title?: string }) { return <h1>{title}</h1>; }`);
    expect(componentVariants(plain)).toEqual([{ label: "Default", props: {} }]);
  });

  it("gives a component that takes children its name as placeholder text", () => {
    const c = one(`
      import type { ButtonHTMLAttributes } from "react";
      export interface Props extends ButtonHTMLAttributes<HTMLButtonElement> { kind?: "a" | "b" }
      export function Btn({ kind = "a", ...rest }: Props) { return <button {...rest} />; }
    `);
    expect(componentVariants(c)[0]?.props).toEqual({ children: "Btn", kind: "a" });
  });

  it("reads the export name", () => {
    expect(exportNameIn("export function Button() {}", "Button")).toBe("Button");
    expect(exportNameIn("export default function Button() {}", "Button")).toBe("default");
    expect(exportNameIn("function Card() {}\nexport default Card;", "Card")).toBe("default");
    expect(exportNameIn("export default memo(Card);", "Card")).toBe("default");
  });
});

describe("story variants (#1607)", () => {
  it("reads CSF stories' literal args, under the meta's args", () => {
    const text = `
      import type { Meta, StoryObj } from "@storybook/react";
      import { Button } from "./Button";
      const meta = { component: Button, args: { children: "Pay" } } satisfies Meta<typeof Button>;
      export default meta;
      export const Primary: StoryObj<typeof meta> = { args: { variant: "primary", disabled: false, onClick: () => {} } };
      export const Big = { args: { size: 3 } };
      export const helper = 1;
    `;
    expect(storyVariants(text, "src/Button.stories.tsx")).toEqual([
      { label: "Primary", fixture: "src/Button.stories.tsx#Primary", props: { children: "Pay", variant: "primary", disabled: false } },
      { label: "Big", fixture: "src/Button.stories.tsx#Big", props: { children: "Pay", size: 3 } },
    ]);
  });
});

describe("Used on (#1607, SR-1)", () => {
  it("reaches routes through pages, layouts and other components", () => {
    const components = [
      { name: "Pill", file: "src/components/Pill.tsx" },
      { name: "Table", file: "src/billing/Table.tsx" },
      { name: "Nav", file: "src/layout/Nav.tsx" },
    ];
    const callSites = new Map([
      ["Pill", [{ file: "src/billing/Table.tsx" }, { file: "src/billing/Table.tsx" }, { file: "src/Home.tsx" }]],
      ["Table", [{ file: "src/billing/Page.tsx" }]],
      ["Nav", [{ file: "src/Layout.tsx" }]],
    ]);
    const routes = {
      router: "react-router" as const,
      routes: [
        {
          path: "/",
          label: "Home",
          dynamic: false,
          source: "router" as never,
          file: "src/App.tsx",
          line: 1,
          page: { file: "src/Home.tsx", line: 1 },
          layouts: ["src/Layout.tsx"],
        },
        {
          path: "/invoices",
          label: "Invoices",
          dynamic: false,
          source: "router" as never,
          file: "src/App.tsx",
          line: 2,
          page: { file: "src/billing/Page.tsx", line: 1 },
          layouts: ["src/Layout.tsx"],
        },
      ],
    };
    const used = usedOnRoutes(components, callSites, routes);
    expect(used.get("Pill")).toEqual([
      { route: "/invoices", count: 2 },
      { route: "/", count: 1 },
    ]);
    expect(used.get("Table")).toEqual([{ route: "/invoices", count: 1 }]);
    expect(used.get("Nav")).toEqual([
      { route: "/", count: 1 },
      { route: "/invoices", count: 1 },
    ]);
  });
});

describe("pageFilesByName", () => {
  it("finds the page components named after a route's last static segment", () => {
    const cs = [
      { name: "InvoicesPage", file: "src/billing/InvoicesPage.tsx" },
      { name: "InvoicesRoute", file: "src/billing/InvoicesLoader.tsx" },
      { name: "InvoiceTable", file: "src/billing/InvoiceTable.tsx" },
      { name: "Invoices", file: "src/components/Invoices.tsx" },
    ];
    expect(pageFilesByName("/invoices", cs)).toEqual(["src/billing/InvoicesPage.tsx", "src/billing/InvoicesLoader.tsx"]);
    expect(pageFilesByName("/invoices/:id", cs)).toHaveLength(2);
    expect(pageFilesByName("/", cs)).toEqual([]);
  });
});

describe("componentCatalogue on Ledgerly (#1607 acceptance 1)", () => {
  it("lists every component in src/components with props, a still and Used on routes; Button has one still per variant", () => {
    const cat = componentCatalogue(LEDGERLY);
    const shared = cat.filter((c) => c.file.startsWith("src/components/"));
    expect(shared.map((c) => c.name)).toEqual(expect.arrayContaining(["Button", "Card", "StateMessage", "StatusPill"]));
    for (const c of shared) {
      expect(Array.isArray(c.props), c.name).toBe(true);
      expect(c.variants.length, c.name).toBeGreaterThan(0);
      expect(c.stillUrl, c.name).toBe(stillUrl(c.name, c.variants[0]!.label));
    }
    for (const name of ["Button", "Card", "StateMessage", "StatusPill"]) {
      expect(cat.find((c) => c.name === name)?.usedOn.length, name).toBeGreaterThan(0);
    }
    // The hand-rolled router maps no pages: pages by name, and the App shell (Sidebar) on every route.
    expect(cat.find((c) => c.name === "Button")?.usedOn.map((u) => u.route)).toEqual(["/invoices"]);
    expect(
      cat
        .find((c) => c.name === "Card")
        ?.usedOn.map((u) => u.route)
        .sort(),
    ).toEqual(["/customers", "/dashboard", "/invoices", "/settings"]);
    expect(cat.find((c) => c.name === "Sidebar")?.usedOn).toHaveLength(4);
    const button = cat.find((c) => c.name === "Button")!;
    expect(button.exportName).toBe("Button");
    expect(button.variants.map((v) => v.label)).toEqual(["primary", "secondary"]);
    expect(button.props.find((p) => p.name === "variant")).toMatchObject({ required: false, default: "primary" });
    const pill = cat.find((c) => c.name === "StatusPill")!;
    expect(pill.variants.map((v) => v.label)).toEqual(["Paid", "Pending", "Overdue"]);
    expect(pill.props.find((p) => p.name === "status")).toMatchObject({ required: true });
  });
});

describe("fixture-only variants (#1607 acceptance 3)", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("never carries values from the app's call sites or data into a variant", () => {
    const root = mkdtempSync(path.join(tmpdir(), "inspa-catalogue-"));
    dirs.push(root);
    mkdirSync(path.join(root, "src/components"), { recursive: true });
    writeFileSync(path.join(root, "package.json"), JSON.stringify({ dependencies: { react: "18", "react-router-dom": "6" } }));
    writeFileSync(
      path.join(root, "src/components/Greeting.tsx"),
      `export function Greeting({ name, tone = "plain" }: { name: string; tone?: "plain" | "loud" }) { return <p>{name}</p>; }\n`,
    );
    writeFileSync(
      path.join(root, "src/App.tsx"),
      `import { Greeting } from "./components/Greeting";\nconst customer = { email: "real-customer@example.com" };\nexport function App() { return <><Greeting name="Ada Real-Customer" tone="loud" /><Greeting name={customer.email} /></>; }\n`,
    );
    const g = componentCatalogue(root).find((c) => c.name === "Greeting")!;
    expect(g.variants.map((v) => v.label)).toEqual(["plain", "loud"]);
    const all = JSON.stringify(g.variants);
    expect(all).not.toContain("Ada Real-Customer");
    expect(all).not.toContain("real-customer@example.com");
  });
});
