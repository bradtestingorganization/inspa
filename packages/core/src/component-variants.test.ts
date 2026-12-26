import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { variantsAt } from "./component-variants.js";

let root = "";
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** The variants at the first `<` marked with `|` in `src/App.tsx`, each prop as a line. */
function at(files: Record<string, string>, app: string) {
  root = mkdtempSync(path.join(tmpdir(), "inspa-variants-"));
  const mark = app.indexOf("|");
  const before = app.slice(0, mark).split("\n");
  for (const [f, text] of Object.entries({
    "tsconfig.json": `{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }`,
    ...files,
    "src/App.tsx": app.replace("|", ""),
  })) {
    mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    writeFileSync(path.join(root, f), text);
  }
  return variantsAt(root, "src/App.tsx", before.length, before.at(-1)!.length + 1).map((g) => ({
    ...g,
    props: g.props.map(
      (p) =>
        `${p.name}: ${p.kind === "switch" ? "on/off" : p.values.join(" ")}${p.default ? ` (${p.default})` : ""}${p.current ? ` = ${p.current.kind} ${p.current.value}` : ""}`,
    ),
  }));
}

const BUTTON = `import { cva, type VariantProps } from "class-variance-authority";
const buttonVariants = cva("inline-flex", {
  variants: {
    variant: { default: "bg-primary", outline: "border", "ghost-2": "" },
    size: { default: "h-9", sm: "h-8" },
    wide: { true: "w-full" },
  },
  defaultVariants: { variant: "default", size: "default" },
});
function Button({ className, variant, size = "sm", asChild = false, ...props }: React.ComponentProps<"button"> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  return <button className={buttonVariants({ variant, size, className })} {...props} />;
}
export { Button, buttonVariants };
`;

it("reads a shadcn button's variants from its styles, with what is written here", () => {
  const [g] = at(
    { "src/components/ui/button.tsx": BUTTON },
    `import { Button } from "@/components/ui/button";\nexport const App = () => |<Button variant="outline">Go</Button>;`,
  );
  expect(g).toEqual({
    component: "Button",
    src: "src/App.tsx:2:26",
    spreads: false,
    definition: "src/components/ui/button.tsx#Button",
    props: ["variant: default outline ghost-2 (default) = string outline", "size: default sm (sm)", "wide: on/off"],
  });
});

it("finds the component through a file that passes it on, under another name", () => {
  const files = {
    "src/components/ui/button.tsx": BUTTON,
    "src/components/index.ts": `export * from "./other";\nexport { Button as Btn } from "./ui/button";`,
    "src/components/other.tsx": `export function Btn2({ tone }: { tone: "a" | "b" }) { return <i>{tone}</i>; }`,
    "src/components/Button.tsx": `export function Button({ kind }: { kind: "wrong" | "one" }) { return <b>{kind}</b>; }`,
  };
  expect(at(files, `import { Btn } from "@/components";\nexport const App = () => |<Btn size={big ? "sm" : "default"} />;`)[0]!.props[1]).toBe(
    'size: default sm (sm) = expression big ? "sm" : "default"',
  );
  expect(at(files, `import { Btn2 } from "@/components";\nexport const App = () => |<Btn2 tone="a" />;`)[0]!.props).toEqual(["tone: a b = string a"]);
});

it("follows the props a component passes on to another, picked or left out", () => {
  const files = {
    "src/components/ui/button.tsx": BUTTON,
    "src/Submit.tsx": `import { Button } from "@/components/ui/button";
export const Submit = ({ variant = "outline", ...p }: { busy?: boolean } & Omit<React.ComponentProps<typeof Button>, "size">) => <Button variant={variant} {...p} />;`,
  };
  expect(at(files, `import { Submit } from "./Submit";\nexport const App = () => |<Submit busy />;`)[0]!.props).toEqual([
    "variant: default outline ghost-2 (outline)",
    "busy: on/off = boolean true",
    "wide: on/off",
  ]);
});

it("gives the button a link is drawn as", () => {
  const files = { "src/components/ui/button.tsx": BUTTON };
  const app = (jsx: string) => `import { Button } from "@/components/ui/button";\nimport Link from "next/link";\nexport const App = () => ${jsx};`;
  expect(at(files, app(`<Button asChild variant="outline">|<Link href="/">Go</Link></Button>`))).toMatchObject([
    { component: "Button", src: "src/App.tsx:3:26" },
  ]);
  expect(at(files, app(`<Button render={|<a href="/" />}>Go</Button>`))).toMatchObject([{ component: "Button" }]);
  expect(at(files, app(`<Button>|<b>Go</b></Button>`))).toEqual([]);
});

it("reads props types from another file, lists kept in a const, and numbers", () => {
  const files = {
    "src/types.ts": `export interface TagProps { tone?: Tone; level?: 1 | 2; dot?: boolean; label: string; onPick?: () => void }\ntype Tone = keyof typeof TONES;\nconst TONES = { info: "x", danger: "y" } as const;`,
    "src/Tag.tsx": `import type { TagProps } from "./types";\nexport default function Tag({ tone = "info", level }: TagProps) { return <b>{tone}{level}</b>; }`,
  };
  expect(at(files, `import Tag from "./Tag";\nexport const App = () => |<Tag {...rest} level={2} label="x" />;`)[0]).toMatchObject({
    spreads: true,
    props: ["tone: info danger (info)", "level: 1 2 = number 2", "dot: on/off"],
  });
  expect(variantsAt(root, "src/App.tsx", 2, 26)[0]!.props[1]!.numbers).toEqual(["1", "2"]);
});

it("reads tailwind-variants, a component of the same file, and code with no types", () => {
  expect(
    at(
      {},
      `import { tv } from "tailwind-variants";\nconst pill = tv({ variants: { color: { red: "", blue: "" } }, defaultVariants: { color: "red" } });\nfunction Pill({ color }) { return <i className={pill({ color })} />; }\nexport const App = () => |<Pill />;`,
    )[0]!.props,
  ).toEqual(["color: red blue (red)"]);
  expect(
    at(
      {
        "src/Badge.jsx": `import PropTypes from "prop-types";\nconst LOOKS = { solid: "a", soft: "b" };\nexport function Badge({ look = "soft", size }) { return <i className={LOOKS[look]} />; }\nBadge.propTypes = { size: PropTypes.oneOf(["s", "m"]), round: PropTypes.bool };`,
      },
      `import { Badge } from "./Badge";\nexport const App = () => |<Badge />;`,
    )[0]!.props,
  ).toEqual(["size: s m", "look: solid soft (soft)", "round: on/off"]);
});

it("knows the parts of a library the Library shows, and nothing of others", () => {
  expect(at({}, `import Button from "@mui/material/Button";\nexport const App = () => |<Button size="small" />;`)[0]!.props).toContain(
    "size: small medium large = string small",
  );
  expect(at({}, `import { Button } from "some-kit";\nexport const App = () => |<Button />;`)).toEqual([]);
  expect(at({}, `export const App = () => |<div />;`)).toEqual([]);
});
