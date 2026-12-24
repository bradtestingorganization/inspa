import { describe, expect, it } from "vitest";
import { DEFAULT_PORT, parseArgs, UsageError } from "./args.js";
import { parseLocalUrl } from "./devserver.js";

describe("parseArgs", () => {
  it("has sensible defaults", () => {
    expect(parseArgs([])).toEqual({ help: false, version: false, port: DEFAULT_PORT, open: true });
  });

  it("parses --url, --port, --no-open in both forms", () => {
    expect(parseArgs(["--url", "http://localhost:5173", "--port", "5000", "--no-open"])).toMatchObject({
      url: "http://localhost:5173",
      port: 5000,
      open: false,
    });
    expect(parseArgs(["--url=http://127.0.0.1:3000/", "-p", "0"])).toMatchObject({ url: "http://127.0.0.1:3000/", port: 0 });
  });

  it("parses the init subcommand only as the first argument", () => {
    expect(parseArgs(["init"])).toMatchObject({ command: "init" });
    expect(parseArgs(["init", "--help"])).toMatchObject({ command: "init", help: true });
    expect(parseArgs([]).command).toBeUndefined();
    expect(() => parseArgs(["--no-open", "init"])).toThrow(/Unexpected argument: init/);
  });

  it("rejects bad values and unknown options", () => {
    expect(() => parseArgs(["--port", "abc"])).toThrow(UsageError);
    expect(() => parseArgs(["--port"])).toThrow(/needs a value/);
    expect(() => parseArgs(["--url", "localhost"])).toThrow(/full URL/);
    expect(() => parseArgs(["--nope"])).toThrow(/Unknown option: --nope/);
    expect(() => parseArgs(["stray"])).toThrow(/Unexpected argument/);
  });

  it("parses `mcp` and its --root (#587)", () => {
    expect(parseArgs(["mcp"]).command).toBe("mcp");
    expect(parseArgs(["mcp", "--root", "app"])).toMatchObject({ command: "mcp", root: "app" });
    expect(parseArgs(["mcp", "--root=app"]).root).toBe("app");
    expect(parseArgs(["mcp", "--tools", "screenshot, get_styles"]).tools).toEqual(["screenshot", "get_styles"]);
    expect(() => parseArgs(["--tools", "screenshot"])).toThrow(/only applies to `inspa mcp`/);
    expect(() => parseArgs(["--root", "app"])).toThrow(/only applies to `inspa mcp`/);
  });
});

describe("parseLocalUrl", () => {
  it("reads Vite's banner, with or without ANSI colors", () => {
    expect(parseLocalUrl("  ➜  Local:   http://localhost:5173/\n  ➜  Network: use --host")).toBe("http://localhost:5173/");
    expect(parseLocalUrl("  \u001b[32m➜\u001b[39m  \u001b[1mLocal\u001b[22m:   \u001b[36mhttp://localhost:\u001b[1m5174\u001b[22m/\u001b[39m\n")).toBe(
      "http://localhost:5174/",
    );
    expect(parseLocalUrl("VITE ready")).toBeUndefined();
  });
});

describe("--keep-headers (#1448)", () => {
  it("turns off the proxy's framing-header changes, and only applies to the proxy", () => {
    expect(parseArgs(["--keep-headers"]).keepHeaders).toBe(true);
    expect(parseArgs([]).keepHeaders).toBeUndefined();
    expect(() => parseArgs(["--keep-headers", "--no-proxy"])).toThrow(UsageError);
    expect(() => parseArgs(["doctor", "--keep-headers"])).toThrow(UsageError);
  });
});
