import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  componentCatalog,
  componentDetail,
  componentTokens,
  cssImportsIn,
  cssVarsIn,
  extractComponents,
  findCallSites,
  importCandidates,
} from "./components.js";
import { countUsages } from "./context.js";

const invoices = fileURLToPath(new URL("../../../examples/ledgerly/", import.meta.url));

describe("extractComponents: props (#210)", () => {
  it("reads an interface, its literal unions, optionality, JSDoc and destructuring defaults", () => {
    const [c] = extractComponents(`
      import type { ButtonHTMLAttributes } from "react";
      export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
        /** Visual weight. */
        variant?: "primary" | "ghost";
        size: "sm" | "md" | "lg";
        count?: 1 | 2;
      }
      /** The one button. */
      export function Button({ variant = "primary", size, type = "button", ...rest }: ButtonProps) {
        return <button {...rest} />;
      }
    `);
    expect(c).toMatchObject({ name: "Button", line: 10, description: "The one button.", extends: ["ButtonHTMLAttributes<HTMLButtonElement>"] });
    expect(c!.props).toEqual([
      { name: "variant", type: '"primary" | "ghost"', optional: true, values: ["primary", "ghost"], default: "primary", description: "Visual weight." },
      { name: "size", type: '"sm" | "md" | "lg"', optional: false, values: ["sm", "md", "lg"] },
      { name: "count", type: "1 | 2", optional: true, values: ["1", "2"], numbers: ["1", "2"] },
      { name: "type", type: "", optional: true, default: "button", inherited: true },
    ]);
  });

  it("reads a type alias with an intersection and a local union alias", () => {
    const [c] = extractComponents(`
      type Tone = "neutral" | "danger";
      type Base = { id: string };
      export type BadgeProps = Base & Omit<HTMLAttributes<HTMLSpanElement>, "id"> & { tone?: Tone; label: string | null };
      export const Badge = ({ tone = "neutral", label }: BadgeProps) => <span>{label}</span>;
    `);
    expect(c!.name).toBe("Badge");
    expect(c!.extends).toEqual(['Omit<HTMLAttributes<HTMLSpanElement>, "id">']);
    expect(c!.props).toEqual([
      { name: "id", type: "string", optional: false },
      { name: "tone", type: "Tone", optional: true, values: ["neutral", "danger"], default: "neutral" },
      { name: "label", type: "string | null", optional: false },
    ]);
  });

  it("reads inline types, non-string defaults, optional-undefined unions and methods", () => {
    const [c] = extractComponents(`
      export default function Stepper({ step = 1, onChange, mode = Mode.Auto }: { step?: number; onChange(n: number): void; mode?: "a" | "b" | undefined }) {
        return <div />;
      }
    `);
    expect(c!.props).toEqual([
      { name: "step", type: "number", optional: true, default: "1" },
      { name: "onChange", type: "(n: number): void", optional: false },
      { name: "mode", type: '"a" | "b" | undefined', optional: true, values: ["a", "b"], default: "Mode.Auto" },
    ]);
  });

  it("follows interface extends of local interfaces", () => {
    const [c] = extractComponents(`
      interface Sized { size?: "s" | "m" }
      interface Props extends Sized { label: string }
      export function Tag({ label }: Props) { return <i>{label}</i>; }
    `);
    expect(c!.props.map((p) => p.name)).toEqual(["size", "label"]);
    expect(c!.extends).toEqual([]);
  });

  it("handles forwardRef, memo and FC<Props>", () => {
    const list = extractComponents(`
      import { forwardRef, memo, type FC } from "react";
      export const Input = forwardRef<HTMLInputElement, { invalid?: boolean }>((props, ref) => <input ref={ref} />);
      export const Row = memo(function Row({ dense = false }: { dense?: boolean }) { return <tr />; });
      export const Chip: FC<{ text: string }> = ({ text }) => <b>{text}</b>;
    `);
    expect(list.map((c) => [c.name, c.props.map((p) => `${p.name}${p.default ? `=${p.default}` : ""}`)])).toEqual([
      ["Input", ["invalid"]],
      ["Row", ["dense=false"]],
      ["Chip", ["text"]],
    ]);
  });

  it("skips non-exported, lowercase, non-JSX and type-only exports", () => {
    const list = extractComponents(`
      function Hidden() { return <div />; }
      export function helper() { return <div />; }
      export const CONFIG = { a: 1 };
      export function Compute(n: number) { return n * 2; }
      export interface ShownProps { a: string }
      export const navItems = [];
    `);
    expect(list).toEqual([]);
  });
});

describe("findCallSites (#210)", () => {
  it("returns each JSX use with literal and expression props", () => {
    const sites = findCallSites(
      `export function P() {\n  return (\n    <div>\n      <Button variant="ghost" size={"sm"} disabled count={2} onClick={() => go()} {...rest}>x</Button>\n      <Ui.Button />\n    </div>\n  );\n}\n`,
      "src/P.tsx",
      "Button",
    );
    expect(sites).toEqual([
      {
        tag: "Button",
        file: "src/P.tsx",
        line: 4,
        column: 7,
        src: "src/P.tsx:4:7",
        props: [
          { name: "variant", value: "ghost", literal: true },
          { name: "size", value: "sm", literal: true },
          { name: "disabled", value: "true", literal: true },
          { name: "count", value: "2", literal: true },
          { name: "onClick", value: "{() => go()}", literal: false },
        ],
        spreads: ["{...rest}"],
        text: '<Button variant="ghost" size={"sm"} disabled count={2} onClick={() => go()} {...rest}>',
      },
    ]);
  });
});

describe("componentCatalog on examples/ledgerly (#210)", () => {
  const catalog = componentCatalog(invoices);
  const byName = new Map(catalog.map((c) => [c.name, c]));

  it("lists the shared components first, with files and usage counts", () => {
    expect(catalog.filter((c) => c.shared).map((c) => c.name)).toEqual([
      "Button",
      "Card",
      "StateMessage",
      "StatusPill",
      "DownloadIcon",
      "HelpIcon",
      "InfoIcon",
    ]);
    expect(catalog.slice(0, 4).every((c) => c.shared)).toBe(true);
    expect(byName.get("Button")).toMatchObject({ file: "src/components/Button.tsx", folder: "src/components", line: 8, uses: 4 });
    expect(byName.get("Card")).toMatchObject({ uses: 4, extends: ["HTMLAttributes<HTMLElement>"], props: [] });
    expect(byName.get("PageHeader")).toMatchObject({ folder: "src/layout", shared: false });
  });

  it("agrees with the text-scan usage count the inspector shows", () => {
    for (const c of catalog.filter((x) => x.shared)) expect(c.uses, c.name).toBe(countUsages(invoices, c.name));
  });

  it("extracts Button and StateMessage props with unions and defaults", () => {
    expect(byName.get("Button")!.props[0]).toEqual({
      name: "variant",
      type: '"primary" | "secondary"',
      optional: true,
      values: ["primary", "secondary"],
      default: "primary",
    });
    expect(byName.get("StateMessage")!.props.find((p) => p.name === "tone")).toMatchObject({
      values: ["neutral", "danger"],
      default: "neutral",
    });
    // The union alias lives in src/data/invoices.ts: followed through the relative import (#338).
    expect(byName.get("StatusPill")!.props).toEqual([{ name: "status", type: "InvoiceStatus", optional: false, values: ["Paid", "Pending", "Overdue"] }]);
  });

  it("returns call sites matching the overlay's usage stamps", () => {
    const d = componentDetail(invoices, "Button")!;
    expect(d.callSites.map((s) => s.src)).toEqual([
      "src/billing/InvoicesPage.tsx:32:13",
      "src/billing/InvoicesPage.tsx:33:13",
      "src/billing/InvoicesPage.tsx:43:21",
      "src/billing/InvoicesPage.tsx:49:21",
    ]);
    expect(d.callSites[0]!.props).toEqual([{ name: "variant", value: "secondary", literal: true }]);
    expect(componentDetail(invoices, "Nope")).toBeUndefined();
  });
});

describe("component library: imported unions and tokens (#338)", () => {
  it("follows a relative type import (with a rename) only when a reader is given", () => {
    const src = `
      import type { Tone as T, Missing } from "./types.js";
      import { Size } from "pkg";
      export function Badge({ tone, size, other }: { tone: T; size?: Size; other?: Missing }) { return <span />; }
    `;
    const reads: string[] = [];
    const read = (spec: string) => {
      reads.push(spec);
      return spec === "./types.js" ? `export type Tone = "info" | "warn"; export interface Missing { a: 1 }` : undefined;
    };
    expect(extractComponents(src, "Badge.tsx")[0]!.props[0]).toEqual({ name: "tone", type: "T", optional: false });
    const [c] = extractComponents(src, "Badge.tsx", read);
    expect(c!.props.map((p) => [p.name, p.values])).toEqual([
      ["tone", ["info", "warn"]],
      ["size", undefined],
      ["other", undefined],
    ]);
    expect(reads).toEqual(["./types.js"]); // package imports are never read
  });

  it("lists the source files tried for an import", () => {
    expect(importCandidates("../data/invoices.js").slice(0, 3)).toEqual(["../data/invoices.js", "../data/invoices.ts", "../data/invoices.tsx"]);
    expect(importCandidates("./x")).toContain("./x/index.ts");
  });

  it("finds var(--token) uses and local stylesheet imports", () => {
    expect(cssVarsIn(".a { color: var(--ink); background: var( --bg, var(--ink) ) }")).toEqual(["--ink", "--bg"]);
    expect(cssImportsIn(`import "./Button.css";\nimport s from "../x.module.css";\nimport "pkg/style.css";\nimport x from "./y.ts";`)).toEqual([
      "./Button.css",
      "../x.module.css",
    ]);
  });

  it("collects the demo Button's tokens from Button.tsx and Button.css", () => {
    const tokens = componentTokens(invoices, "src/components/Button.tsx");
    expect(tokens).toEqual(expect.arrayContaining(["--color-accent", "--color-surface", "--color-surface-muted", "--radius-md"]));
    expect(componentDetail(invoices, "Button")!.tokens).toEqual(tokens);
    expect(componentTokens(invoices, "src/nope.tsx")).toEqual([]);
  });
});
