import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LIFELINE_IMPORT } from "./owned.js";
import { cliCommand, createLauncherReach, isLauncher, launcherUrlOf, readLauncherInfo, startLauncherChild, writeLauncherInfo, type StartedLauncher } from "./reach.js";
import { startLauncherServer, type LauncherServer } from "./server.js";

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inspa-reach-"));
  file = join(dir, "cfg", "launcher.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function fakeStarted(url: string): StartedLauncher & { stopped: number; exit(): void } {
  let exit = () => {};
  const exited = new Promise<void>((ok) => (exit = ok));
  const s = {
    url,
    exited,
    stopped: 0,
    stop() {
      s.stopped++;
      exit();
    },
    exit: () => exit(),
  };
  return s;
}

describe("the launcher record", () => {
  it("is written, read back and removed only while it is this launcher's", () => {
    const drop = writeLauncherInfo(file, { url: "http://127.0.0.1:51234/", pid: 4242, version: "0.2.0" });
    expect(readLauncherInfo(file)).toEqual({ url: "http://127.0.0.1:51234/", pid: 4242, version: "0.2.0" });
    // A newer launcher took the record over: the older one's stop leaves it.
    writeLauncherInfo(file, { url: "http://127.0.0.1:51235/", pid: 4343, version: "0.2.0" });
    drop();
    expect(readLauncherInfo(file)?.pid).toBe(4343);
    writeLauncherInfo(file, { url: "http://127.0.0.1:51234/", pid: 4242, version: "0.2.0" });
    drop();
    expect(existsSync(file)).toBe(false);
  });

  it("takes only a loopback http address", () => {
    expect(launcherUrlOf("http://localhost:4000/x?y=1")).toBe("http://localhost:4000/");
    for (const bad of ["https://127.0.0.1:4000/", "http://evil.example:4000/", "http://127.0.0.1/", `http://${"u"}:${"p"}@127.0.0.1:4000/`, "javascript:alert(1)", 42]) expect(launcherUrlOf(bad)).toBeNull();
    writeFileSync(join(dir, "bad.json"), JSON.stringify({ url: "http://evil.example:80/", pid: 1 }));
    expect(readLauncherInfo(join(dir, "bad.json"))).toBeNull();
    writeFileSync(join(dir, "junk.json"), "{nope");
    expect(readLauncherInfo(join(dir, "junk.json"))).toBeNull();
    expect(readLauncherInfo(join(dir, "missing.json"))).toBeNull();
  });
});

describe("createLauncherReach", () => {
  it("uses a recorded launcher that answers", async () => {
    writeLauncherInfo(file, { url: "http://127.0.0.1:51234/", pid: 4242, version: "0.2.0" });
    let starts = 0;
    const reach = createLauncherReach({ infoFile: file, isLauncher: async () => true, start: async () => (starts++, fakeStarted("http://127.0.0.1:1/")) });
    expect(await reach.url()).toBe("http://127.0.0.1:51234/");
    expect(starts).toBe(0);
  });

  it("starts one (once, for calls at the same time) when none answers, reuses it, and stops it on close", async () => {
    writeLauncherInfo(file, { url: "http://127.0.0.1:51234/", pid: 4242, version: "0.2.0" });
    const started: ReturnType<typeof fakeStarted>[] = [];
    const reach = createLauncherReach({
      infoFile: file,
      isLauncher: async () => false,
      start: async () => {
        const s = fakeStarted(`http://127.0.0.1:${50000 + started.length}/`);
        started.push(s);
        return s;
      },
    });
    expect(await Promise.all([reach.url(), reach.url()])).toEqual(["http://127.0.0.1:50000/", "http://127.0.0.1:50000/"]);
    expect(await reach.url()).toBe("http://127.0.0.1:50000/");
    expect(started).toHaveLength(1);
    // It went away on its own: the next click starts another.
    started[0]!.exit();
    await started[0]!.exited;
    expect(await reach.url()).toBe("http://127.0.0.1:50001/");
    reach.close();
    expect(started[1]!.stopped).toBe(1);
    await expect(reach.url()).rejects.toThrow(/stopping/);
  });

  it("says why when the launcher cannot start", async () => {
    const reach = createLauncherReach({ infoFile: file, start: async () => Promise.reject(new Error("boom")) });
    await expect(reach.url()).rejects.toThrow("boom");
  });
});

describe("isLauncher", () => {
  let launcher: LauncherServer | undefined;
  afterEach(async () => launcher?.close());

  it("is true for a real launcher and false for nothing listening", async () => {
    launcher = await startLauncherServer({ port: 0, version: "test" });
    expect(await isLauncher(launcher.url)).toBe(true);
    const port = launcher.port;
    await launcher.close();
    launcher = undefined;
    expect(await isLauncher(`http://127.0.0.1:${port}/`, 500)).toBe(false);
  });
});

describe("startLauncherChild", () => {
  it("reads the child's JSON line, and stop ends it", async () => {
    // Stands in for `inspa desktop --json`: checks it was asked for that, prints the line and stays up.
    const script = join(dir, "fake-desktop.mjs");
    writeFileSync(
      script,
      `const a = process.argv.slice(2).join(" ");
if (a !== "desktop --port 0 --no-open --json") { console.error(a); process.exit(3); }
process.stdout.write(JSON.stringify({ url: "http://127.0.0.1:50999/", token: "t", pid: process.pid }) + "\\n");
setInterval(() => {}, 1000);
`,
    );
    const started = await startLauncherChild({ cli: { command: process.execPath, args: [script] }, timeoutMs: 15_000 });
    expect(started.url).toBe("http://127.0.0.1:50999/");
    started.stop();
    await started.exited;
  });

  it("runs a launcher that a launcher-opened session starts (the logo) with a lifeline of its own, which keeps it up", async () => {
    // The session's execArgv carries the launcher's lifeline. Passed on as it was, with stdin not a pipe from the
    // session, it stopped the new launcher at once; now the session holds the launcher's own pipe.
    const script = join(dir, "fake-desktop.mjs");
    writeFileSync(
      script,
      `process.stdout.write(JSON.stringify({ url: "http://127.0.0.1:50998/" }) + "\\n");
setInterval(() => {}, 1000);
`,
    );
    const cli = cliCommand(["--import", LIFELINE_IMPORT], script);
    expect(cli.args.filter((a) => a === LIFELINE_IMPORT)).toHaveLength(1);
    const started = await startLauncherChild({ cli, timeoutMs: 15_000 });
    let gone = false;
    void started.exited.then(() => (gone = true));
    await new Promise((r) => setTimeout(r, 2500));
    expect(gone).toBe(false);
    started.stop();
    await started.exited;
  }, 15_000);

  it("fails when the child stops before it says where it is", async () => {
    const script = join(dir, "dies.mjs");
    writeFileSync(script, "process.exit(2);\n");
    await expect(startLauncherChild({ cli: { command: process.execPath, args: [script] }, timeoutMs: 15_000 })).rejects.toThrow(/stopped as it started/);
  });
});
