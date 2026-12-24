import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findRepeats, makeRepeat, repeatAt } from "./edit/repeats.js";
import { styleUses, libraryGroups, libraryParts, libraryRules, libraryStatuses, readLibrarySettings, withNote, writeLibrarySettings } from "./library.js";
import { readHouseRules } from "./rules.js";

let root: string;
const put = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-library-"));
  put("package.json", JSON.stringify({ dependencies: { react: "^18.3.0", antd: "^5" }, devDependencies: { tailwindcss: "^3.4.0" } }));
  put(
    "src/components/button.tsx",
    `import { cva } from "cva";
const buttonVariants = cva("b", { variants: { variant: { default: "x", ghost: "y" }, size: { sm: "s", lg: "l" } }, defaultVariants: { variant: "default" } });
function Button({ variant, size, ...props }: React.ComponentProps<"button">) { return <button className={buttonVariants({ variant, size })} {...props} />; }
export { Button, buttonVariants };
`,
  );
  put(
    "src/pages/Orders.tsx",
    `import { Button } from '../components/button'
import { money } from '../money'

export function Orders({ rows, onPay }: { rows: { id: string; total: number }[]; onPay: () => void }) {
  return (
    <main>
      <Button variant="ghost" onClick={onPay}>Pay all</Button>
      <Button>{rows.length}</Button>
      {rows.map((r) => (
        <div key={r.id} className="card shadow">
          <h3 className="t">Total</h3>
          <p className="v">{money(r.total)}</p>
        </div>
      ))}
    </main>
  )
}
`,
  );
  put(
    "src/pages/Home.tsx",
    `export function Home() {
  return (
    <main>
      <div className="card shadow" onClick={() => alert("hi")}>
        <h3 className="t">Open</h3>
        <p className="v">12 orders</p>
      </div>
    </main>
  );
}
`,
  );
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("the project's own library", () => {
  it("lists a part exported on its own line, its kinds from cva, and a real use that stands alone", () => {
    const [b] = libraryParts(root);
    expect(b).toMatchObject({ id: "src/components/button.tsx#Button", uses: 2 });
    expect(b!.kinds).toEqual([
      { prop: "variant", values: ["default", "ghost"], default: "default" },
      { prop: "size", values: ["sm", "lg"] },
    ]);
    // The handler and the use that shows the page's own data are left out.
    expect(b!.example?.code).toBe('(h(Button, { variant: "ghost" }, "Pay all"))');
    expect(b!.example?.imports).toEqual([{ local: "Button", imported: "Button", spec: "../components/button", file: "src/components/button.tsx" }]);
  });

  it("tells every agent run what the designer said about it", () => {
    writeLibrarySettings(root, { ...withNote(readLibrarySettings(root), "src/components/button.tsx#Button", "One per page"), newScreens: "antd" });
    expect(libraryRules(root)).toContain("New screens and prototypes are built with Ant Design (antd)");
    expect(readHouseRules(root)?.text).toContain("When to use <Button> (src/components/button.tsx): One per page");
  });

  it("says which libraries are in use and which can't be added here", () => {
    const by = Object.fromEntries(libraryStatuses(root).map((l) => [l.id, l]));
    expect(by.antd?.inUse).toBe(true);
    expect(by.heroui?.blocked).toBe("HeroUI needs Tailwind 4. This project has 3.");
    expect(by.mui).toMatchObject({ inUse: false });
    expect(by.mui?.blocked).toBeUndefined();
  });
});

it("counts a color in classes and in var(), and not where another is made from it", () => {
  put("src/a.css", ":root {\n  --primary: #111;\n  --color-primary: var(--primary);\n}\n.x { color: var(--primary); }\n");
  put("src/pages/P.tsx", 'export const P = () => <i className="hover:bg-primary/90 text-primary-foreground border-primary" />;\n');
  expect(styleUses(root, ["--primary", "--ring"])).toEqual({
    "--primary": {
      n: 3,
      files: [
        { file: "src/pages/P.tsx", n: 2 },
        { file: "src/a.css", n: 1 },
      ],
    },
  });
});

describe("the libraries a project uses", () => {
  const DIALOG = `import * as DialogPrimitive from "@radix-ui/react-dialog";
const Dialog = DialogPrimitive.Root;
function DialogContent(props: object) { return <div {...props} />; }
export { Dialog, DialogTrigger, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter };
`;
  const shadcn = () => {
    put("components.json", JSON.stringify({ aliases: { ui: "@/components/ui", utils: "@/lib/utils" } }));
    put("tsconfig.json", JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }));
    put("src/components/ui/button.tsx", "export function Button(props: object) { return <button {...props} />; }\n");
    put("src/components/ui/input.tsx", "export function Input(props: object) { return <input {...props} />; }\n");
    put("src/components/ui/dialog.tsx", DIALOG);
  };

  it("shows a shadcn part that is nothing on its own as a whole one, in the way its version is written", () => {
    shadcn();
    const dialog = () => libraryParts(root).find((p) => p.name === "Dialog")!;
    expect(dialog()).toMatchObject({ library: "shadcn", opens: "defaultOpen", id: "src/components/ui/dialog.tsx#Dialog" });
    expect(dialog().snippet!.jsx).toContain("<DialogTrigger asChild>");
    expect(dialog().snippet!.imports.map((i) => i.file)).toContain("src/components/ui/button.tsx");
    put("src/components/ui/dialog.tsx", DIALOG.replace("@radix-ui/react-dialog", "@base-ui/react/dialog"));
    expect(dialog().snippet!.jsx).toContain('<DialogTrigger render={<Button variant="outline" />}>');
  });

  it("says which of shadcn's parts the project hasn't got", () => {
    shadcn();
    const missing = libraryGroups(root)
      .find((g) => g.id === "shadcn")!
      .missing.map((m) => m.name);
    expect(missing).toContain("accordion");
    expect(missing).not.toContain("dialog");
  });

  it("lists the parts of an installed package, with the look each has when nothing is said", () => {
    const button = libraryParts(root).find((p) => p.id === "antd#Button")!;
    expect(button).toMatchObject({ library: "antd", from: "antd", file: "", uses: 0 });
    expect(button.kinds.map((k) => [k.prop, k.default])).toEqual([
      ["type", "primary"],
      ["size", "middle"],
    ]);
    expect(libraryGroups(root).map((g) => g.id)).toEqual(["antd"]);
  });
});

describe("what pages build by hand", () => {
  it("finds the same piece on two pages and swaps both for one component", async () => {
    const [card] = findRepeats(root);
    expect(card?.sites.map((s) => s.src)).toEqual(["src/pages/Home.tsx:4:7", "src/pages/Orders.tsx:10:9"]);
    expect(card?.fields.filter((f) => f.needed).map((f) => f.name)).toEqual(["onClick", "title", "description"]);
    const made = await makeRepeat(root, { sites: card!.sites.map((s) => s.src), name: "TotalCard" });
    expect(made).toMatchObject({ componentFile: "src/components/TotalCard.tsx", swapped: 2 });
    expect(read(made.componentFile)).toBe(`import type { ComponentProps, ReactNode } from "react";

export interface TotalCardProps {
  onClick?: ComponentProps<"div">["onClick"];
  title: string;
  description: ReactNode;
}

export function TotalCard({ onClick, title, description }: TotalCardProps) {
  return (
    <div className="card shadow" onClick={onClick}>
      <h3 className="t">{title}</h3>
      <p className="v">{description}</p>
    </div>
  );
}
`);
    expect(read("src/pages/Orders.tsx")).toContain(`<TotalCard key={r.id} title="Total" description={money(r.total)} />`);
    expect(read("src/pages/Orders.tsx")).toContain("import { TotalCard } from '../components/TotalCard'\n");
    expect(read("src/pages/Home.tsx")).toContain(`<TotalCard onClick={() => alert("hi")} title="Open" description="12 orders" />`);
    expect(findRepeats(root)).toEqual([]);
  });

  it("makes one piece a component with only what was asked to be different", async () => {
    const r = repeatAt(root, "src/pages/Home.tsx:4:7")!;
    const title = r.fields.find((f) => f.name === "title")!;
    await makeRepeat(root, { sites: ["src/pages/Home.tsx:4:7"], name: "OpenCard", fields: [title.at] });
    expect(read("src/pages/Home.tsx")).toContain(`<OpenCard onClick={() => alert("hi")} title="Open" />`);
    expect(read("src/components/OpenCard.tsx")).toContain("12 orders");
  });

  it("changes nothing when a page moved on", async () => {
    await expect(makeRepeat(root, { sites: ["src/pages/Home.tsx:99:1"], name: "Gone" })).rejects.toThrow(/pages changed/);
    writeLibrarySettings(root, { notes: {}, notComponents: [findRepeats(root)[0]!.id] });
    expect(findRepeats(root)).toEqual([]);
  });
});
