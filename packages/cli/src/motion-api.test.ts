import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EditHistory } from "@inspa/core";
import { createMotionApi } from "./motion-api.js";
import { createSessionState, type SessionState } from "./session-state.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const LEDGERLY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../examples/ledgerly/src/layout");

let dir: string;
let server: Server;
let base: string;
let session: SessionState;
let history: EditHistory;
let sidebarCss: string;
/** Ledgerly's help toggle: `<button className="sidebar__toggle">` in Sidebar.tsx. */
let TOGGLE: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-motion-api-"));
  await mkdir(path.join(dir, "src/layout"), { recursive: true });
  for (const f of ["Sidebar.tsx", "Sidebar.css"]) await copyFile(path.join(LEDGERLY, f), path.join(dir, "src/layout", f));
  await writeFile(
    path.join(dir, "src/D.tsx"),
    `import { motion } from "framer-motion";\nexport const D = () => <motion.div animate={{ x: 1 }}>x</motion.div>;\n`,
  );
  sidebarCss = await readFile(path.join(dir, "src/layout/Sidebar.css"), "utf8");
  const tsx = (await readFile(path.join(dir, "src/layout/Sidebar.tsx"), "utf8")).split("\n");
  const line = tsx.findIndex((l) => l.includes('className="sidebar__toggle"')) - 2; // `<button` is two lines up
  expect(tsx[line]).toMatch(/^\s*<button$/);
  TOGGLE = `src/layout/Sidebar.tsx:${line + 1}:${tsx[line]!.indexOf("<") + 1}`;
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  session = createSessionState(dir);
  history = new EditHistory();
  const api = createMotionApi({ root: dir, session, history });
  server = createServer((req, res) => {
    const p = new URL(req.url ?? "/", "http://x").pathname;
    if (!api(req, res, p) && !session.handle(req, res)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await rm(dir, { recursive: true, force: true });
});

const get = (sel: string) => fetch(`${base}/api/motion?sel=${encodeURIComponent(sel)}`);
const post = (body: unknown) => fetch(base + "/api/motion", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const css = () => readFile(path.join(dir, "src/layout/Sidebar.css"), "utf8");

describe("/api/motion (MO-2, #1533)", () => {
  it("on Ledgerly's help toggle: a hover colour and a 200 ms ease-out land in source as one step; one undo reverts", async () => {
    const before = await get(TOGGLE);
    expect(before.status).toBe(200);
    expect(await before.json()).toMatchObject({
      ok: true,
      system: "css",
      writable: true,
      transition: [],
      source: expect.stringMatching(/^src\/layout\/Sidebar\.css:\d+$/),
    });

    const res = await post({
      sel: TOGGLE,
      patch: {
        transition: [{ property: "background-color", durationMs: 200, easing: "ease-out", delayMs: 0 }],
        states: { hover: [{ prop: "background-color", value: "var(--color-accent)" }] },
      },
      route: "/",
    });
    const body = (await res.json()) as { ok: boolean; files: string[]; step: number; message: string; motion: { transition: unknown[] } };
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, files: ["src/layout/Sidebar.css"], step: 1 });
    expect(body.message).toBe("Motion on <button>: on hover, changes smoothly");
    expect(body.motion.transition).toEqual([{ property: "background-color", durationMs: 200, easing: "ease-out", delayMs: 0 }]);
    const after = await css();
    expect(after).toContain("  cursor: pointer;\n  transition: background-color 200ms ease-out;\n}");
    expect(after).toContain(".sidebar__toggle:hover {\n  background-color: var(--color-accent);\n}");
    expect(session.current()!.checkpoints[1]).toMatchObject({ kind: "inspector", summary: body.message, src: TOGGLE, route: "/" });
    expect(history.last()).toMatchObject({ summary: body.message, files: ["src/layout/Sidebar.css"] });

    const read = (await (await get(TOGGLE)).json()) as { states: Record<string, unknown> };
    expect(read.states).toEqual({ hover: [{ prop: "background-color", value: "var(--color-accent)" }] });

    const undo = await fetch(base + "/api/session/undo", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(undo.status).toBe(200);
    expect(await css()).toBe(sidebarCss);
  });

  it("Framer Motion is read-only: GET says why, POST refuses and writes nothing", async () => {
    const read = (await (await get("src/D.tsx:2:24")).json()) as Record<string, unknown>;
    expect(read).toMatchObject({ ok: true, system: "library", writable: false, why: expect.stringMatching(/Framer Motion/) });
    const res = await post({ sel: "src/D.tsx:2:24", patch: { transition: [] } });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ ok: false, reason: "library" });
    expect(session.current()?.checkpoints.length ?? 1).toBe(1);
  });

  it("bad requests are 400; writing the same motion again is `unchanged`", async () => {
    expect((await get("")).status).toBe(400);
    expect((await post({ sel: TOGGLE, patch: { transition: [{ property: "color", durationMs: -1, easing: "ease" }] } })).status).toBe(400);
    const res = await post({ sel: TOGGLE, patch: { transition: [] } });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ reason: "unchanged" });
    expect(await css()).toBe(sidebarCss);
  });
});

describe("/api/motion entrances and exits", () => {
  const DIALOG_CSS = `.invoice-dialog {\n  padding: 24px;\n  border: 0;\n}\n`;
  const dialogCss = () => readFile(path.join(dir, "src/InvoiceDialog.css"), "utf8");
  const SEL = "src/InvoiceDialog.tsx:3:3";

  it("each is one step under the title it was sent with, and undoes on its own", async () => {
    await writeFile(
      path.join(dir, "src/InvoiceDialog.tsx"),
      `import "./InvoiceDialog.css";\nexport const InvoiceDialog = () => (\n  <dialog className="invoice-dialog">Invoice</dialog>\n);\n`,
    );
    await writeFile(path.join(dir, "src/InvoiceDialog.css"), DIALOG_CSS);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "dialog");
    expect(await (await get(SEL)).json()).toMatchObject({
      ok: true,
      enter: { preset: "none", writable: true },
      exit: { supported: true },
      hover: { preset: "none" },
    });

    const title = "Dialog · Appears · None → Slide up";
    const res = await post({ sel: SEL, patch: { enter: { preset: "slide-up", duration: 220, easing: "ease-out" } }, title, route: "/" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, step: 1, motion: { enter: { preset: "slide-up", duration: 220 } } });
    expect(session.current()!.checkpoints[1]).toMatchObject({ kind: "inspector", prompt: title });
    const appears = await dialogCss();
    expect((await post({ sel: SEL, patch: { exit: { preset: "fade", duration: 160, easing: "ease-in" } } })).status).toBe(200);
    expect(await dialogCss()).toContain("display 160ms ease-in allow-discrete, overlay 160ms ease-in allow-discrete");

    const undo = () => fetch(base + "/api/session/undo", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    await undo();
    expect(await dialogCss()).toBe(appears);
    await undo();
    expect(await dialogCss()).toBe(DIALOG_CSS);
  });
});
