/** "Make this" on sketch marks (sketch-drafts-api.ts, #449): the library and the lo-fi takes, nothing written. */
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { blankDraftTokens, checkDiff, checkDraftImports } from "@inspa/core";
import { findCommand } from "@inspa/protocol";
import { createSketchDraftsApi, MAX_SKETCH_MARKS, parseSketchDraftRequest } from "./sketch-drafts-api.js";
import { createEditRoutes } from "./edit-routes.js";

const REPO_NODE_MODULES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../node_modules");
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let server: Server;
let base: string;

async function write(rel: string, text: string): Promise<void> {
  await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
  await writeFile(path.join(dir, rel), text);
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-sketch-api-"));
  await symlink(REPO_NODE_MODULES, path.join(dir, "node_modules"), "dir");
  await write(
    "package.json",
    JSON.stringify({ name: "app", private: true, dependencies: { react: "^18.0.0" }, devDependencies: { vite: "^6.0.0", typescript: "^5.0.0" } }),
  );
  await write("tsconfig.json", JSON.stringify({ compilerOptions: { jsx: "react-jsx" } }));
  await write("src/components/Button.tsx", "export function Button({ label }: { label: string }) {\n  return <button>{label}</button>;\n}\n");
  await write("src/components/Card.tsx", "export function Card({ title }: { title: string }) {\n  return <section>{title}</section>;\n}\n");
  await write("src/components/Heading.tsx", "export function Heading({ children }: { children: string }) {\n  return <h1>{children}</h1>;\n}\n");
  await write("src/components/index.ts", 'export { Button } from "./Button";\nexport { Card } from "./Card";\nexport { Heading } from "./Heading";\n');
  await write("src/tokens.css", ":root {\n  --space-1: 4px;\n  --space-2: 8px;\n  --space-4: 16px;\n  --space-6: 24px;\n  --space-8: 32px;\n}\n");
  await write(".gitignore", "node_modules\n");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  const api = createEditRoutes({ root: dir }, [createSketchDraftsApi]);
  server = createServer((req, res) => {
    const p = new URL(req.url ?? "/", "http://x").pathname;
    if (!api(req, res, p)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await rm(dir, { recursive: true, force: true });
});

interface Reply {
  ok: boolean;
  error?: string;
  reason?: string;
  name: string;
  takes: Array<{ letter: string; summary: string; components: string[]; code: string }>;
  files: Record<string, string>;
  intent: { status: string; asked: string };
  sketch: unknown;
}

const post = async (body: unknown) => {
  const res = await fetch(`${base}/api/sketch-drafts`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Reply };
};

/** A title band, two plan cards, a button, arrows from each card to the button, and a loose note. */
const BOXES_AND_ARROWS = [
  { kind: "box", x: 116, y: 100, w: 400, h: 64 },
  { kind: "text", x: 130, y: 120, w: 0, h: 0, text: "Pick a plan" },
  { kind: "box", x: 116, y: 188, w: 192, h: 160 },
  { kind: "box", x: 324, y: 188, w: 192, h: 160 },
  { kind: "text", x: 130, y: 200, w: 0, h: 0, text: "Basic" },
  { kind: "text", x: 340, y: 200, w: 0, h: 0, text: "Pro" },
  { kind: "box", x: 116, y: 372, w: 160, h: 40 },
  { kind: "text", x: 120, y: 380, w: 0, h: 0, text: "Continue" },
  { kind: "arrow", from: { x: 200, y: 300 }, to: { x: 150, y: 390 } },
  { kind: "arrow", from: { x: 420, y: 300 }, to: { x: 200, y: 395 } },
  { kind: "note", at: { x: 600, y: 120 }, text: "Keep it calm, one choice" },
];

describe("GET /api/sketch-drafts/library", () => {
  it("lists the project's shared components with the prop a label goes into", async () => {
    const res = await fetch(`${base}/api/sketch-drafts/library`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      components: [
        { name: "Button", importPath: "src/components/Button.tsx", textProp: "label" },
        { name: "Card", importPath: "src/components/Card.tsx", textProp: "title" },
        { name: "Heading", importPath: "src/components/Heading.tsx", textProp: "children" },
      ],
    });
  });
});

describe("POST /api/sketch-drafts: make this", () => {
  it("turns a boxes-and-arrows sketch into one lo-fi take of library components, 0 off-token values, nothing written", async () => {
    const r = await post({ marks: BOXES_AND_ARROWS, name: "plans" });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(r.body.name).toBe("plans");
    expect(r.body.takes).toHaveLength(1);
    const take = r.body.takes[0]!;
    expect(take.letter).toBe("A");
    expect(take.components).toEqual(["Heading", "Card", "Card", "Button"]);
    expect(take.summary).toBe("Lo-fi from the sketch: Heading, 2 Card, Button");
    expect(take.code).toContain('import { Button, Card, Heading } from "../../../src/components";');
    expect(take.code).toContain('<Button label="Continue" />');
    expect(r.body.intent.status).toBe("sketch");
    expect(r.body.intent.asked).toBe('make this: 4 boxes, 2 arrows (Card → Button, Card → Button), notes: "Keep it calm, one choice"');
    expect(r.body.sketch).toMatchObject({
      boxes: 4,
      flows: ["Card → Button", "Card → Button"],
      notes: ["Keep it calm, one choice"],
      strokes: 0,
      texts: 0,
      stickies: 1,
    });

    // Nothing written: the working tree is as it was.
    expect(git(dir, "status", "--porcelain")).toBe("");

    // The files are draft-relative; laid into inspa/drafts/plans/ they pass the import rules and the check pass.
    const files = r.body.files;
    expect(Object.keys(files)).toContain("A.tsx");
    const inRepo = Object.fromEntries(Object.entries(files).map(([f, text]) => [`inspa/drafts/plans/${f}`, text]));
    for (const [rel, text] of Object.entries(inRepo)) await write(rel, text);
    expect(checkDraftImports(dir)).toEqual([]);
    expect(checkDiff({ before: {}, after: inRepo, tokens: blankDraftTokens(dir) })).toEqual([]);
  });

  it("puts a box's words into components that take text through the element attributes they extend (ledgerly's Button and Card)", async () => {
    await write(
      "src/components/Button.tsx",
      'import type { ButtonHTMLAttributes } from "react";\n\nexport interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {\n  variant?: "primary" | "secondary";\n}\n\nexport function Button({ variant = "primary", className, type = "button", ...rest }: ButtonProps) {\n  return <button type={type} className={[variant, className].join(" ")} {...rest} />;\n}\n',
    );
    await write(
      "src/components/Card.tsx",
      'import type { HTMLAttributes } from "react";\n\nexport function Card({ className, ...rest }: HTMLAttributes<HTMLElement>) {\n  return <section className={className} {...rest} />;\n}\n',
    );
    const lib = (await (await fetch(`${base}/api/sketch-drafts/library`)).json()) as { components: Array<{ name: string; textProp?: string }> };
    expect(lib.components.filter((c) => c.name !== "Heading")).toEqual([
      { name: "Button", importPath: "src/components/Button.tsx", textProp: "children" },
      { name: "Card", importPath: "src/components/Card.tsx", textProp: "children" },
    ]);

    // The QA repro: 4 boxes, "Invoices" in the top one and "Send" in the bottom one, an arrow and a stroke.
    const r = await post({
      marks: [
        { kind: "box", x: 0, y: 0, w: 480, h: 200 },
        { kind: "text", x: 10, y: 10, w: 0, h: 0, text: "Invoices" },
        { kind: "box", x: 0, y: 220, w: 232, h: 160 },
        { kind: "box", x: 248, y: 220, w: 232, h: 160 },
        { kind: "box", x: 0, y: 400, w: 120, h: 40 },
        { kind: "text", x: 10, y: 410, w: 0, h: 0, text: "Send" },
        { kind: "arrow", from: { x: 100, y: 300 }, to: { x: 50, y: 420 } },
        {
          kind: "pen",
          points: [
            { x: 600, y: 0 },
            { x: 640, y: 40 },
          ],
        },
      ],
    });
    expect(r.status).toBe(200);
    const code = r.body.takes[0]!.code;
    expect(code).toContain("<Card>Invoices</Card>");
    expect(code).toContain("<Button>Send</Button>");
  });

  it("answers what the protocol's command describes", async () => {
    const r = await post({ marks: BOXES_AND_ARROWS, takes: 2 });
    expect(findCommand("POST", "/api/sketch-drafts")!.response.safeParse(r.body).error).toBeUndefined();
    const lib = await (await fetch(`${base}/api/sketch-drafts/library`)).json();
    expect(findCommand("GET", "/api/sketch-drafts/library")!.response.safeParse(lib).error).toBeUndefined();
  });

  it("makes ×3 when asked", async () => {
    const r = await post({ marks: BOXES_AND_ARROWS, takes: 3 });
    expect(r.status).toBe(200);
    expect(r.body.name).toBe("sketch");
    expect(r.body.takes.map((t) => t.letter)).toEqual(["A", "B", "C"]);
    expect(Object.keys(r.body.files).filter((f) => f.endsWith(".tsx"))).toEqual(["A.tsx", "B.tsx", "C.tsx"]);
  });

  it("answers in plain sentences when there is nothing to make", async () => {
    const noBox = await post({ marks: [{ kind: "note", at: { x: 0, y: 0 }, text: "hi" }] });
    expect(noBox.status).toBe(422);
    expect(noBox.body).toEqual({ ok: false, error: "Draw at least one box to make a draft from.", reason: "nothing-to-make" });
  });

  it("builds from the starter kit when the project has no component library (P0-12, #656)", async () => {
    await rm(path.join(dir, "src/components"), { recursive: true });
    const noLibrary = await post({ marks: BOXES_AND_ARROWS });
    expect(noLibrary.status).toBe(200);
    expect((noLibrary.body as unknown as { library: string }).library).toBe("starter");
    expect(noLibrary.body.takes).toHaveLength(1);
    expect(noLibrary.body.takes[0]!.code).toContain('from "./kit/');
    expect(Object.keys(noLibrary.body.files)).toEqual(expect.arrayContaining(["A.tsx", "kit/tokens.css", "kit/Button.tsx", "kit/Card.tsx"]));
  });

  it("refuses a malformed request with 400 and the wrong method with 405", async () => {
    expect((await post({ marks: [] })).status).toBe(400);
    expect((await post({ marks: [{ kind: "box", x: 0, y: 0, w: 0, h: 10 }] })).body.reason).toBe("invalid-request");
    expect((await post({ marks: BOXES_AND_ARROWS, takes: 4 })).status).toBe(400);
    expect((await post({ marks: BOXES_AND_ARROWS, name: "Not A Name" })).status).toBe(400);
    const bad = await fetch(`${base}/api/sketch-drafts`, { method: "POST", body: "{nope" });
    expect(bad.status).toBe(400);
    expect((await fetch(`${base}/api/sketch-drafts`)).status).toBe(405);
    expect((await fetch(`${base}/api/sketch-drafts/library`, { method: "POST", body: "{}" })).status).toBe(405);
  });
});

describe("parseSketchDraftRequest", () => {
  it("keeps only the mark fields core reads", () => {
    expect(parseSketchDraftRequest({ marks: [{ kind: "box", x: 1, y: 2, w: 3, h: 4, colour: "red" }], takes: 2 })).toEqual({
      marks: [{ kind: "box", x: 1, y: 2, w: 3, h: 4 }],
      takes: 2,
    });
    expect(parseSketchDraftRequest({ marks: [{ kind: "pen", points: [{ x: 0, y: 0, p: 1 }] }] })).toEqual({
      marks: [{ kind: "pen", points: [{ x: 0, y: 0 }] }],
    });
  });

  it("refuses too many marks, unknown kinds and non-finite numbers", () => {
    const many = Array.from({ length: MAX_SKETCH_MARKS + 1 }, () => ({ kind: "box", x: 0, y: 0, w: 1, h: 1 }));
    expect(() => parseSketchDraftRequest({ marks: many })).toThrow(/more than/);
    expect(() => parseSketchDraftRequest({ marks: [{ kind: "circle" }] })).toThrow(/kind/);
    expect(() => parseSketchDraftRequest({ marks: [{ kind: "arrow", from: { x: 0, y: 0 }, to: { x: null, y: 0 } }] })).toThrow(/point/);
    expect(() => parseSketchDraftRequest({ marks: [{ kind: "note", at: { x: 0, y: 0 }, text: "x".repeat(301) }] })).toThrow(/at most/);
  });
});

describe("make this over a real screen (FR-19, #775)", () => {
  it("parses a parent screen and refuses a malformed one", () => {
    const marks = [{ kind: "box", x: 0, y: 0, w: 10, h: 10 }];
    expect(parseSketchDraftRequest({ marks, parent: { route: "/invoices", file: "src/Invoices.tsx" } }).parent).toEqual({
      route: "/invoices",
      file: "src/Invoices.tsx",
    });
    expect(parseSketchDraftRequest({ marks, parent: null }).parent).toBeUndefined();
    expect(() => parseSketchDraftRequest({ marks, parent: { route: "invoices" } })).toThrow(/parent/);
    expect(() => parseSketchDraftRequest({ marks, parent: { route: "/x", file: 3 } })).toThrow(/parent/);
  });

  it("with no design open, a sketch over a screen with a file is refused in plain words", async () => {
    await write("src/Invoices.tsx", "export default function Invoices() {\n  return <main>Invoices</main>;\n}\n");
    const r = await post({ marks: BOXES_AND_ARROWS, parent: { route: "/invoices", file: "src/Invoices.tsx" } });
    expect(r.status).toBe(409);
    expect(r.body.reason).toBe("no-design");
    expect(r.body.error).toBe("Open a design first to make this over a screen.");
  });

  it("a screen with no file in the project falls back to the lo-fi takes and says why", async () => {
    const r = await post({ marks: BOXES_AND_ARROWS, name: "plans", parent: { route: "/invoices", file: "src/Missing.tsx" } });
    expect(r.status).toBe(200);
    expect(r.body.takes[0]!.components).toEqual(["Heading", "Card", "Card", "Button"]);
    const refs = (r.body.intent as unknown as { references: string[] }).references;
    expect(refs[0]).toMatch(/^From your sketch: 4 boxes/);
    expect(refs.at(-1)).toBe("screen /invoices has no file to start from, so this started from a blank page");
  });
});
