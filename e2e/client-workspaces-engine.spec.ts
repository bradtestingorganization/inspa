// Client workspaces, engine side (#1014, master doc › PANEL-Actions P2-4), end to end with the real daemon on the demo
// and the fake agent: the user keeps a client in their own config folder (never in the repo); Settings › Agents lists
// it from GET /api/workspaces, a pick goes through POST /api/workspaces/current, is remembered per project outside the
// repo, and GET /api/settings `resolved` then reports the client's model. The client's cloud account never reaches
// the editor.
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

let app = "";
let cfg = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-client-ws-engine-");
  seedWorkspace(app);
  cfg = mkdtempSync(join(tmpdir(), "inspa-e2e-client-ws-"));
  writeFileSync(
    join(cfg, "workspaces.json"),
    JSON.stringify({
      schemaVersion: 1,
      workspaces: [
        {
          id: "acme",
          name: "Acme",
          provider: "claude",
          model: "opus",
          rules: "- Visual only; no new colours",
          agentProvider: { kind: "vertex", projectId: "acme-prod", region: "us-east5" },
        },
      ],
    }),
  );
  const started = await startInspa(app, { INSPA_CONFIG_DIR: cfg });
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  if (cfg) rmSync(cfg, { recursive: true, force: true });
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("the real daemon: pick a client in Settings › Agents, runs use its model, nothing lands in the repo", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const listed = page.waitForResponse((r) => r.url().endsWith("/api/workspaces"), { timeout: 30_000 });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  const list = await listed;
  expect(list.status()).toBe(200);
  expect(await list.text()).not.toContain("acme-prod");

  await page.keyboard.press("ControlOrMeta+Comma");
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
  await page.getByTestId("editor-settings-tab-agents").click();
  const section = page.getByTestId("editor-settings-client");
  await expect(section.getByRole("radio")).toHaveText(["Acme", /None \(this project's own settings\)/]);

  const picked = page.waitForResponse((r) => r.url().endsWith("/api/workspaces/current"));
  await page.getByTestId("editor-settings-client-acme").click();
  expect((await picked).status()).toBe(200);
  await expect(page.getByTestId("editor-settings-client-acme")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("editor-settings-client-set")).toContainText("Set by Acme");
  await expect(page.getByTestId("editor-client")).toHaveText("Acme");

  // What runs will use under the client (the provider stays pinned to the fake agent by INSPA_AGENT in tests).
  const settings = (await (await page.request.get(new URL("/api/settings", baseUrl).toString())).json()) as { resolved: Record<string, unknown> };
  expect(settings.resolved).toMatchObject({ edit: "opus", options: "opus", plan: "opus", workspace: { id: "acme", name: "Acme" } });
  // Remembered per project in the user's config folder; nothing about the client in the repo.
  expect(Object.values(JSON.parse(readFileSync(join(cfg, "workspaces.json"), "utf8")).projects as Record<string, string>)).toEqual(["acme"]);
  for (const f of [".inspa/settings.json", "inspa/rules.md"]) {
    if (existsSync(join(app, f))) expect(readFileSync(join(app, f), "utf8")).not.toMatch(/acme/i);
  }

  await page.getByTestId("editor-settings-client-none").click();
  await expect(page.getByTestId("editor-settings-client-none")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("editor-client")).toHaveCount(0);
  const after = (await (await page.request.get(new URL("/api/settings", baseUrl).toString())).json()) as { resolved: Record<string, unknown> };
  expect(after.resolved.workspace).toBeUndefined();
  expect(errors).toEqual([]);
});
