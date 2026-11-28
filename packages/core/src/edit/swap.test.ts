import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { acceptsProp, planSwap, rewriteJsxSwap, showsChildren, SwapEditError, swapJsxElement, swapStepPrompt, type InsertImport, type SwapTo } from "../index.js";

function at(code: string, needle: string): { line: number; column: number } {
  const i = code.indexOf(needle);
  if (i < 0) throw new Error(`no ${needle}`);
  const before = code.slice(0, i).split("\n");
  return { line: before.length, column: before[before.length - 1]!.length + 1 };
}

const CARD: SwapTo = { name: "Card", accepts: (p) => p === "className" || p === "key" };
const CARD_IMP: InsertImport = { name: "Card", from: "./components/Card.js" };

function swap(code: string, needle: string, to: SwapTo = CARD, imp: InsertImport | undefined = CARD_IMP) {
  return rewriteJsxSwap(code, "src/App.tsx", at(code, needle), to, imp);
}

function refusal(fn: () => unknown): SwapEditError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(SwapEditError);
    return e as SwapEditError;
  }
  throw new Error("expected a refusal");
}

/** The reported start really is where the swapped element now is. */
function startsAt(r: { code: string; line: number; column: number }, tag: string) {
  const lines = r.code.split("\n");
  expect(lines[r.line - 1]!.slice(r.column - 1).startsWith(`<${tag}`)).toBe(true);
}

const PAGE = `import { Button } from "./components/Button.js";
import { Header } from "./Header.js";

export function Page() {
  return (
    <main>
      <Header title="Invoices" />
      <Button variant="primary" className="wide" onClick={go}>
        New invoice
      </Button>
    </main>
  );
}
`;

describe("rewriteJsxSwap (#405)", () => {
  it("swaps a component for another: tag renamed, children kept, props kept/dropped, imports added and removed", () => {
    const r = swap(PAGE, "<Button");
    // The new import takes the old one's place.
    expect(r.code).toBe(`import { Card } from "./components/Card.js";
import { Header } from "./Header.js";

export function Page() {
  return (
    <main>
      <Header title="Invoices" />
      <Card className="wide">
        New invoice
      </Card>
    </main>
  );
}
`);
    expect(r.fromTag).toBe("Button");
    expect(r.kept).toEqual(["className"]);
    expect(r.dropped).toEqual(["variant", "onClick"]);
    expect(r.children).toBe(true);
    expect(r.importAdded).toBe('import { Card } from "./components/Card.js";');
    expect(r.importRemoved).toBe("Button");
    startsAt(r, "Card");
  });

  it("keeps the old import while the file still uses the component elsewhere", () => {
    const code = `import { Button } from "./components/Button.js";

export const A = () => (
  <div>
    <Button>One</Button>
    <Button>Two</Button>
  </div>
);
`;
    const r = swap(code, "<Button>Two");
    expect(r.importRemoved).toBeUndefined();
    expect(r.code).toContain('import { Button } from "./components/Button.js";\nimport { Card } from "./components/Card.js";');
    expect(r.code).toContain("<Button>One</Button>\n    <Card>Two</Card>");
  });

  it("a plain HTML element becomes a component; self-closing stays self-closing", () => {
    const code = `export const A = () => (
  <section>
    <div className="box" id="x" />
    <span>Hi</span>
  </section>
);
`;
    const r = swap(code, "<div", { name: "Card", accepts: (p) => p === "className" });
    expect(r.code).toBe(`import { Card } from "./components/Card.js";
export const A = () => (
  <section>
    <Card className="box" />
    <span>Hi</span>
  </section>
);
`);
    expect(r.dropped).toEqual(["id"]);
    expect(r.children).toBe(false);
    expect(r.importRemoved).toBeUndefined();
    startsAt(r, "Card");
  });

  it("does nothing to imports when the new component is already imported (barrel too) and keeps spreads and key", () => {
    const code = `import { Button, Card } from "./components";

export const A = ({ rest }) => (
  <ul>
    <Button key="a" {...rest} variant="secondary">Go</Button>
    <Button>Other</Button>
    <Card />
  </ul>
);
`;
    const r = swap(code, '<Button key="a"', CARD, CARD_IMP);
    expect(r.importAdded).toBeUndefined();
    expect(r.importRemoved).toBeUndefined();
    expect(r.kept).toEqual(["key", "{...rest}"]);
    expect(r.code).toContain('<Card key="a" {...rest}>Go</Card>');
  });

  it("removes only the specifier from a multi-name import, and puts a new import in place of a removed one", () => {
    const multi = `import { Button, Card, Pill } from "./components";

export const A = () => <div><Button>Go</Button><Card /><Pill /></div>;
`;
    const r1 = swap(multi, "<Button", { name: "Pill" }, { name: "Pill", from: "./components/Pill.js" });
    expect(r1.code.split("\n")[0]).toBe('import { Card, Pill } from "./components";');
    expect(r1.code).toContain("<div><Pill>Go</Pill><Card /><Pill /></div>");

    const only = `import { Button } from "./components/Button.js";
import "./App.css";

export const A = () => <div><Button>Go</Button></div>;
`;
    const r2 = swap(only, "<Button");
    expect(r2.code).toBe(`import { Card } from "./components/Card.js";
import "./App.css";

export const A = () => <div><Card>Go</Card></div>;
`);
    startsAt(r2, "Card");
  });

  it("handles default imports: `Button, { x }` keeps `{ x }`", () => {
    const code = `import Button, { size } from "./Button";

export const A = () => <Button size={size}>Go</Button>;
`;
    const r = swap(code, "<Button", { name: "Card" }, CARD_IMP);
    expect(r.code).toContain('import { size } from "./Button";\nimport { Card } from "./components/Card.js";');
    expect(r.code).toContain("<Card size={size}>Go</Card>");
  });

  it("an expression in a dropped prop that used the old component doesn't keep its import", () => {
    const code = `import { Button } from "./components/Button.js";

export const A = () => <Button as={Button}>Go</Button>;
`;
    const r = swap(code, "<Button", { name: "Card", accepts: () => false });
    expect(r.importRemoved).toBe("Button");
    expect(r.code).not.toContain("import { Button }");
  });

  it("refuses the same component, name clashes and a stale location", () => {
    expect(refusal(() => swap(PAGE, "<Header", { name: "Header" }, undefined)).reason).toBe("same");
    const clash = `import { Card } from "some-ui";\nexport const A = () => <div>Hi</div>;\n`;
    expect(refusal(() => swap(clash, "<div")).reason).toBe("name-clash");
    const declared = `function Card() { return null; }\nexport const A = () => <div>Hi</div>;\n`;
    expect(refusal(() => swap(declared, "<div")).reason).toBe("name-clash");
    expect(refusal(() => rewriteJsxSwap(PAGE, "src/App.tsx", { line: 99, column: 1 }, CARD, CARD_IMP)).reason).toBe("not-found");
    expect(refusal(() => swap(PAGE, "<Button", { name: "lower" })).reason).toBe("invalid");
  });
});

describe("acceptsProp / showsChildren", () => {
  const button = { props: [{ name: "variant", type: '"a" | "b"', optional: true }], extends: ["ButtonHTMLAttributes<HTMLButtonElement>"] };
  const card = { props: [], extends: ["HTMLAttributes<HTMLElement>"] };
  const pill = { props: [{ name: "status", type: "string", optional: false }], extends: [] };
  it("keeps declared props, key, and HTML attributes when the props extend them", () => {
    expect(acceptsProp(button, "variant")).toBe(true);
    expect(acceptsProp(button, "disabled")).toBe(true);
    expect(acceptsProp(button, "onClick")).toBe(true);
    expect(acceptsProp(card, "className")).toBe(true);
    expect(acceptsProp(card, "aria-label")).toBe(true);
    expect(acceptsProp(card, "variant")).toBe(false);
    expect(acceptsProp(card, "disabled")).toBe(false);
    expect(acceptsProp(pill, "className")).toBe(false);
    expect(acceptsProp(pill, "key")).toBe(true);
    expect(acceptsProp({ props: [], extends: ['ComponentProps<"a">'] }, "href")).toBe(true);
  });
  it("knows which components show children", () => {
    expect(showsChildren(card)).toBe(true);
    expect(showsChildren(pill)).toBe(false);
  });
  it("names the step", () => {
    expect(swapStepPrompt({ fromTag: "Button", toTag: "Card", dropped: ["variant"] })).toBe("Swapped <Button> → <Card> (dropped variant)");
  });
});

describe("planSwap / swapJsxElement on disk", () => {
  let dir = "";
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  async function project() {
    dir = await mkdtemp(join(tmpdir(), "inspa-swap-"));
    await mkdir(join(dir, "src/components"), { recursive: true });
    await writeFile(
      join(dir, "src/components/Button.tsx"),
      `import type { ButtonHTMLAttributes } from "react";\nexport interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> { variant?: "primary" | "secondary" }\nexport function Button({ variant = "primary", ...rest }: ButtonProps) { return <button className={variant} {...rest} />; }\n`,
    );
    await writeFile(join(dir, "src/components/Card.tsx"), `import type { HTMLAttributes } from "react";\nexport function Card(props: HTMLAttributes<HTMLElement>) { return <section {...props} />; }\n`);
    await writeFile(join(dir, "src/components/Pill.tsx"), `export function Pill({ status }: { status: string }) { return <span>{status}</span>; }\n`);
    await writeFile(join(dir, "src/App.tsx"), `import { Button } from "./components/Button.js";\n\nexport function App() {\n  return <main><Button variant="secondary" disabled>Go</Button></main>;\n}\n`);
    execFileSync("git", ["init", "-q"], { cwd: dir });
    return dir;
  }

  it("plans without writing, then swaps with a diff", async () => {
    const root = await project();
    const before = await readFile(join(root, "src/App.tsx"), "utf8");
    const target = `src/App.tsx:4:16`;
    const plan = await planSwap(root, { target, component: { name: "Card", file: "src/components/Card.tsx" } });
    expect(plan).toMatchObject({ fromTag: "Button", toTag: "Card", kept: [], dropped: ["variant", "disabled"], missing: [], childrenHidden: false, importRemoved: "Button" });
    expect(await readFile(join(root, "src/App.tsx"), "utf8")).toBe(before);

    const pill = await planSwap(root, { target, component: { name: "Pill", file: "src/components/Pill.tsx" } });
    expect(pill.missing).toEqual(["status"]);
    expect(pill.childrenHidden).toBe(true);

    const r = await swapJsxElement(root, { target, component: { name: "Card", file: "src/components/Card.tsx" } });
    const after = await readFile(join(root, "src/App.tsx"), "utf8");
    expect(after).toBe(`import { Card } from "./components/Card.js";\n\nexport function App() {\n  return <main><Card>Go</Card></main>;\n}\n`);
    expect(r.src).toBe("src/App.tsx:4:16");
    expect(r.diff.added).toBeGreaterThan(0);
  });

  it("never edits a shared component's definition, and refuses unknown components", async () => {
    const root = await project();
    const e = await swapJsxElement(root, { target: "src/components/Button.tsx:3:85", component: { name: "Card", file: "src/components/Card.tsx" } }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(SwapEditError);
    expect((e as SwapEditError).reason).toBe("definition");
    const u = await planSwap(root, { target: "src/App.tsx:4:16", component: { name: "Nope", file: "src/components/Card.tsx" } }).catch((x: unknown) => x);
    expect((u as SwapEditError).reason).toBe("invalid");
  });
});
