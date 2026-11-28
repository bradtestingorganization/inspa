/**
 * The real project session under the launcher's lifeline (owned.ts), end to end: a launcher process (the built
 * session.ts, `createProjectSessions` with its default command) opens a plain Vite project, which the real CLI serves
 * through its proxy, worker threads and all. The session must stay up while the launcher does, and stop once the
 * launcher is killed outright. It used to stop itself about a second after it opened: the lifeline ran again inside
 * the proxy's worker threads, where stdin ends at once.
 *
 * Needs the built CLI (`npm run build -w inspa`): the session runs bin/inspa.js, which loads dist/.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const dist = fileURLToPath(new URL("../../dist/launcher/session.js", import.meta.url));
const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-lifeline-")));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
const strays: number[] = [];
let devServer: Server | undefined;

function kill(pid: number): void {
  try {
    if (process.platform === "win32") spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    else process.kill(pid, "SIGKILL");
  } catch {
    /* gone, as it should be */
  }
}
afterEach(() => {
  for (const pid of strays.splice(0)) kill(pid);
  devServer?.close();
  devServer = undefined;
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function until(check: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) return false;
    await sleep(100);
  }
  return true;
}
async function answers(url: string): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
}

/** A stand-in dev server: a page with a module script, as Vite serves it. */
async function startDevServer(): Promise<string> {
  devServer = createServer((_req, res) => {
    res.setHeader("content-type", "text/html");
    res.end('<!doctype html><html><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>');
  });
  await new Promise<void>((ok) => devServer!.listen(0, "127.0.0.1", ok));
  const { port } = devServer.address() as { port: number };
  return `http://127.0.0.1:${port}`;
}

/** A plain React (Vite) project with no Inspa plugin, so the CLI serves it through its proxy. */
function plainViteProject(): string {
  const dir = path.join(tmp, "plain-vite");
  mkdirSync(path.join(dir, "src"), { recursive: true });
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "plain-vite", private: true, type: "module", scripts: { dev: "vite" } }));
  writeFileSync(path.join(dir, "vite.config.js"), 'import { defineConfig } from "vite";\nexport default defineConfig({});\n');
  writeFileSync(path.join(dir, "index.html"), '<!doctype html><div id="root"></div><script type="module" src="/src/main.jsx"></script>\n');
  writeFileSync(path.join(dir, "src", "main.jsx"), 'document.getElementById("root").textContent = "hello";\n');
  return dir;
}

/** The launcher: opens `root` at `url` with the real session command and prints `{pid, editorUrl}`, then stays up. */
function startLauncher(root: string, url: string): Promise<{ launcher: ChildProcess; pid: number; editorUrl: string }> {
  const code = `const { createProjectSessions } = await import(${JSON.stringify(pathToFileURL(dist).href)});
const s = createProjectSessions();
try {
  const session = await s.open(${JSON.stringify(root)}, ${JSON.stringify(url)});
  process.stdout.write(JSON.stringify({ pid: session.pid, editorUrl: session.editorUrl }) + "\\n");
} catch (e) {
  process.stdout.write(JSON.stringify({ error: e.message }) + "\\n");
}
setInterval(() => {}, 1000);`;
  const launcher = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
  strays.push(launcher.pid!);
  return new Promise((ok, fail) => {
    let out = "";
    launcher.stdout!.on("data", (b: Buffer) => {
      out += b.toString();
      if (!out.includes("\n")) return;
      const said = JSON.parse(out.split("\n")[0]!) as { pid?: number; editorUrl?: string; error?: string };
      if (said.error || !said.pid || !said.editorUrl) return fail(new Error(said.error ?? out));
      strays.push(said.pid);
      ok({ launcher, pid: said.pid, editorUrl: said.editorUrl });
    });
    launcher.once("exit", (c) => fail(new Error(`the launcher exited (${c}): ${out}`)));
  });
}

describe.runIf(existsSync(dist))("a project the launcher opened (real CLI)", () => {
  it("stays up while the launcher runs, and stops when the launcher is killed", async () => {
    const url = await startDevServer();
    const { launcher, pid, editorUrl } = await startLauncher(plainViteProject(), url);
    // Well past the lifeline's 1 s checks and the proxy's worker threads starting.
    await sleep(4000);
    expect(alive(pid)).toBe(true);
    expect(await answers(editorUrl)).toBe(true);
    // Killed outright: no handler of the launcher's runs, only the kernel closing its end of the pipe.
    if (process.platform === "win32") spawn("taskkill", ["/pid", String(launcher.pid), "/F"], { stdio: "ignore", windowsHide: true });
    else process.kill(launcher.pid!, "SIGKILL");
    expect(await until(() => !alive(pid), 10_000)).toBe(true);
    expect(await answers(editorUrl)).toBe(false);
  }, 60_000);
});
