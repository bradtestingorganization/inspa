import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DRAFT_SHOT_VIEWPORT,
  DraftShotQueue,
  shotFileName,
  draftShotPath,
  linkDraftShots,
  staleShots,
  writeDraftShots,
  type DraftShotsResult,
} from "./draft-shots.js";
import type { ScreenshotRequest, Screenshotter } from "./handoff.js";
import { ScreenshotsUnavailableError } from "./screenshot-browser.js";
import { readIntent } from "./draft-intent.js";
import { draftTakes } from "./draft-takes.js";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A fake screenshotter that writes a PNG signature to each page file and records the requests. */
function fakeShooter(): Screenshotter & { calls: ScreenshotRequest[][] } {
  const calls: ScreenshotRequest[][] = [];
  const shoot = (async (requests: ScreenshotRequest[]) => {
    calls.push(requests);
    for (const r of requests) writeFileSync(r.pageFile, PNG);
    return requests.map((r) => r.pageFile);
  }) as Screenshotter & { calls: ScreenshotRequest[][] };
  shoot.calls = calls;
  return shoot;
}

let root: string;
const draft = (name: string) => path.join(root, "inspa", "drafts", name);
function writeTake(name: string, letter: string, at?: number): void {
  mkdirSync(draft(name), { recursive: true });
  const file = path.join(draft(name), `${letter}.tsx`);
  writeFileSync(file, `export default function ${letter}() { return null; }\n`);
  if (at !== undefined) utimesSync(file, at, at);
}
function writeShot(name: string, letter: string, at: number): void {
  const file = path.join(root, draftShotPath(name, letter));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, PNG);
  utimesSync(file, at, at);
}
const takeUrl = (letter: string) => (letter === "A" ? "http://localhost:5173/__inspa/proto/home" : `http://localhost:5173/take/${letter}`);

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-draft-shots-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("draftShotPath", () => {
  it("names a take's desktop and phone shots in the draft's shots/ folder", () => {
    expect(draftShotPath("home", "A")).toBe("inspa/drafts/home/shots/A.png");
    expect(draftShotPath("home", "B", "phone")).toBe("inspa/drafts/home/shots/B@phone.png");
    expect(shotFileName("C")).toBe("C.png");
  });

  it("refuses names and letters that could leave the folder", () => {
    expect(() => draftShotPath("../x", "A")).toThrow(/draft name/);
    expect(() => draftShotPath("home", "a")).toThrow(/take letter/);
    expect(() => draftShotPath("home", "../A")).toThrow(/take letter/);
  });
});

describe("staleShots", () => {
  it("lists takes with no shot, or a shot older than the take", () => {
    writeTake("home", "A", 1000);
    writeTake("home", "B", 2000);
    writeTake("home", "C", 3000);
    writeShot("home", "A", 1500); // fresh
    writeShot("home", "B", 1500); // older than B.tsx
    expect(draftTakes(root, "home")).toEqual(["A", "B", "C"]);
    expect(staleShots(root, "home")).toEqual(["B", "C"]);
    expect(staleShots(root, "home", ["A", "C", "D"])).toEqual(["C"]);
  });

  it("is empty for a draft that doesn't exist, and ignores non-take files", () => {
    expect(staleShots(root, "missing")).toEqual([]);
    mkdirSync(draft("home"), { recursive: true });
    writeFileSync(path.join(draft("home"), "intent.md"), "# x\n");
    writeFileSync(path.join(draft("home"), "Card.tsx"), "");
    expect(staleShots(root, "home")).toEqual([]);
  });
});

describe("writeDraftShots", () => {
  it("shoots each stale take, one at a time, at desktop width, into shots/<letter>.png", async () => {
    writeTake("home", "A", 1000);
    writeTake("home", "B", 1000);
    const shoot = fakeShooter();
    const result = await writeDraftShots({ root, name: "home", takeUrl, screenshot: shoot });
    expect(result).toEqual({ written: ["inspa/drafts/home/shots/A.png", "inspa/drafts/home/shots/B.png"] });
    expect(shoot.calls).toHaveLength(2);
    expect(shoot.calls.every((c) => c.length === 1)).toBe(true);
    expect(shoot.calls[0]![0]).toMatchObject({
      url: "http://localhost:5173/__inspa/proto/home",
      pageFile: path.join(root, "inspa/drafts/home/shots/A.png"),
      viewport: DRAFT_SHOT_VIEWPORT,
    });
    expect(readFileSync(path.join(root, "inspa/drafts/home/shots/A.png")).subarray(0, 8)).toEqual(PNG);
    expect(staleShots(root, "home")).toEqual([]);
  });

  it("never retakes a fresh shot", async () => {
    writeTake("home", "A", 1000);
    writeShot("home", "A", 2000);
    const shoot = fakeShooter();
    expect(await writeDraftShots({ root, name: "home", takeUrl, screenshot: shoot })).toEqual({ written: [] });
    expect(shoot.calls).toHaveLength(0);
  });

  it("skips a take that isn't served", async () => {
    writeTake("home", "A", 1000);
    writeTake("home", "B", 1000);
    const shoot = fakeShooter();
    const result = await writeDraftShots({ root, name: "home", takeUrl: (l) => (l === "A" ? takeUrl(l) : undefined), screenshot: shoot });
    expect(result.written).toEqual(["inspa/drafts/home/shots/A.png"]);
    expect(staleShots(root, "home")).toEqual(["B"]);
  });

  it("without a screenshot browser, resolves quietly and leaves the shots stale", async () => {
    writeTake("home", "A", 1000);
    const unavailable: Screenshotter = async () => {
      throw new ScreenshotsUnavailableError("No screenshot browser could be found");
    };
    const result = await writeDraftShots({ root, name: "home", takeUrl, screenshot: unavailable });
    expect(result).toEqual({ written: [], skipped: "No screenshot browser could be found" });
    expect(staleShots(root, "home")).toEqual(["A"]);
  });

  it("does not count a shot the screenshotter didn't write", async () => {
    writeTake("home", "A", 1000);
    const result = await writeDraftShots({ root, name: "home", takeUrl, screenshot: async () => [] });
    expect(result).toEqual({ written: [] });
  });

  it("reports a bad draft name as skipped instead of throwing", async () => {
    expect((await writeDraftShots({ root, name: "../x", takeUrl, screenshot: fakeShooter() })).skipped).toMatch(/draft name/);
  });
});

describe("DraftShotQueue", () => {
  it("returns at once and runs jobs one at a time, in order", async () => {
    writeTake("one", "A", 1000);
    writeTake("two", "A", 1000);
    let running = 0;
    let most = 0;
    const order: string[] = [];
    const inner = fakeShooter();
    const slow: Screenshotter = async (requests) => {
      running++;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, 5));
      order.push(requests[0]!.pageFile);
      const out = await inner(requests);
      running--;
      return out;
    };
    const results: Array<[string, DraftShotsResult]> = [];
    const queue = new DraftShotQueue((name, result) => results.push([name, result]));
    queue.enqueue({ root, name: "one", takeUrl, screenshot: slow });
    queue.enqueue({ root, name: "two", takeUrl, screenshot: slow });
    expect(inner.calls).toHaveLength(0); // nothing waited for
    await queue.idle();
    expect(most).toBe(1);
    expect(order.map((f) => path.relative(root, f))).toEqual([
      path.join("inspa/drafts/one/shots/A.png"),
      path.join("inspa/drafts/two/shots/A.png"),
    ]);
    expect(results.map(([n]) => n)).toEqual(["one", "two"]);
  });

  it("merges a second job for a draft that is still waiting", async () => {
    writeTake("home", "A", 1000);
    writeTake("home", "B", 1000);
    const shoot = fakeShooter();
    const results: DraftShotsResult[] = [];
    const queue = new DraftShotQueue((_n, r) => results.push(r));
    queue.enqueue({ root, name: "home", letters: ["A"], takeUrl, screenshot: shoot });
    queue.enqueue({ root, name: "home", letters: ["B"], takeUrl, screenshot: shoot });
    await queue.idle();
    expect(results).toEqual([{ written: ["inspa/drafts/home/shots/A.png", "inspa/drafts/home/shots/B.png"] }]);
  });

  it("keeps going after a failing job and a throwing callback", async () => {
    writeTake("home", "A", 1000);
    const queue = new DraftShotQueue(() => {
      throw new Error("log failed");
    });
    queue.enqueue({ root, name: "home", takeUrl, screenshot: async () => Promise.reject(new Error("boom")) });
    await queue.idle();
    const shoot = fakeShooter();
    queue.enqueue({ root, name: "home", takeUrl, screenshot: shoot });
    await queue.idle();
    expect(shoot.calls).toHaveLength(1);
  });

  it("a takeUrl that throws skips that job and never stops the jobs after it (#305 QA)", async () => {
    writeTake("one", "A", 1000);
    writeTake("two", "A", 1000);
    const results: Array<[string, DraftShotsResult]> = [];
    const queue = new DraftShotQueue((name, result) => results.push([name, result]));
    const shoot = fakeShooter();
    queue.enqueue({
      root,
      name: "one",
      takeUrl: () => {
        throw new Error("boom");
      },
      screenshot: shoot,
    });
    queue.enqueue({ root, name: "two", takeUrl, screenshot: shoot });
    await expect(queue.idle()).resolves.toBeUndefined();
    expect(results).toEqual([
      ["one", { written: [], skipped: "boom" }],
      ["two", { written: ["inspa/drafts/two/shots/A.png"] }],
    ]);
    expect(shoot.calls).toHaveLength(1);
  });
});

describe("intent.md shot links", () => {
  const INTENT = "---\ndraft: home\nstatus: draft\n---\n## Takes\nA  stat-first     # rejected\nB  big preview\n";
  const intent = () => readFileSync(path.join(draft("home"), "intent.md"), "utf8");

  it("writeDraftShots links each take line whose shot it wrote, and keeps the rest of the file", async () => {
    writeTake("home", "A", 1000);
    writeTake("home", "B", 1000);
    writeFileSync(path.join(draft("home"), "intent.md"), INTENT);
    const r = await writeDraftShots({ root, name: "home", letters: ["A"], takeUrl, screenshot: fakeShooter() });
    expect(r.written).toEqual(["inspa/drafts/home/shots/A.png"]);
    expect(intent()).toBe("---\ndraft: home\nstatus: draft\n---\n## Takes\nA  stat-first  [shot](shots/A.png)  # rejected\nB  big preview\n");
    expect(readIntent(root, "home")!.takes.map((t) => t.shot)).toEqual(["shots/A.png", undefined]);
  });

  it("links a shot that already existed, drops a link to one that's gone, and leaves a hand-pointed link", () => {
    writeTake("home", "A", 1000);
    writeTake("home", "B", 1000);
    writeTake("home", "C", 1000);
    writeShot("home", "A", 2000);
    writeFileSync(path.join(draft("home"), "intent.md"), "## Takes\nA  one\nB  two  [shot](shots/B.png)\nC  three  [shot](old/C.png)\nD  no file\n");
    expect(linkDraftShots(root, "home")).toEqual(["A", "B"]);
    expect(intent()).toBe("---\ndraft: home\n---\n## Takes\nA  one  [shot](shots/A.png)\nB  two\nC  three  [shot](old/C.png)\nD  no file\n");
    expect(linkDraftShots(root, "home")).toEqual([]);
  });

  it("gives a draft with no intent.md none, and a broken intent.md never fails the shots", async () => {
    writeTake("home", "A", 1000);
    const r = await writeDraftShots({ root, name: "home", takeUrl, screenshot: fakeShooter() });
    expect(r).toEqual({ written: ["inspa/drafts/home/shots/A.png"] });
    expect(readIntent(root, "home")).toBeUndefined();
    // intent.md is a folder here, so reading it throws: the shot is still reported written
    writeTake("home", "B", 1000);
    mkdirSync(path.join(draft("home"), "intent.md"));
    const r2 = await writeDraftShots({ root, name: "home", takeUrl, screenshot: fakeShooter() });
    expect(r2).toEqual({ written: ["inspa/drafts/home/shots/B.png"] });
  });

  it("links the shots a run wrote before a later shot failed", async () => {
    writeTake("home", "A", 1000);
    writeTake("home", "B", 1000);
    writeFileSync(path.join(draft("home"), "intent.md"), INTENT);
    const ok = fakeShooter();
    const shoot: Screenshotter = async (reqs) => {
      if (reqs[0]?.url.includes("/take/B")) throw new Error("page crashed");
      return ok(reqs);
    };
    const r = await writeDraftShots({ root, name: "home", takeUrl, screenshot: shoot });
    expect(r).toEqual({ written: ["inspa/drafts/home/shots/A.png"], skipped: "page crashed" });
    expect(intent()).toContain("A  stat-first  [shot](shots/A.png)  # rejected\nB  big preview\n");
  });
});

describe("intent.md shot links keep the notes on one column (#371 QA)", () => {
  // The master doc's own example (MODE-Drafts), its notes lined up on one column.
  const INTENT = [
    "---",
    "draft: home",
    "status: picked B",
    "---",
    "## Takes",
    'A  stat-first, two cards      # rejected: "too busy"',
    "B  big preview, one button    # picked, 3 votes to 1",
    "C  split layout               # rejected: weak on phone",
    "",
  ].join("\n");
  const intent = () => readFileSync(path.join(draft("home"), "intent.md"), "utf8");
  const noteCols = () =>
    intent()
      .split("\n")
      .filter((l) => /^[A-Z] /.test(l))
      .map((l) => l.indexOf(" # ") + 1);

  it("links all three takes with their notes on one column, and a dropped link keeps it", () => {
    for (const l of ["A", "B", "C"]) {
      writeTake("home", l, 1000);
      writeShot("home", l, 2000);
    }
    writeFileSync(path.join(draft("home"), "intent.md"), INTENT);
    expect(linkDraftShots(root, "home")).toEqual(["A", "B", "C"]);
    // The longest linked line is B's (47 characters): every note starts 2 past it.
    expect(noteCols()).toEqual([49, 49, 49]);
    expect(intent()).toContain(`${"A  stat-first, two cards  [shot](shots/A.png)".padEnd(49)}# rejected: "too busy"\n`);

    rmSync(path.join(draft("home"), "shots", "B.png"));
    expect(linkDraftShots(root, "home")).toEqual(["B"]);
    expect(noteCols()).toEqual([49, 49, 49]);
    expect(intent()).toContain(`${"B  big preview, one button".padEnd(49)}# picked, 3 votes to 1\n`);

    const before = intent();
    expect(linkDraftShots(root, "home")).toEqual([]);
    expect(intent()).toBe(before);
  });

  it("puts a redrawn line that fits the untouched lines' column back on it", () => {
    for (const l of ["A", "B", "C"]) writeTake("home", l, 1000);
    writeFileSync(path.join(draft("home"), "intent.md"), INTENT.replace("C  split layout               #", "C  split layout  [shot](shots/C.png)  #"));
    // C's shot is gone: its line drops the link and its note goes back to A's and B's column.
    expect(linkDraftShots(root, "home")).toEqual(["C"]);
    expect(intent()).toBe(INTENT);
  });
});
