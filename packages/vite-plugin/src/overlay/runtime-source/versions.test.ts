// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { hashSource } from "./hash.js";
import { installCapture } from "./react19/capture.js";
import { createSourceVersions, GRACE_MS, revsOf, setSourceVersions, WATCH_MS } from "./versions.js";

type Win = Window & Record<string, unknown>;
const makeWindow = (meta: Record<string, unknown> | null = { sourceRev: "/__inspa/rev" }): Win => {
  const win = { setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms) } as unknown as Win;
  if (meta) win.__INSPA__ = meta;
  return win;
};
const turn = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

/** A proxy: answers `/__inspa/rev?f=...` from `disk`, and keeps the URLs it was asked. */
function proxy(disk: Record<string, string>) {
  const asked: string[] = [];
  let fail = false;
  const fetch = async (url: string) => {
    asked.push(url);
    if (fail) throw new Error("offline");
    const revs: Record<string, string | null> = {};
    for (const file of new URLSearchParams(url.split("?")[1]).getAll("f")) revs[file] = file in disk ? hashSource(disk[file]!) : null;
    return { ok: true, json: async () => ({ revs }) };
  };
  return { fetch, asked, failing: (on: boolean) => void (fail = on) };
}

afterEach(() => vi.useRealTimers());

describe("hashSource", () => {
  it("is the same for the same text, whatever the byte order mark and line ends", () => {
    const text = "const a = 1;\nexport const b = <p>é ✓</p>;\n";
    expect(hashSource(text)).toMatch(/^[0-9a-f]{16}$/);
    expect(hashSource(`\ufeff${text}`)).toBe(hashSource(text));
    expect(hashSource(text.replace(/\n/g, "\r\n"))).toBe(hashSource(text));
    expect(hashSource(`${text} `)).not.toBe(hashSource(text));
    expect(hashSource(text.replace("1", "2"))).not.toBe(hashSource(text));
    // Two lines swapped: same characters, another text.
    expect(hashSource("<Tile a />\n<Tile b />\n")).not.toBe(hashSource("<Tile b />\n<Tile a />\n"));
    expect(hashSource("")).toBe("811c9dc501000193");
  });
});

describe("the page's source versions", () => {
  it("asks once for every file first read in a turn, and has no answer until the proxy's is in", async () => {
    const { fetch, asked } = proxy({ "src/A.tsx": "a", "src/B.tsx": "b" });
    const versions = createSourceVersions(makeWindow(), { fetch });
    const told = vi.fn();
    versions.onUpdate(told);
    expect(versions.available).toBe(true);
    expect(versions.current("src/A.tsx")).toBeUndefined();
    expect(versions.current("src/B.tsx")).toBeUndefined();
    expect(versions.current("src/gone.tsx")).toBeUndefined();
    await turn();
    expect(asked).toEqual(["/__inspa/rev?f=src%2FA.tsx&f=src%2FB.tsx&f=src%2Fgone.tsx"]);
    expect(told).toHaveBeenCalledTimes(1);
    expect(versions.current("src/A.tsx")).toBe(hashSource("a"));
    expect(versions.current("src/B.tsx")).toBe(hashSource("b"));
    expect(versions.current("src/gone.tsx")).toBeNull(); // the proxy cannot read it
    await turn();
    expect(asked).toHaveLength(1);
  });

  it("invalidate() takes every answer away at once and asks again", async () => {
    const disk = { "src/A.tsx": "a", "src/B.tsx": "b" };
    const { fetch, asked } = proxy(disk);
    const versions = createSourceVersions(makeWindow(), { fetch });
    versions.current("src/A.tsx");
    versions.current("src/B.tsx");
    await turn();
    const told = vi.fn(() => {
      // What a listener sees inside invalidate(): nothing is known.
      if (told.mock.calls.length === 1) expect(versions.current("src/A.tsx")).toBeUndefined();
    });
    versions.onUpdate(told);
    disk["src/A.tsx"] = "a, edited";
    versions.invalidate();
    expect(told).toHaveBeenCalledTimes(1);
    expect(versions.current("src/A.tsx")).toBeUndefined();
    expect(versions.current("src/B.tsx")).toBeUndefined();
    await turn();
    expect(asked).toHaveLength(2);
    expect(told).toHaveBeenCalledTimes(2);
    expect(versions.current("src/A.tsx")).toBe(hashSource("a, edited"));
    expect(versions.current("src/B.tsx")).toBe(hashSource("b"));
  });

  it("validSince is the hot-update count at which a file's text last changed; the capture's refreshes drive it", async () => {
    const disk = { "src/A.tsx": "a", "src/B.tsx": "b" };
    const { fetch } = proxy(disk);
    const win = makeWindow();
    const capture = installCapture(win);
    const versions = createSourceVersions(win, { fetch });
    versions.current("src/A.tsx");
    versions.current("src/B.tsx");
    await turn();
    expect([versions.clock(), versions.validSince("src/A.tsx"), versions.validSince("src/B.tsx")]).toEqual([0, 0, 0]);

    // A hot update, as react-refresh makes one: every renderer is asked to schedule the refresh.
    const renderer = { scheduleRefresh: vi.fn() };
    (win.__REACT_DEVTOOLS_GLOBAL_HOOK__ as { inject(r: unknown): number }).inject(renderer);
    disk["src/A.tsx"] = "a, moved";
    renderer.scheduleRefresh("root", "update");
    expect(capture.refreshes).toBe(1);
    expect(versions.current("src/A.tsx")).toBeUndefined(); // already, inside the same call
    await turn();
    expect([versions.clock(), versions.validSince("src/A.tsx"), versions.validSince("src/B.tsx")]).toEqual([1, 1, 0]);
    // A file first asked about after two updates: nothing made before is known to be of its text.
    await new Promise((resolve) => setTimeout(resolve, 5));
    renderer.scheduleRefresh("root", "update");
    await turn();
    expect(versions.validSince("src/A.tsx")).toBe(1);
    versions.current("src/C.tsx");
    expect(versions.validSince("src/C.tsx")).toBe(2);
  });

  it("several roots refreshed by one update count as one; the renderer's own scheduleRefresh still runs", async () => {
    const win = makeWindow();
    const capture = installCapture(win);
    const heard = vi.fn();
    capture.onRefresh(heard);
    const original = vi.fn(() => "scheduled");
    const renderer = { scheduleRefresh: original };
    (win.__REACT_DEVTOOLS_GLOBAL_HOOK__ as { inject(r: unknown): number }).inject(renderer);
    expect(renderer.scheduleRefresh("root 1", "update")).toBe("scheduled");
    renderer.scheduleRefresh("root 2", "update");
    expect(original).toHaveBeenCalledTimes(2);
    expect(original).toHaveBeenLastCalledWith("root 2", "update");
    expect(heard).toHaveBeenCalledTimes(1);
    expect(capture.refreshes).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    renderer.scheduleRefresh("root 1", "update");
    expect(capture.refreshes).toBe(2);
  });

  it("no answer means no version: a failing proxy leaves every file unknown, and is asked again", async () => {
    vi.useFakeTimers();
    const { fetch, asked, failing } = proxy({ "src/A.tsx": "a" });
    const versions = createSourceVersions(makeWindow(), { fetch });
    failing(true);
    versions.current("src/A.tsx");
    await vi.advanceTimersByTimeAsync(1);
    expect(versions.current("src/A.tsx")).toBeUndefined();
    expect(versions.available).toBe(true); // not "unchecked": unknown
    failing(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(asked.length).toBeGreaterThanOrEqual(2);
    expect(versions.current("src/A.tsx")).toBe(hashSource("a"));
  });

  it("a hot update while the proxy is answering: the answer is not used, the file is asked again", async () => {
    const disk = { "src/A.tsx": "a" };
    let release: () => void = () => {};
    const asked: string[] = [];
    const fetch = async (url: string) => {
      asked.push(url);
      const revs = { "src/A.tsx": hashSource(disk["src/A.tsx"]) };
      if (asked.length === 1) await new Promise<void>((resolve) => (release = resolve));
      return { ok: true, json: async () => ({ revs }) };
    };
    const versions = createSourceVersions(makeWindow(), { fetch });
    versions.current("src/A.tsx");
    await turn();
    disk["src/A.tsx"] = "a, edited";
    versions.invalidate();
    release();
    await turn();
    await turn();
    expect(asked).toHaveLength(2);
    expect(versions.current("src/A.tsx")).toBe(hashSource("a, edited"));
  });

  it("a page the proxy did not serve has no service: nothing is asked, and revsOf has nothing to say", async () => {
    const { fetch, asked } = proxy({});
    const win = makeWindow(null);
    const versions = createSourceVersions(win, { fetch });
    expect(versions.available).toBe(false);
    setSourceVersions(win, versions);
    expect(revsOf(win, ["src/A.tsx"])).toBeUndefined();
    await turn();
    expect(asked).toEqual([]);
    setSourceVersions(win, null);
  });

  it("revsOf gives the known hash of each named file, and leaves out the ones it does not know", async () => {
    const { fetch } = proxy({ "src/A.tsx": "a" });
    const win = makeWindow();
    const versions = createSourceVersions(win, { fetch });
    setSourceVersions(win, versions);
    expect(revsOf(win, ["src/A.tsx", undefined])).toBeUndefined(); // asking
    await turn();
    expect(revsOf(win, ["src/A.tsx", "src/gone.tsx", undefined])).toEqual({ "src/A.tsx": hashSource("a") });
    setSourceVersions(win, null);
  });
});

describe("a file that changes with no hot update (#1530, QA on PR #1629: a build error, then the fix, on Next)", () => {
  /** A page whose files are known, and whose dev server sends no hot update. */
  async function settled(disk: Record<string, string>) {
    vi.useFakeTimers();
    const { fetch, asked } = proxy(disk);
    const win = makeWindow();
    const capture = installCapture(win);
    const versions = createSourceVersions(win, { fetch });
    const told = vi.fn();
    versions.onUpdate(told);
    for (const file of Object.keys(disk)) versions.current(file);
    await vi.advanceTimersByTimeAsync(1);
    told.mockClear();
    return { versions, asked, told, win, capture };
  }
  const refresh = (win: Win) => {
    const renderer = { scheduleRefresh: vi.fn() };
    (win.__REACT_DEVTOOLS_GLOBAL_HOOK__ as { inject(r: unknown): number }).inject(renderer);
    renderer.scheduleRefresh("root", "update");
  };

  it("the old answer is taken away within a watch round, and after the grace the new text is the answer: what the page shows is out of date", async () => {
    const disk = { "src/A.tsx": "a", "src/B.tsx": "b" };
    const { versions, told } = await settled(disk);
    expect(versions.current("src/A.tsx")).toBe(hashSource("a"));
    disk["src/A.tsx"] = "// moved\na";
    await vi.advanceTimersByTimeAsync(WATCH_MS + 1);
    // No location from A while the dev server may still send its hot update; B is not in question.
    expect(versions.current("src/A.tsx")).toBeUndefined();
    expect(versions.current("src/B.tsx")).toBe(hashSource("b"));
    expect(told).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(GRACE_MS);
    // None came: A's answer is its new text, so every element made from the old one is stale.
    expect(versions.current("src/A.tsx")).toBe(hashSource("// moved\na"));
    expect(versions.validSince("src/A.tsx")).toBe(1); // only what a hot update makes from now on is of this text
    expect(versions.validSince("src/B.tsx")).toBe(0);
  });

  it("QA's case: 20 s after a change with no hot update, the old answer is not in use", async () => {
    const disk = { "src/A.tsx": "a" };
    const { versions } = await settled(disk);
    disk["src/A.tsx"] = "// moved\na";
    await vi.advanceTimersByTimeAsync(20_000);
    expect(versions.current("src/A.tsx")).not.toBe(hashSource("a"));
  });

  it("a hot update within the grace takes over: the file is asked again and nothing is held", async () => {
    const disk = { "src/A.tsx": "a" };
    const { versions, win } = await settled(disk);
    disk["src/A.tsx"] = "a2";
    await vi.advanceTimersByTimeAsync(WATCH_MS + 1);
    expect(versions.current("src/A.tsx")).toBeUndefined();
    refresh(win);
    await vi.advanceTimersByTimeAsync(1);
    expect(versions.current("src/A.tsx")).toBe(hashSource("a2"));
    expect(versions.validSince("src/A.tsx")).toBe(1);
    await vi.advanceTimersByTimeAsync(GRACE_MS * 2);
    expect(versions.current("src/A.tsx")).toBe(hashSource("a2"));
    expect(versions.validSince("src/A.tsx")).toBe(1);
  });

  it("an undo within the grace gives the old answer back; the same text never asked twice is never out of date", async () => {
    const disk = { "src/A.tsx": "a" };
    const { versions } = await settled(disk);
    disk["src/A.tsx"] = "a2";
    await vi.advanceTimersByTimeAsync(WATCH_MS + 1);
    expect(versions.current("src/A.tsx")).toBeUndefined();
    disk["src/A.tsx"] = "a";
    await vi.advanceTimersByTimeAsync(WATCH_MS + 1);
    expect(versions.current("src/A.tsx")).toBe(hashSource("a"));
    await vi.advanceTimersByTimeAsync(GRACE_MS * 2);
    expect(versions.current("src/A.tsx")).toBe(hashSource("a"));
    expect(versions.validSince("src/A.tsx")).toBe(0);
  });

  it("one request a round for the known files, none while the page is hidden, one at once when the window gets focus", async () => {
    const disk = { "src/A.tsx": "a", "src/B.tsx": "b" };
    vi.useFakeTimers();
    const { fetch, asked } = proxy(disk);
    const listeners = new Map<string, () => void>();
    const doc = { hidden: false, addEventListener: (type: string, fn: () => void) => listeners.set(`doc:${type}`, fn) };
    const win = Object.assign(makeWindow(), { document: doc, addEventListener: (type: string, fn: () => void) => listeners.set(type, fn) });
    const versions = createSourceVersions(win, { fetch });
    versions.current("src/A.tsx");
    versions.current("src/B.tsx");
    await vi.advanceTimersByTimeAsync(1);
    expect(asked).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(WATCH_MS * 3);
    expect(asked).toHaveLength(4);
    expect(asked.at(-1)).toBe("/__inspa/rev?f=src%2FA.tsx&f=src%2FB.tsx");
    doc.hidden = true;
    await vi.advanceTimersByTimeAsync(WATCH_MS * 3);
    expect(asked).toHaveLength(4);
    doc.hidden = false;
    disk["src/B.tsx"] = "b2";
    listeners.get("focus")!();
    await vi.advanceTimersByTimeAsync(1);
    expect(asked).toHaveLength(5);
    expect(versions.current("src/B.tsx")).toBeUndefined();
  });

  it("a proxy that does not answer a round changes nothing", async () => {
    const disk = { "src/A.tsx": "a" };
    vi.useFakeTimers();
    const { fetch, failing } = proxy(disk);
    const versions = createSourceVersions(makeWindow(), { fetch });
    versions.current("src/A.tsx");
    await vi.advanceTimersByTimeAsync(1);
    failing(true);
    await vi.advanceTimersByTimeAsync(WATCH_MS * 3);
    expect(versions.current("src/A.tsx")).toBe(hashSource("a"));
  });
});
