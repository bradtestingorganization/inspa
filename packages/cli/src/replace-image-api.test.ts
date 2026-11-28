import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EditHistory } from "@inspa/core";
import { createReplaceImageApi } from "./replace-image-api.js";
import { createSessionState, type SessionState } from "./session-state.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let server: Server;
let base: string;
let session: SessionState;
let history: EditHistory;

const APP = `import logoUrl from "./assets/logo.svg";\n\nexport function App() {\n  return <main><img src={logoUrl} alt="Acme" /></main>;\n}\n`;
const TARGET = "src/App.tsx:4:16";

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-replace-image-api-"));
  await mkdir(path.join(dir, "src/assets"), { recursive: true });
  await writeFile(path.join(dir, "src/assets/logo.svg"), `<svg xmlns="http://www.w3.org/2000/svg"/>`);
  await writeFile(path.join(dir, "src/assets/mark.png"), "png");
  await writeFile(path.join(dir, "src/App.tsx"), APP);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  session = createSessionState(dir);
  history = new EditHistory();
  const api = createReplaceImageApi({ root: dir, session, history });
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

const post = (body: unknown) => fetch(base + "/api/replace-image", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const undo = () => fetch(base + "/api/session/undo", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });

describe("/api/replace-image (#410)", () => {
  it("reports the current src, lists assets and serves thumbnails", async () => {
    const src = (await (await fetch(`${base}/api/replace-image?target=${TARGET}`)).json()) as Record<string, unknown>;
    expect(src).toMatchObject({ kind: "import", value: "./assets/logo.svg", binding: "logoUrl", shared: false, tag: "img", alt: "Acme" });
    const list = (await (await fetch(`${base}/api/replace-image/assets`)).json()) as { assets: Array<{ path: string }> };
    expect(list.assets.map((a) => a.path)).toEqual(["src/assets/logo.svg", "src/assets/mark.png"]);
    const file = await fetch(`${base}/api/replace-image/file?path=src/assets/logo.svg`);
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toBe("image/svg+xml");
    expect(file.headers.get("content-security-policy")).toContain("sandbox");
    expect((await fetch(`${base}/api/replace-image/file?path=src/App.tsx`)).status).toBe(400);
    expect((await fetch(`${base}/api/replace-image/file?path=../x.png`)).status).toBe(400);
  });

  it("replaces with a repo asset as one session step, and undo restores the old src", async () => {
    const res = await post({ target: TARGET, asset: "src/assets/mark.png", route: "/" });
    const body = (await res.json()) as Record<string, unknown>;
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, files: ["src/App.tsx"], step: 1, message: "Replaced image logo.svg → mark.png", src: TARGET, added: false });
    expect(await readFile(path.join(dir, "src/App.tsx"), "utf8")).toBe(APP.replace("./assets/logo.svg", "./assets/mark.png"));
    expect(session.current()!.checkpoints[1]).toMatchObject({ kind: "inspector", prompt: body.message, route: "/" });
    expect(history.last()).toMatchObject({ prompt: body.message, files: ["src/App.tsx"] });
    expect((await undo()).status).toBe(200);
    expect(await readFile(path.join(dir, "src/App.tsx"), "utf8")).toBe(APP);
  });

  it("uploads a new asset; undo removes the file it wrote", async () => {
    const data = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><circle r="1"/></svg>`).toString("base64");
    const res = await post({ target: TARGET, upload: { name: "Brand Mark.svg", mediaType: "image/svg+xml", data } });
    const body = (await res.json()) as Record<string, unknown>;
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, asset: "src/assets/brand-mark.svg", added: true, files: ["src/App.tsx", "src/assets/brand-mark.svg"] });
    expect(existsSync(path.join(dir, "src/assets/brand-mark.svg"))).toBe(true);
    expect((await undo()).status).toBe(200);
    expect(await readFile(path.join(dir, "src/App.tsx"), "utf8")).toBe(APP);
    expect(existsSync(path.join(dir, "src/assets/brand-mark.svg"))).toBe(false);
  });

  it("refuses a computed src, a too-big or unsafe upload, and a bad body", async () => {
    await writeFile(path.join(dir, "src/App.tsx"), `export function App({ src }: { src: string }) {\n  return <main><img src={src} alt="" /></main>;\n}\n`);
    const computed = await post({ target: "src/App.tsx:2:16", asset: "src/assets/mark.png" });
    expect(computed.status).toBe(422);
    expect(((await computed.json()) as { reason: string }).reason).toBe("computed");
    expect((await fetch(`${base}/api/replace-image?target=src/App.tsx:2:16`)).status).toBe(422);
    await writeFile(path.join(dir, "src/App.tsx"), APP);
    const bad = await post({ target: TARGET, upload: { name: "x.svg", mediaType: "image/svg+xml", data: Buffer.from("<svg onload=alert(1)></svg>").toString("base64") } });
    expect(bad.status).toBe(422);
    expect(((await bad.json()) as { error: string }).error).toMatch(/event handler/);
    const big = await post({ target: TARGET, upload: { name: "x.png", mediaType: "image/png", data: "A".repeat(2_900_000) } });
    expect(big.status).toBe(422);
    expect(((await big.json()) as { error: string }).error).toMatch(/at most 2\.0 MB/);
    expect((await post({ target: TARGET })).status).toBe(400);
    expect((await post({ target: TARGET, asset: "a.png", upload: {} })).status).toBe(400);
    expect(await readFile(path.join(dir, "src/App.tsx"), "utf8")).toBe(APP);
  });
});
