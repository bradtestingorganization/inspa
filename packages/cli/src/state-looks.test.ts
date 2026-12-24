import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";
import type { FrameState } from "@inspa/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { isBlank, judgeLooks, sameLook, statusesHandled } from "./state-looks.js";

/** A 100 × 100 white picture with a dark box of `w` × 20 at the top left. */
function picture(w: number): Buffer {
  const raw = Buffer.alloc(100 * 301, 255);
  for (let y = 0; y < 100; y++) {
    raw[y * 301] = 0;
    if (y < 20) raw.fill(20, y * 301 + 1, y * 301 + 1 + w * 3);
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(100, 0);
  head.writeUInt32BE(100, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

const held = (id: string, mode: "loading" | "error" | "not-found" | "no-access"): FrameState => ({
  id,
  name: id,
  kind: mode === "loading" ? "loading" : "error",
  source: { from: "held", mode },
});
const sample = (id: string): FrameState => ({ id, name: id, kind: "data", source: { from: "fixtures", name: id } });
const LIVE: FrameState = { id: "live", name: "Normal", kind: "data", source: { from: "live" } };
const LOADING = held("loading", "loading");
const FAILED = held("request-error", "error");
const EMPTY = sample("sample-empty");
const full = picture(90);
const blank = picture(0);
const asks = { used: ["/api/customers"], failed: [], ok: 0 };
const judge = (states: FrameState[], pics: Record<string, Buffer>, page: Parameters<typeof judgeLooks>[2] = asks, onServer = false) => {
  const r = judgeLooks([LIVE, ...states], new Map(Object.entries(pics)), page, onServer);
  return { dropped: [...r.dropped], missing: Object.fromEntries(r.missing), pending: r.pending };
};

describe("the looks of a page", () => {
  it("compares pictures by what a person sees", () => {
    expect(sameLook(full, picture(90))).toBe(true);
    expect(sameLook(full, picture(80))).toBe(false);
    expect(isBlank(blank)).toBe(true);
    expect(isBlank(full)).toBe(false);
    expect(sameLook(full, Buffer.from("not a picture"))).toBe(false);
  });

  it("gives a page that loads nothing no loading, failed or empty state, without a picture", () => {
    expect(judge([LOADING, FAILED, EMPTY], {}, { failed: [], used: [], ok: 0 })).toEqual({
      dropped: ["loading", "request-error", "sample-empty"],
      missing: {},
      pending: false,
    });
  });

  it("keeps the ones that have a look of their own", () => {
    expect(judge([LOADING, FAILED, EMPTY], { live: full, loading: picture(10), "request-error": picture(20), "sample-empty": picture(30) })).toEqual({
      dropped: [],
      missing: {},
      pending: false,
    });
  });

  it("says what a page shows for a state nobody designed", () => {
    // The list just stays empty while it loads, and a failure takes the page down.
    expect(judge([LOADING, FAILED, EMPTY], { live: full, loading: picture(10), "request-error": blank, "sample-empty": picture(10) }).missing).toEqual({
      loading: "empty",
      "request-error": "blank",
    });
    // It never stops loading.
    expect(judge([LOADING, FAILED], { live: full, loading: picture(10), "request-error": picture(10) }).missing).toEqual({ "request-error": "loading" });
    expect(judge([LOADING], { live: full, loading: full }).missing).toEqual({ loading: "normal" });
  });

  it("doesn't judge by a page whose own backend is down", () => {
    const down = { failed: ["/api/customers"], used: [], ok: 0 };
    expect(judge([LOADING, FAILED], { live: picture(10), loading: picture(20), "request-error": picture(10) }, down)).toMatchObject({
      dropped: [],
      missing: {},
    });
  });

  it("claims nothing about data an app loads on its own server", () => {
    const none = { failed: [], used: [], ok: 0 };
    expect(judge([LOADING, FAILED], { live: full, loading: full, "request-error": full }, none, true)).toMatchObject({
      dropped: ["loading", "request-error"],
      missing: {},
    });
  });

  it("lists a guess only when the page looks different for it", () => {
    const pics = {
      live: full,
      "request-error": picture(20),
      "not-found": picture(20),
      "no-access": picture(40),
      "sample-is-paid": full,
      "sample-is-late": picture(70),
    };
    const states = [FAILED, held("not-found", "not-found"), held("no-access", "no-access"), sample("sample-is-paid"), sample("sample-is-late")];
    expect(judge(states, pics).dropped).toEqual(["not-found", "sample-is-paid"]);
  });

  it("keeps a long list that runs off the page, not one on a page with no list", () => {
    const lots = sample("sample-lots");
    expect(judge([EMPTY, lots], { live: full, "sample-lots": full, "sample-empty": picture(10) }).dropped).toEqual([]);
    expect(judge([EMPTY, lots], { live: full, "sample-lots": full, "sample-empty": full }).dropped).toEqual(["sample-empty", "sample-lots"]);
  });

  it("goes by the pictures alone when nobody saw the page's requests", () => {
    const pics = new Map([
      ["live", full],
      ["loading", full],
      ["request-error", blank],
    ]);
    const r = judgeLooks([LIVE, LOADING, FAILED], pics, undefined, false);
    expect([...r.dropped]).toEqual(["loading"]);
    expect([...r.missing]).toEqual([["request-error", "blank"]]);
  });

  it("isn't sure until every picture is there", () => {
    expect(judge([LOADING], { live: full }).pending).toBe(true);
    expect(judge([LOADING], { live: full, loading: full }).pending).toBe(false);
  });

  let dir = "";
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));
  it("finds the refusals the app's code tells apart", async () => {
    dir = mkdtempSync(path.join(tmpdir(), "inspa-looks-"));
    mkdirSync(path.join(dir, "src"));
    mkdirSync(path.join(dir, "node_modules"));
    writeFileSync(path.join(dir, "node_modules/x.js"), "if (r.status === 403) no();");
    writeFileSync(path.join(dir, "src/a.tsx"), "if (error.status === 404) return <NotFound />; const price = 403;");
    expect(await statusesHandled(dir)).toEqual(["not-found"]);
  });
});
