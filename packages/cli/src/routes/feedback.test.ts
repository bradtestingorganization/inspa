/**
 * Send feedback and crash reports, daemon side (#1506, FB-1): `/api/feedback` builds the redacted issue text and link,
 * `/api/feedback/crash` offers a recorded crash once, `/api/feedback/url` turns edited text into the link. Sends nothing.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { feedbackUrlCommand, getFeedbackCommand, getFeedbackCrashCommand } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordCrash } from "../feedback.js";
import { createFeedbackRoutes, type FeedbackRouteDeps } from "./feedback.js";
import { ROUTES } from "./index.js";

const ghToken = () => ["gh", "p_", "Z9y8X7w6V5u4T3s2R1q0P9o8N7m6L5k4J3i2"].join("");
const secretValue = () => ["Qm", "Vx7", "pLk", "2Rt", "9Yw"].join("");
const HOME = "/home/designer";

let dir: string;
let server: Server;
let base: string;
let doctorCalls = 0;

async function serve(deps: FeedbackRouteDeps) {
  const route = createFeedbackRoutes(deps)({ appUrl: "http://localhost:5999/", projectRoot: dir, editEnabled: true });
  server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (!route(req, res, path)) {
      res.statusCode = 404;
      res.end();
    }
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const deps = (): FeedbackRouteDeps => ({
  home: HOME,
  env: { HOME, STRIPE_WEBHOOK: secretValue() },
  version: () => "0.9.0",
  os: () => "Linux 6.1 x64",
  framework: () => "Vite + React",
  repo: "https://github.com/o/inspa",
  doctorText: async () => {
    doctorCalls++;
    return `Inspa doctor\n\n✓ Node 22\n✗ ${HOME}/apps/shop: gh said ${ghToken()} and ${secretValue()}\n`;
  },
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inspa-feedback-route-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "shop" }));
  doctorCalls = 0;
});

afterEach(async () => {
  await new Promise<void>((ok) => server.close(() => ok()));
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("/api/feedback", () => {
  it("is registered with the daemon's routes", () => {
    server = createServer();
    expect(ROUTES.some((f) => f.toString().includes("/api/feedback/crash"))).toBe(true);
  });

  it("answers the issue text and a pre-filled link with version, OS, framework and doctor, redacted", async () => {
    await serve(deps());
    const res = await fetch(`${base}/api/feedback?doing=${encodeURIComponent(`Editing ${HOME}/apps/shop/src/App.tsx`)}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { title: string; body: string; url: string };
    expect(getFeedbackCommand.response.safeParse(body).success).toBe(true);
    expect(body.title).toBe("Feedback: Editing ~/apps/shop/src/App.tsx");
    for (const want of ["- inspa: 0.9.0", "- OS: Linux 6.1 x64", "- Framework: Vite + React", "### inspa doctor", "✓ Node 22", "~/apps/shop"])
      expect(body.body).toContain(want);
    const url = new URL(body.url);
    expect(url.origin + url.pathname).toBe("https://github.com/o/inspa/issues/new");
    expect(url.searchParams.get("body")).toBe(body.body);
    for (const leak of [HOME, encodeURIComponent(HOME), ghToken(), secretValue(), "designer"]) {
      expect(body.body).not.toContain(leak);
      expect(body.url).not.toContain(leak);
    }
  });

  it("redacts the person's edited text again when it becomes the link", async () => {
    await serve(deps());
    const res = await fetch(`${base}/api/feedback/url`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Broke", body: `My edit: see ${HOME}/x and ${ghToken()}` }),
    });
    const reply = (await res.json()) as { url: string };
    expect(feedbackUrlCommand.response.safeParse(reply).success).toBe(true);
    const { url } = reply;
    const sent = new URL(url).searchParams.get("body")!;
    expect(sent).toBe("My edit: see ~/x and ***");
  });

  it("refuses an edit that is not text", async () => {
    await serve(deps());
    const res = await fetch(`${base}/api/feedback/url`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(400);
  });
});

describe("/api/feedback/crash", () => {
  it("offers a forced daemon crash once, with the redacted stack", async () => {
    await serve(deps());
    const err = new Error(`forced crash reading ${HOME}/apps/shop/.env with ${ghToken()}`);
    recordCrash(dir, err, (s) => s.split(ghToken()).join("***").split(HOME).join("~"));
    const first = (await (await fetch(`${base}/api/feedback/crash`)).json()) as { crash: { title: string; body: string; url: string; at: string } | null };
    expect(getFeedbackCrashCommand.response.safeParse(first).success).toBe(true);
    expect(first.crash).not.toBeNull();
    expect(first.crash!.title).toMatch(/^Crash \(daemon\): Error: forced crash reading ~\/apps\/shop\/\.env with \*\*\*/);
    expect(first.crash!.body).toContain("### Stack trace (daemon)");
    expect(first.crash!.body).not.toContain(HOME);
    expect(first.crash!.url).not.toContain(ghToken());
    const second = (await (await fetch(`${base}/api/feedback/crash`)).json()) as { crash: unknown };
    expect(second.crash).toBeNull();
  });

  it("offers nothing when there was no crash", async () => {
    await serve(deps());
    expect(await (await fetch(`${base}/api/feedback/crash`)).json()).toEqual({ crash: null });
  });
});

describe("nothing is sent without a click", () => {
  it("building the report and the crash offer makes no network call beyond answering the editor", async () => {
    await serve(deps());
    // Every outgoing connection of this process is noted: the only ones allowed are the test's own requests to the
    // route's server. fetch is spied too, so a call that never got as far as a socket still fails the test.
    const net = await import("node:net");
    const targets: string[] = [];
    const connect = net.Socket.prototype.connect;
    const connectSpy = vi.spyOn(net.Socket.prototype, "connect").mockImplementation(function (this: InstanceType<typeof net.Socket>, ...args: unknown[]) {
      // Node's own net.connect passes its normalised arguments as one array.
      const first = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
      const o = first as { port?: number; host?: string; path?: string } | number;
      targets.push(typeof o === "object" ? (o.path ? `ipc:${o.path}` : `${o.host ?? ""}:${o.port ?? ""}`) : `${String(args[1] ?? "")}:${o}`);
      return (connect as (...a: unknown[]) => unknown).apply(this, args) as InstanceType<typeof net.Socket>;
    });
    const ownFetch = globalThis.fetch.bind(globalThis);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    recordCrash(dir, new Error("x"), (s) => s);
    await ownFetch(`${base}/api/feedback`);
    await ownFetch(`${base}/api/feedback/crash`);
    await ownFetch(`${base}/api/feedback/url`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "t", body: "b" }),
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    const port = new URL(base).port;
    expect(targets.length).toBeGreaterThan(0);
    expect(targets.filter((t) => !t.endsWith(`:${port}`))).toEqual([]);
    connectSpy.mockRestore();
    expect(doctorCalls).toBe(1);
  });
});
