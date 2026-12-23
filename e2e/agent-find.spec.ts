// Find or fetch the agent (#1390, ON-3). The desktop build ships without Claude Code (--omit=optional), so inspa
// runs the one the user already has. These specs never run a real agent: `claude` on PATH is a stub that records
// how it was started and exits, and "Get Claude Code" downloads from a local server.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, test } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa, type Inspa } from "./helpers";
import { demo } from "./inspa-process";

const REL = "src/components/StateMessage.tsx";
const LINE =
  readFileSync(join(designDir(demo), REL), "utf8")
    .split(/\r?\n/)
    .findIndex((l) => l.includes('className="state-message__title"')) + 1;
const SELECTION = { src: `${REL}:${LINE}:7`, component: "StateMessage", tag: "p" };

let app = "";
let tmp = "";
let inspa: Inspa | undefined;

test.describe.configure({ mode: "serial" });
test.skip(process.platform === "win32", "the stub agent is a POSIX shell script");

test.beforeAll(() => {
  app = makeDemoCopy(".e2e-agent-find-");
  seedWorkspace(app);
  tmp = mkdtempSync(join(tmpdir(), "inspa-agent-find-"));
});

test.afterEach(async () => {
  if (inspa) await killTree(inspa.child);
  inspa = undefined;
});

test.afterAll(async () => {
  if (app) await removeDir(app);
  if (tmp) await removeDir(tmp);
});

type Install = { state: string; source?: string; path?: string; action?: { id: string; label: string }; message?: string };

test("a stub claude on PATH is what the run starts", async ({ request }) => {
  test.setTimeout(120_000);
  const bin = join(tmp, "bin");
  const marker = join(tmp, "claude-was-run.txt");
  mkdirSync(bin, { recursive: true });
  const stub = join(bin, "claude");
  writeFileSync(stub, `#!/bin/sh\necho "$0 $*" >> "${marker}"\necho "stub claude: not a real agent" >&2\nexit 3\n`);
  chmodSync(stub, 0o755);

  inspa = await startInspa(app, {
    INSPA_AGENT: "claude",
    PATH: `${bin}${delimiter}${process.env.PATH}`,
    INSPA_CONFIG_DIR: join(tmp, "cfg"),
    ANTHROPIC_API_KEY: "",
  });
  const url = (p: string) => new URL(p, inspa!.url).toString();
  const setup = (await (await request.get(url("/api/setup"))).json()) as { agent: string; install: Install };
  expect(setup.agent).toBe("claude");
  expect(setup.install).toEqual({ state: "installed", source: "path", path: stub });

  // A prompt starts the stub through the SDK's pathToClaudeCodeExecutable; it exits, so the edit fails, and no file changes.
  const before = readFileSync(join(designDir(app), REL), "utf8");
  const res = await request.post(url("/api/edit"), {
    headers: { origin: new URL(inspa.url).origin },
    data: { prompt: "make it red", selection: SELECTION, view: { width: 1280, height: 800 } },
    timeout: 90_000,
  });
  expect(existsSync(marker), `the stub should have been started; edit answered ${res.status()} ${await res.text()}`).toBe(true);
  expect(readFileSync(marker, "utf8")).toContain(stub);
  expect(readFileSync(join(designDir(app), REL), "utf8")).toBe(before);
});

test("with no claude anywhere, setup offers Get Claude Code, which downloads from the vendor's layout", async ({ request }) => {
  test.setTimeout(120_000);
  const body = Buffer.alloc(32 * 1024, 9);
  const platform = `${process.platform}-${process.arch}`;
  const checksum = createHash("sha256").update(body).digest("hex");
  const dist: Server = createServer((req, res) => {
    if (req.url === "/stable") return res.end("4.0.0");
    if (req.url === "/4.0.0/manifest.json") return res.end(JSON.stringify({ platforms: { [platform]: { checksum }, [`${platform}-musl`]: { checksum } } }));
    if (req.url?.startsWith("/4.0.0/")) return res.end(body);
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => dist.listen(0, "127.0.0.1", r));
  try {
    const home = join(tmp, "home");
    mkdirSync(home, { recursive: true });
    const nodeOnly = join(tmp, "node-only");
    mkdirSync(nodeOnly, { recursive: true });
    // node and npm (the demo's dev server), and nothing else from node's own bin folder, which may hold a global claude.
    symlinkSync(process.execPath, join(nodeOnly, "node"));
    for (const tool of ["npm", "npx"]) {
      const real = join(process.execPath, "..", tool);
      if (existsSync(real)) symlinkSync(realpathSync(real), join(nodeOnly, tool));
    }
    inspa = await startInspa(app, {
      INSPA_AGENT: "claude",
      // Only the node that runs inspa: no claude on PATH, none in the usual folders under this HOME.
      PATH: [nodeOnly, "/bin"].join(delimiter),
      HOME: home,
      INSPA_CONFIG_DIR: join(tmp, "cfg2"),
      // Act like the desktop build, which has no SDK-bundled executable (--omit=optional).
      INSPA_NO_BUNDLED_AGENT: "1",
      INSPA_CLAUDE_DIST_URL: `http://127.0.0.1:${(dist.address() as AddressInfo).port}`,
    });
    const url = (p: string) => new URL(p, inspa!.url).toString();
    const install = async () => ((await (await request.get(url("/api/setup"))).json()) as { install: Install }).install;
    const first = await install();
    // A machine with Claude Code in /usr/local/bin or /opt/homebrew/bin finds that one; the download path is then unit-tested only.
    test.skip(first.state === "installed", `this machine has its own Claude Code (${first.path})`);
    expect(first).toMatchObject({ state: "not-installed", action: { id: "get-claude-code", label: "Get Claude Code" } });
    expect(first.message).not.toMatch(/npm ci/);
    const get = await request.post(url("/api/setup/agent/get"), { headers: { origin: new URL(inspa.url).origin }, data: {} });
    expect(get.status()).toBe(200);
    await expect.poll(async () => (await install()).state, { timeout: 30_000 }).toBe("installed");
    expect(await install()).toMatchObject({ state: "installed", source: "fetched", path: join(tmp, "cfg2", "agents", "claude", "4.0.0", "claude") });
  } finally {
    dist.closeAllConnections();
    dist.close();
  }
});
