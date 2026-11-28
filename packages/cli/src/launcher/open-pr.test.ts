// `inspa open <pr url>` (#1670): which addresses it takes, and the launcher page it opens.
import { describe, expect, it } from "vitest";
import { OPEN_HELP, parseOpenArgs, parsePullUrl, printable, pullPage, runOpen } from "./open-pr.js";

describe("parsePullUrl", () => {
  it("takes a GitHub pull request address, and its tabs", () => {
    expect(parsePullUrl("https://github.com/acme/site/pull/12")).toEqual({ owner: "acme", repo: "site", pr: 12 });
    expect(parsePullUrl("https://github.com/acme/site.js/pull/7/files")).toEqual({ owner: "acme", repo: "site.js", pr: 7 });
    expect(parsePullUrl(" https://github.com/acme/site/pull/3/ ")).toEqual({ owner: "acme", repo: "site", pr: 3 });
  });

  it.each([
    "http://github.com/acme/site/pull/12",
    "https://gitlab.com/acme/site/pull/12",
    "https://github.com.evil.example/acme/site/pull/12",
    `https://${["user", "pass"].join(":")}@github.com/acme/site/pull/12`,
    "https://github.com/acme/site/issues/12",
    "https://github.com/acme/site/pull/0",
    "https://github.com/acme/site/pull/12abc",
    "https://github.com/../site/pull/12",
    "https://github.com/acme/site/pull/12/../../x",
    "inspa://open?v=1",
    "not a url",
  ])("refuses %s in words", (raw) => {
    expect(() => parsePullUrl(raw)).toThrow(/is not a GitHub pull request address/);
  });
  // #1744: as the launcher, the desktop app and Cloud do, a repository name starting with "-" or "." is refused up front,
  // with a message that names it (the address itself is well formed).
  it.each([
    ["https://github.com/acme/-site/pull/2", "-site", "-"],
    ["https://github.com/acme/--upload-pack=x/pull/2/files", "--upload-pack=x", "-"],
    ["https://github.com/acme/.github/pull/2", ".github", "."],
    ["https://github.com/acme/.git/pull/12", ".git", "."],
  ])("refuses %s: a repository name starting with - or .", (raw, name, first) => {
    expect(() => parsePullUrl(raw)).toThrow(`names the repository "${name}", which starts with "${first}": Inspa does not open a repository whose name starts with "-" or "."`);
  });

  it("still takes a name with - or . after its first character", () => {
    expect(parsePullUrl("https://github.com/acme/my-site.v2/pull/5")).toEqual({ owner: "acme", repo: "my-site.v2", pr: 5 });
    expect(parsePullUrl("https://github.com/acme/s-/pull/5")).toEqual({ owner: "acme", repo: "s-", pr: 5 });
  });
});

describe("pullPage", () => {
  it("is the launcher's page with the pull request in its address", () => {
    expect(pullPage("http://127.0.0.1:51234/", { owner: "acme", repo: "site", pr: 12 })).toBe("http://127.0.0.1:51234/?pull=1&owner=acme&repo=site&pr=12");
  });
});

describe("runOpen", () => {
  const io = () => {
    const out: string[] = [];
    const err: string[] = [];
    return { io: { out: (s: string) => void out.push(s), err: (s: string) => void err.push(s) }, out, err };
  };

  it("refuses a missing or wrong address without starting anything", async () => {
    const a = io();
    expect(await runOpen([], a.io)).toBe(1);
    expect(a.err.join("")).toMatch(/needs one pull request address/);
    const b = io();
    expect(await runOpen(["https://example.com/x"], b.io)).toBe(1);
    expect(b.err.join("")).toMatch(/not a GitHub pull request address/);
    const c = io();
    expect(await runOpen(["https://github.com/acme/-site/pull/2"], c.io)).toBe(1);
    expect(c.err.join("")).toMatch(/names the repository "-site", which starts with "-"/);
    expect(c.out.join("")).toBe("");
  });

  it("starts the launcher and opens the browser on the pull request", async () => {
    const a = io();
    const opened: string[] = [];
    const code = await runOpen(["https://github.com/acme/site/pull/12", "--port", "0"], a.io, {
      openBrowser: (url) => void opened.push(url),
      onStart: (launcher) => void launcher.close(),
    });
    expect(code).toBe(0);
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?pull=1&owner=acme&repo=site&pr=12$/);
    expect(a.out.join("")).toContain("Opening acme/site pull request #12");
  });
});

describe("what inspa open prints back (QA of #1678)", () => {
  const io = () => {
    const out: string[] = [];
    const err: string[] = [];
    return { io: { out: (s: string) => void out.push(s), err: (s: string) => void err.push(s) }, out, err };
  };
  const ESC = String.fromCharCode(27);
  const hostile = [`${ESC}[31mred${ESC}[0m`, `a${String.fromCharCode(7)}b`, `x${String.fromCharCode(0x202e)}y`, `one\r\ntwo`, `z${String.fromCharCode(0x9b)}2J`];

  it.each(hostile)("a refused argument is echoed without control or invisible characters (%#)", async (arg) => {
    const a = io();
    expect(await runOpen([arg], a.io)).toBe(1);
    const said = a.err.join("");
    expect(said).toMatch(/is not a GitHub pull request address/);
    // The message's own line breaks are the only control characters left.
    expect(said.replace(/\n/g, "")).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
    expect(printable(arg)).not.toBe(arg);
  });

  it("an unknown option and a second argument are echoed the same way", async () => {
    const a = io();
    expect(await runOpen([`--x${ESC}[2J`], a.io)).toBe(1);
    expect(a.err.join("")).toContain("Unknown option: --x[2J");
    const b = io();
    expect(await runOpen(["https://github.com/acme/site/pull/12", `more${ESC}[1m`], b.io)).toBe(1);
    expect(b.err.join("")).toContain("Unexpected argument: more[1m");
  });

  it.each([
    [["https://github.com/acme/site/pull/12", "--port"], /--port needs a number from 0 to 65535\n/],
    [["https://github.com/acme/site/pull/12", "--port", "--no-open"], /--port needs a number from 0 to 65535\n/],
    [["https://github.com/acme/site/pull/12", "--port", "70000"], /--port needs a number from 0 to 65535 \(got "70000"\)/],
    [["https://github.com/acme/site/pull/12", "--port=abc"], /--port needs a number from 0 to 65535 \(got "abc"\)/],
    [["https://github.com/acme/site/pull/12", "-p", "1.5"], /--port needs a number from 0 to 65535 \(got "1\.5"\)/],
  ] as const)("a bad or missing port is answered with this command's own help: %j", async (argv, message) => {
    const a = io();
    expect(await runOpen([...argv], a.io)).toBe(1);
    const said = a.err.join("");
    expect(said).toMatch(message);
    expect(said).toContain(OPEN_HELP);
    expect(said).not.toMatch(/inspa desktop \[/);
  });

  it("a port given as --port=0 or -p 0 is passed on, and the option after it is still read", () => {
    expect(parseOpenArgs(["u", "--port=0", "--no-open"]).desktopArgs).toEqual(["--port", "0", "--no-open"]);
    expect(parseOpenArgs(["-p", "5173", "u"])).toMatchObject({ url: "u", desktopArgs: ["--port", "5173"] });
  });
});
