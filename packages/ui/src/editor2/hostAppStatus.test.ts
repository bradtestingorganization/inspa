// #1432 (master doc › V3-11 SF-8): the host mirrors GET /api/app/status into the session's app, and a request that
// can't connect means inspa itself is gone.
import { createSessionStore } from "@inspa/editor";
import { describe, expect, it } from "vitest";
import { appAfter, readAppStatus, refreshAppStatus, RESTART_GRACE_MS } from "./hostAppStatus.js";

const URL_ = "http://127.0.0.1:4100/";
const running = { kind: "status", status: { state: "running", managed: true, url: "http://localhost:5173" } } as const;
const stopped = { kind: "status", status: { state: "stopped", managed: true, url: "http://localhost:5173" } } as const;

function answer(body: unknown, status = 200): typeof fetch {
  return (async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })) as typeof fetch;
}

describe("readAppStatus", () => {
  it("reads the status, says gone when the request can't connect, and unknown for anything else", async () => {
    expect(await readAppStatus(answer({ state: "stopped", managed: false, url: "u" }))).toEqual({
      kind: "status",
      status: { state: "stopped", managed: false, url: "u" },
    });
    const refused = (async () => {
      throw new TypeError("Failed to fetch");
    }) as typeof fetch;
    expect(await readAppStatus(refused)).toEqual({ kind: "gone" });
    expect(await readAppStatus(answer({ error: "not here" }, 404))).toEqual({ kind: "unknown" });
    expect(await readAppStatus(answer({ nope: 1 }))).toEqual({ kind: "unknown" });
  });
});

describe("appAfter", () => {
  it("turns Running into App stopped, keeping the URL the frames load", () => {
    expect(appAfter({ state: "running", url: URL_ }, stopped, 10)).toEqual({ state: "stopped", url: URL_, managed: true, since: 10 });
  });

  it("brings a stopped app and a disconnected editor back to Running", () => {
    expect(appAfter({ state: "stopped", url: URL_, since: 1 }, running, 10)?.state).toBe("running");
    expect(appAfter({ state: "disconnected", url: URL_, since: 1 }, running, 10)?.state).toBe("running");
    expect(appAfter({ state: "starting", url: null }, running, 10)?.state).toBe("running");
  });

  it("says disconnected when inspa is gone, once", () => {
    expect(appAfter({ state: "running", url: URL_ }, { kind: "gone" }, 10)).toEqual({ state: "disconnected", url: URL_, since: 10 });
    expect(appAfter({ state: "disconnected", url: URL_, since: 10 }, { kind: "gone" }, 20)).toBeNull();
  });

  it("changes nothing when nothing changed, or the status has nothing to say", () => {
    expect(appAfter({ state: "running", url: URL_, managed: true }, running, 10)).toBeNull();
    expect(appAfter({ state: "stopped", url: URL_, managed: true, since: 1 }, stopped, 10)).toBeNull();
    expect(appAfter({ state: "running", url: URL_ }, { kind: "unknown" }, 10)).toBeNull();
    expect(appAfter({ state: "preview", url: URL_ }, stopped, 10)).toBeNull();
    expect(appAfter({ state: "none", url: null }, stopped, 10)).toBeNull();
    expect(appAfter({ state: "broken", url: URL_, managed: true }, running, 10)).toBeNull();
  });

  it("keeps a Starting that Restart app began over the dead server's stopped, until the grace ends", () => {
    expect(appAfter({ state: "starting", url: URL_, since: 100 }, stopped, 200)).toBeNull();
    expect(appAfter({ state: "starting", url: URL_, since: 100 }, stopped, 100 + RESTART_GRACE_MS + 1)?.state).toBe("stopped");
  });

  it("drops an answer to a question asked before the app last changed", () => {
    expect(appAfter({ state: "running", url: URL_, since: 50 }, stopped, 60, 40)).toBeNull();
  });
});

describe("refreshAppStatus", () => {
  it("mirrors the status into the session store", async () => {
    const store = createSessionStore({ app: { state: "running", url: URL_ } });
    await refreshAppStatus(store, answer({ state: "stopped", managed: false, url: "http://localhost:5173" }));
    expect(store.getState().app).toMatchObject({ state: "stopped", managed: false, url: URL_ });
  });
});
