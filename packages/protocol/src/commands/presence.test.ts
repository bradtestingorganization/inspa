import { describe, expect, it } from "vitest";
import { ErrorReplySchema } from "./command.js";
import { findCommand } from "./index.js";
import { PresenceStreamEventSchema } from "./presence.js";

/**
 * The answers below are shaped as cli `presence-relay.ts` relays Cloud's editor-presence room, and as
 * `selection-api.ts` and `cloud-auth.ts` `cloudStatus` build them.
 */
type Method = "GET" | "POST" | "PUT";
const cmd = (method: Method, path: string) => {
  const c = findCommand(method, path);
  if (!c) throw new Error(`no command for ${method} ${path}`);
  return c;
};

const member = {
  id: "m2",
  name: "Ada",
  color: "#2B59FF",
  cursor: { x: 120, y: 48, anchor: { src: "src/App.tsx:12:5", n: 0, fx: 0.25, fy: 0.5 } },
  view: { url: "/invoices", scrollX: 0, scrollY: 0 },
  focus: { src: "src/App.tsx:12:5", label: "<Card>" },
};
const relay = "0123456789abcdef01234567";
const token = (location: string) => `${location}#0123456789abcdef.fedcba9876543210`;

describe("presence commands", () => {
  it("are found by method and path", () => {
    const names: Array<[Method, string, string]> = [
      ["GET", "/api/presence", "presence.stream"],
      ["POST", "/api/presence", "presence.update"],
      ["GET", "/api/selection", "presence.selection"],
      ["PUT", "/api/selection", "presence.select"],
      ["GET", "/api/cloud", "presence.cloud"],
      ["GET", "/api/cloud/bundle", "presence.cloudBundle"],
      ["GET", "/api/cloud/bundle/cache", "presence.cloudBundleCache"],
      ["POST", "/api/cloud/bundle/cache", "presence.saveCloudBundleCache"],
    ];
    for (const [method, path, name] of names) expect(findCommand(method, path)?.name, `${method} ${path}`).toBe(name);
    expect(findCommand("HEAD", "/api/selection")?.name).toBe("presence.selection");
    expect(findCommand("POST", "/api/cloud")).toBeUndefined();
    expect(findCommand("POST", "/api/cloud/bundle")).toBeUndefined();
  });

  it("describe the Cloud bundle the daemon passes on and caches (#1062)", () => {
    const bundle = { apiVersion: 1, version: "2026.12.11-1", code: "export default () => {}", signature: "c2ln" };
    expect(cmd("GET", "/api/cloud/bundle").response.parse({ ...bundle, extra: 1 })).toEqual(bundle);
    expect(cmd("GET", "/api/cloud/bundle").response.safeParse({ version: "v", code: "" }).success).toBe(false);
    expect(cmd("GET", "/api/cloud/bundle/cache").response.parse({ bundle: null })).toEqual({ bundle: null });
    expect(cmd("GET", "/api/cloud/bundle/cache").response.parse({ bundle })).toEqual({ bundle });
    const save = cmd("POST", "/api/cloud/bundle/cache");
    expect(save.request.safeParse(bundle).success).toBe(true);
    expect(save.request.safeParse({ ...bundle, apiVersion: 1.5 }).success).toBe(false);
    expect(save.response.parse({ ok: true })).toEqual({ ok: true });
  });

  it("check each event of the presence stream", () => {
    const stream = cmd("GET", "/api/presence");
    expect(stream.response).toBe(PresenceStreamEventSchema);
    const you = { ...member, id: "m1", name: "Grace", cursor: null, view: null };
    const hello = { relay, you, members: [member], heartbeatMs: 10_000, idleMs: 10_000, workspace: "acme", project: "acme/shop" };
    expect(stream.response.safeParse({ event: "hello", data: hello }).success).toBe(true);
    expect(stream.response.safeParse({ event: "hello", data: { ...hello, members: [] } }).success).toBe(true);
    // Cloud's member token never reaches the page; extra fields are dropped, a missing relay is refused.
    expect(stream.response.parse({ event: "hello", data: { ...hello, token: "t" } })).toEqual({ event: "hello", data: hello });
    const { relay: _r, ...noRelay } = hello;
    expect(stream.response.safeParse({ event: "hello", data: noRelay }).success).toBe(false);

    expect(stream.response.safeParse({ event: "join", data: { member } }).success).toBe(true);
    const { focus: _f, ...noFocus } = member;
    expect(stream.response.safeParse({ event: "update", data: { member: { ...noFocus, cursor: null } } }).success).toBe(true);
    expect(stream.response.safeParse({ event: "update", data: { member: { ...member, focus: null } } }).success).toBe(true);
    expect(stream.response.safeParse({ event: "update", data: { member: { ...member, view: undefined } } }).success).toBe(false);
    expect(stream.response.safeParse({ event: "leave", data: { id: "m2", reason: "timeout" } }).success).toBe(true);
    expect(stream.response.safeParse({ event: "leave", data: { id: "m2", reason: "kicked" } }).success).toBe(false);

    for (const reason of ["signed-out", "no-workspace", "error"]) {
      expect(stream.response.safeParse({ event: "off", data: { reason, message: "Sign in" } }).success, reason).toBe(true);
    }
    expect(stream.response.safeParse({ event: "off", data: { reason: "gone", message: "x" } }).success).toBe(false);
    expect(stream.response.safeParse({ event: "ping", data: {} }).success).toBe(false);
  });

  it("check a presence update", () => {
    const update = cmd("POST", "/api/presence");
    expect(update.request.safeParse({ relay }).success, "a heartbeat").toBe(true);
    expect(update.request.safeParse({ relay, cursor: member.cursor }).success).toBe(true);
    expect(update.request.safeParse({ relay, cursor: { x: 3, y: 4 }, view: { url: "/" }, focus: member.focus }).success).toBe(true);
    expect(update.request.safeParse({ relay, cursor: null, view: null, focus: null }).success).toBe(true);
    expect(update.request.safeParse({}).success).toBe(false);
    expect(update.request.safeParse({ relay: "" }).success).toBe(false);
    expect(update.request.safeParse({ relay, view: { url: "//evil.example/" } }).success).toBe(false);
    expect(update.request.safeParse({ relay, view: { url: "https://x.example/" } }).success).toBe(false);
    expect(update.request.safeParse({ relay, focus: { src: "", label: "x" } }).success).toBe(false);
    expect(update.request.safeParse({ relay, cursor: { x: 1, y: 2, anchor: { src: "a", n: 0, fx: 0 } } }).success).toBe(false);
    expect(update.response.safeParse({ ok: true }).success).toBe(true);
    expect(update.response.safeParse({ ok: false }).success).toBe(false);
    // 410, 502 and Cloud's own status are plain refusals.
    expect(ErrorReplySchema.safeParse({ error: "Not in the room any more; reconnect." }).success).toBe(true);
  });

  it("check a shared selection the way the route parses it", () => {
    const put = cmd("PUT", "/api/selection");
    const src = "src/billing/InvoicesPage.tsx:30:9";
    expect(put.request.safeParse(null).success, "null clears").toBe(true);
    expect(put.request.safeParse({ src }).success).toBe(true);
    expect(put.request.safeParse({ src: "src/App.tsx:12" }).success, "file:line").toBe(true);
    expect(put.request.safeParse({ src: ` ${src} ` }).success, "trimmed").toBe(true);
    expect(
      put.request.safeParse({
        src: token(src),
        component: "InvoiceRow",
        usage: token("src/billing/Table.tsx:8:3"),
        also: [token("src/App.tsx:4:1"), "src/App.tsx:5:1"],
        page: "/invoices",
        revs: { "src/billing/InvoicesPage.tsx": "0123456789abcdef" },
      }).success,
    ).toBe(true);
    expect(put.request.safeParse({ src, component: null, usage: "", also: null, revs: null }).success).toBe(true);
    for (const bad of ["", "src/App.tsx", "src/App.tsx:x", `${src}#nothex.nothex`]) {
      expect(put.request.safeParse({ src: bad }).success, bad).toBe(false);
    }
    expect(put.request.safeParse({ src, also: ["nope"] }).success).toBe(false);
    expect(put.request.safeParse({ src, also: src }).success).toBe(false);
    expect(put.request.safeParse({ src, component: 3 }).success).toBe(false);
    expect(put.request.safeParse({ src, page: "x".repeat(2049) }).success).toBe(false);
    expect(put.request.safeParse({ src, revs: { "a.tsx": "short" } }).success).toBe(false);
    expect(put.request.safeParse({ src, revs: [] }).success).toBe(false);
    const many = Object.fromEntries(Array.from({ length: 103 }, (_, i) => [`f${i}.tsx`, "0123456789abcdef"]));
    expect(put.request.safeParse({ src, revs: many }).success).toBe(false);
    expect(put.request.safeParse([src]).success).toBe(false);

    const kept = { src, component: "InvoiceRow", also: [], page: "/invoices", updatedAt: "2026-11-28T14:00:00.000Z" };
    expect(put.response.safeParse({ ok: true, selection: kept }).success).toBe(true);
    expect(put.response.safeParse({ ok: true, selection: null }).success).toBe(true);
    expect(put.response.safeParse({ ok: true, selection: { ...kept, also: undefined } }).success).toBe(false);
    expect(put.response.safeParse({ ok: true, selection: { ...kept, updatedAt: "yesterday" } }).success).toBe(false);
    expect(ErrorReplySchema.safeParse({ ok: false, error: `"src" must be a data-inspa-src value like "src/App.tsx:12:5".` }).success).toBe(true);
  });

  it("check what GET answers of the selection, held or stale", () => {
    const get = cmd("GET", "/api/selection");
    const src = "src/App.tsx:12:5";
    const selection = { src, also: [], updatedAt: "2026-11-28T14:00:00.000Z" };
    expect(get.response.safeParse({ selection: null }).success).toBe(true);
    expect(get.response.safeParse({ selection }).success).toBe(true);
    expect(get.response.safeParse({ selection: { ...selection, tokens: { [src]: token(src) } } }).success).toBe(true);
    const stale = { reason: "stale-source", why: "rev", at: src, file: "src/App.tsx", error: "The preview is behind your files." };
    expect(get.response.safeParse({ selection: null, stale }).success).toBe(true);
    for (const why of ["location", "outside", "no-token", "mark", "changed"]) {
      expect(get.response.safeParse({ selection: null, stale: { ...stale, why } }).success, why).toBe(true);
    }
    expect(get.response.safeParse({ selection: null, stale: { ...stale, why: "moved" } }).success).toBe(false);
    expect(get.response.safeParse({ selection, stale }).success, "stale answers null").toBe(false);
    expect(get.response.safeParse({}).success).toBe(false);
  });

  it("check the Cloud sign-in", () => {
    const cloud = cmd("GET", "/api/cloud");
    expect(cloud.request.safeParse({}).success).toBe(true);
    expect(cloud.request.safeParse({ fresh: "1" }).success).toBe(true);
    expect(cloud.request.safeParse({ fresh: "yes" }).success).toBe(false);
    const signedIn = {
      signedIn: true,
      cloud: "https://cloud.inspa.dev",
      user: { name: "Ada", email: null },
      workspaces: [{ slug: "acme", name: "Acme", role: "owner" }],
    };
    expect(cloud.response.safeParse({ signedIn: false }).success).toBe(true);
    expect(cloud.response.safeParse(signedIn).success).toBe(true);
    const { workspaces: _w, ...offline } = signedIn;
    expect(cloud.response.safeParse({ ...offline, error: "Inspa Cloud answered 503" }).success).toBe(true);
    expect(cloud.response.safeParse({ signedIn: true }).success).toBe(false);
    expect(cloud.response.safeParse({ ...signedIn, user: { name: "Ada" } }).success).toBe(false);
    expect(cloud.response.safeParse({ ...signedIn, workspaces: [{ slug: "acme", name: "Acme" }] }).success).toBe(false);
  });
});
