/**
 * Visual compare (#214): the real server screenshots the app before and after each
 * prompt step (fake screenshotter), lists them at `GET /api/session/shots`, serves the
 * PNGs, and says why when there is no screenshot browser. FakeAgent on a temp git copy
 * of examples/ledgerly.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BEFORE_TOO_LATE, FakeAgent, firstJsxLine, SCREENSHOT_BROWSER_FIX, shotsDir, type Screenshotter, type StepShooter } from "@inspa/core";
import { createSessionState, startInspaServer, type InspaServer } from "../src/index.js";
import { useLedgerlyRepo } from "./fixtures/ledgerly-repo.js";

const fakeUi = fileURLToPath(new URL("./fixtures/fake-ui/", import.meta.url));
const FILE = "src/billing/InvoiceTable.tsx";
const APP = "http://localhost:5999/";

let dir: string;
let server: InspaServer | undefined;
let line: number;
const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "pipe" }).toString();

// examples/ledgerly committed once per file, copied per test (#432).
const invoicesRepo = useLedgerlyRepo("inspa-shots-api-");

beforeEach(() => {
  dir = invoicesRepo();
  line = firstJsxLine(readFileSync(join(dir, FILE), "utf8"));
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** Writes "<side n> <contents of FILE>" so a shot shows the code state it was taken at. */
function fakeShooter(): { shoot: Screenshotter; urls: string[]; selectors: (string | undefined)[] } {
  const urls: string[] = [];
  const selectors: (string | undefined)[] = [];
  const shoot: Screenshotter = async (reqs) => {
    const out: string[] = [];
    for (const r of reqs) {
      urls.push(r.url);
      selectors.push(r.selector);
      const state = readFileSync(join(dir, FILE), "utf8").match(/padding: "(\d+)px"/)?.[1] ?? "base";
      writeFileSync(r.pageFile, `page@${state}`);
      out.push(r.pageFile);
      if (r.elementFile) {
        writeFileSync(r.elementFile, `element@${state}`);
        out.push(r.elementFile);
      }
    }
    return out;
  };
  return { shoot, urls, selectors };
}

async function serve(shots: {
  screenshot?: Screenshotter;
  browserStatus?: () => never | { state: "unavailable"; reason: string };
  warm?: StepShooter["warm"];
}) {
  const session = createSessionState(dir);
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: APP,
    port: 0,
    edit: { root: dir, agent: new FakeAgent(), session, shots: { url: APP, ...shots } },
    api: async (req, res) => session.handle(req, res),
  });
}

const headers = () => ({ "content-type": "application/json", origin: new URL(server!.url).origin });

async function edit(pad: number, extra: Record<string, unknown> = {}) {
  const res = await fetch(new URL("/api/edit", server!.url), {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ selection: { src: `${FILE}:${line}:5`, component: "InvoiceTable" }, prompt: `- padding: ${pad}px`, ...extra }),
  });
  expect(res.status).toBe(200);
}

async function post(path: string, body: unknown = {}) {
  const res = await fetch(new URL(path, server!.url), { method: "POST", headers: headers(), body: JSON.stringify(body) });
  expect(res.status).toBe(200);
  return (await res.json()) as Record<string, unknown>;
}

interface ShotsBody {
  session: string | null;
  cur: number;
  steps: { n: number; before?: Record<string, string>; after?: Record<string, string>; conditions?: Record<string, unknown>; pending?: boolean }[];
  compare: { before?: string; after?: string; fromStep?: number; toStep?: number };
  fix?: string;
}

async function shots(query = ""): Promise<ShotsBody> {
  const res = await fetch(new URL(`/api/session/shots${query}`, server!.url), { headers: headers() });
  expect(res.status).toBe(200);
  return (await res.json()) as ShotsBody;
}

const text = async (url: string) => {
  const res = await fetch(new URL(url, server!.url), { headers: headers() });
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("image/png");
  return res.text();
};

describe("session shots API (#214)", () => {
  it("shoots before and after each step and serves them, plus the session's base vs. final", async () => {
    const fake = fakeShooter();
    await serve({ screenshot: fake.shoot });
    expect(await shots()).toEqual({ session: null, cur: 0, steps: [], compare: {}, fix: SCREENSHOT_BROWSER_FIX });

    await edit(1);
    await edit(2);
    const body = await shots();
    expect(body.cur).toBe(2);
    expect(body.steps.map((s) => s.n)).toEqual([1, 2]);
    const [one, two] = body.steps;
    expect(await text(one!.before!.page!)).toBe("page@base");
    expect(await text(one!.after!.page!)).toBe("page@1");
    expect(await text(two!.before!.element!)).toBe("element@1");
    expect(await text(two!.after!.element!)).toBe("element@2");
    expect(body.compare).toMatchObject({ fromStep: 1, toStep: 2 });
    expect(await text(body.compare.before!)).toBe("page@base");
    expect(await text(body.compare.after!)).toBe("page@2");
    expect(new Set(fake.urls)).toEqual(new Set([APP]));
    expect(fake.selectors[0]).toBe(`[data-inspa-src="${FILE}:${line}:5"]`);

    // Shots stay out of the code: .inspa/ is ignored.
    expect(git("status", "--porcelain")).not.toContain(".inspa");
  });

  it("an instance edit of a shared component gets an element close-up of that use (#230)", async () => {
    const fake = fakeShooter();
    await serve({ screenshot: fake.shoot });
    const page = "src/billing/InvoicesPage.tsx";
    const usageLine = readFileSync(join(dir, page), "utf8").split("\n").findIndex((l) => l.includes("<Button>New invoice")) + 1;
    expect(usageLine).toBeGreaterThan(0);
    const usage = `${page}:${usageLine}:13`;
    const res = await fetch(new URL("/api/edit", server!.url), {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        selection: { src: usage, component: "Button", usage, scope: "instance", definition: "src/components/Button.tsx:12:5" },
        prompt: "- padding: 3px",
      }),
    });
    expect(res.status).toBe(200);
    const body = await shots();
    const [one] = body.steps;
    expect(one!.before!.element).toBeTruthy();
    expect(one!.after!.element).toBeTruthy();
    expect(one!.before!.element).toMatch(/1-before-element\.png$/);
    expect(one!.after!.element).toMatch(/1-after-element\.png$/);
    // The rendered <button> carries the call site as data-inspa-usage, not data-inspa-src.
    expect(new Set(fake.selectors)).toEqual(new Set([`[data-inspa-usage="${usage}"]`]));
  });

  it("without a browser the steps still work and each side says why", async () => {
    await serve({ browserStatus: () => ({ state: "unavailable", reason: "you're offline" }) });
    await edit(1);
    expect(readFileSync(join(dir, FILE), "utf8")).toContain(`padding: "1px"`);
    const body = await shots();
    expect(body.steps).toEqual([
      {
        n: 1,
        before: { skipped: "no screenshot browser (you're offline)" },
        after: { skipped: "no screenshot browser (you're offline)" },
      },
    ]);
    expect(body.compare).toEqual({});
    // The fix comes with the answer, so the Changes row can say it once (#1369).
    expect(body.fix).toBe(SCREENSHOT_BROWSER_FIX);
  });

  it("an edit does not wait for its before shot; a shot that came too late is not kept (#1369)", async () => {
    // The before shot hangs until the test lets it go: the edit must land anyway.
    let release: () => void = () => undefined;
    const held = new Promise<void>((ok) => (release = ok));
    const sides: string[] = [];
    const shoot: Screenshotter = async (reqs) => {
      const r = reqs[0]!;
      const side = /-(before|after)-page\.png$/.exec(r.pageFile)![1]!;
      sides.push(side);
      if (side === "before") await held;
      writeFileSync(r.pageFile, `page ${side}`);
      return [r.pageFile];
    };
    await serve({ screenshot: shoot });
    await edit(1); // answered while the before shot is still being taken
    expect(readFileSync(join(dir, FILE), "utf8")).toContain(`padding: "1px"`);
    expect(sides).toEqual(["before"]); // the after shot waits for the before side

    // Asked not to wait, the answer lists the step as pending.
    const now = await shots("?wait=0");
    expect(now.steps).toEqual([{ n: 1, pending: true }]);

    release();
    const body = await shots(); // waits for both sides
    expect(sides).toEqual(["before", "after"]);
    const [one] = body.steps;
    // The picture was taken after the file changed, so it may show the change: it is dropped, with the reason.
    expect(one!.before).toEqual({ skipped: BEFORE_TOO_LATE });
    expect(one!.after!.page).toMatch(/1-after-page\.png$/);
    expect(one!.pending).toBeUndefined();
    expect(existsSync(join(shotsDir(dir, body.session!), "1-before-page.png"))).toBe(false);
  });

  it("shoots a step in the view the designer made it in, and warms the page for the next one (#1369)", async () => {
    const requests: Parameters<Screenshotter>[0] = [];
    const shoot: Screenshotter = async (reqs) => {
      requests.push(...reqs);
      for (const r of reqs) writeFileSync(r.pageFile, "page");
      return reqs.map((r) => r.pageFile);
    };
    const warmed: Parameters<StepShooter["warm"]>[0][] = [];
    await serve({ screenshot: shoot, warm: async (r) => void warmed.push(r) });

    expect(await post("/api/session/shots/warm", { route: "/invoices?state=empty", view: { width: 834, height: 1112, theme: "dark" } })).toEqual({ ok: true, warming: true });
    expect(warmed).toEqual([{ url: `${APP}invoices?state=empty`, viewport: { width: 834, height: 1112 }, theme: "dark" }]);

    await edit(1, { route: "/invoices?state=empty", view: { width: 834, height: 1112, theme: "dark" } });
    const body = await shots();
    expect(body.steps[0]!.conditions).toEqual({ width: 834, height: 1112, theme: "dark", route: "/invoices?state=empty" });
    expect(requests).toHaveLength(2);
    for (const r of requests) {
      expect(r).toMatchObject({ url: `${APP}invoices?state=empty`, viewport: { width: 834, height: 1112 }, theme: "dark", pad: 16 });
    }
    expect(requests[1]!.fresh).toBe(true);

    // A view that makes no sense is dropped: the step is shot at the default size.
    await edit(2, { view: { width: 5, height: "tall" } });
    expect((await shots()).steps[1]!.conditions).toBeUndefined();
  });

  it("Undo hides a change's shots, Redo shows them again, and Drop deletes them (#1369)", async () => {
    await serve({ screenshot: fakeShooter().shoot });
    await edit(1);
    await edit(2);
    const { session } = await shots();
    const file = (name: string) => join(shotsDir(dir, session!), name);
    expect((await shots()).steps.map((s) => s.n)).toEqual([1, 2]);

    await post("/api/session/undo");
    expect((await shots()).steps.map((s) => s.n)).toEqual([1]);
    expect(existsSync(file("2-after-page.png"))).toBe(true); // kept for Redo
    await post("/api/session/redo");
    expect((await shots()).steps.map((s) => s.n)).toEqual([1, 2]);

    // Drop: the dropped change's pictures go with it (core's shots.test.ts covers the steps rebuilt after it).
    await post("/api/session/drop", { n: 2 });
    expect((await shots()).steps.map((s) => s.n)).toEqual([1]);
    for (const f of ["2.json", "2-before-page.png", "2-after-page.png", "2-before-element.png", "2-after-element.png"]) {
      expect(existsSync(file(f))).toBe(false);
    }
    expect(existsSync(file("1-after-page.png"))).toBe(true);
    // A new change is shot again, as step 2.
    await edit(3);
    expect((await shots()).steps.map((s) => s.n)).toEqual([1, 2]);
  });

  it("refuses odd shot paths and other methods", async () => {
    await serve({ screenshot: fakeShooter().shoot });
    await edit(1);
    const { session } = await shots();
    for (const p of [`${session}/1.json`, `${session}/..%2F1.json`, `..%2F..%2Fx/1-after-page.png`, `${session}/9-after-page.png`]) {
      const res = await fetch(new URL(`/api/session/shots/${p}`, server!.url), { headers: headers() });
      expect(res.status).toBe(404);
    }
    const res = await fetch(new URL("/api/session/shots", server!.url), { method: "POST", headers: headers(), body: "{}" });
    expect(res.status).toBe(405);
  });
});
