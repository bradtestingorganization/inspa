// `inspa` at a monorepo root (#1440), through run(): the exit code and what is printed. No server is started.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HELP, run } from "../index.js";

describe("inspa in a monorepo with several apps", () => {
  let root: string;
  const write = (file: string, text: string) => writeFileSync(path.join(root, file), text);
  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-pick-cli-")));
    mkdirSync(path.join(root, ".git"));
    for (const dir of ["apps/web", "apps/admin"]) mkdirSync(path.join(root, dir), { recursive: true });
    write("package.json", JSON.stringify({ name: "acme", private: true, workspaces: ["apps/*"] }));
    for (const app of ["web", "admin"]) {
      write(
        `apps/${app}/package.json`,
        JSON.stringify({ name: app, scripts: { dev: "vite" }, dependencies: { react: "^19.0.0" }, devDependencies: { vite: "^6.0.0" } }),
      );
      write(`apps/${app}/vite.config.ts`, "export default {};\n");
    }
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const io = () => {
    const said = { out: "", err: "" };
    return { said, io: { out: (t: string) => void (said.out += t), err: (t: string) => void (said.err += t) } };
  };
  const rememberedAppsFile = () => path.join(root, "..", `${path.basename(root)}-apps.json`);

  it("without a terminal: exit 1 with the list and the flag, and nothing is started", async () => {
    const { said, io: cli } = io();
    expect(await run(["canvas", "--no-open"], cli, root, { rememberedAppsFile: rememberedAppsFile() })).toBe(1);
    expect(said.err).toMatch(/^inspa: This workspace .* has 2 apps, and there is no terminal to ask/);
    expect(said.err).toMatch(/admin\s+apps\/admin\s+Vite/);
    expect(said.err).toContain("--app <name|path>, for example: inspa --app admin");
    expect(said.out).toBe("");
  });

  it("--app that names no app: exit 1 with the list", async () => {
    const { said, io: cli } = io();
    expect(await run(["canvas", "--no-open", "--app", "shop"], cli, root, { rememberedAppsFile: rememberedAppsFile() })).toBe(1);
    expect(said.err).toContain("inspa: --app shop is not one of the apps");
  });

  it("an unanswered question: exit 1", async () => {
    const { said, io: cli } = io();
    const askApp = () => Promise.reject(new Error("closed"));
    expect(await run(["canvas", "--no-open"], cli, root, { askApp, rememberedAppsFile: rememberedAppsFile() })).toBe(1);
    expect(said.out).toMatch(/This workspace has 2 apps:\n\s+1\. admin/);
    expect(said.err).toContain("No app was chosen");
  });

  it("--help names --app", () => {
    expect(HELP).toContain("--app <name|path>");
  });
});
