// Playwright project `mentions` (derived from this file, see e2e/projects.mjs): prompt @ mentions (#424, #446): select → @ lists tokens + components → @color-accen → keyboard picks a token, @Butt → click picks a component → Apply → the context names both; starts `inspa` itself
//
// E2E for prompt @ mentions (#424, ticket #446, Designer loop v3 criterion 7): select an element,
// type `@` in the prompt → the popup lists the demo's tokens and Library components; filter by
// typing, pick a token with the keyboard and a component with the mouse; the prompt shows both;
// Apply → the fake agent edits, and the edit's context (the /api/edit NDJSON "context" event,
// the same thing the status bar's "Context: …" line shows) carries both mentions resolved to
// structured references.
//
// Runs against a throwaway copy of examples/ledgerly (see helpers.ts), never the checked-in demo.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  expectInApp,
  killTree,
  makeDemoCopy,
  readText,
  removeDir,
  selectInApp,
  startInspa,
  APP_FRAME,
} from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-mentions-");
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(
    tmp && existsSync(tmp),
    `temp dir ${tmp} should be removed`,
  ).toBeFalsy();
});

interface ContextEvent {
  type: "context";
  summary?: string;
  context?: {
    mentions?: {
      tokens: Array<{ name: string; value: string; file?: string }>;
      components: Array<{ name: string; file: string; line?: number }>;
    };
  };
}

test("@ mentions: popup lists tokens and components, keyboard + mouse picks, the agent gets both", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const file = join(tmp, "src", "billing", "InvoiceTable.tsx");
  const before = readText(file);

  await page.goto(inspaUrl);
  const app = page.frameLocator(APP_FRAME);
  const table = app.getByRole("table");
  await expectInApp(page, () => expect(table).toBeVisible({ timeout: 30_000 }));
  await selectInApp(
    page,
    table.getByRole("columnheader", { name: "Customer" }),
    "<InvoiceTable>",
  );

  const input = page.getByLabel("Describe the change");
  const popup = page.getByTestId("mention-popup");
  const options = popup.getByRole("option");

  // A bare `@` opens the popup: tokens first (the demo's --color-* tokens, with their value).
  await input.click();
  await input.pressSequentially("make the header @");
  await expect(popup).toBeVisible();
  await expect(options.filter({ hasText: /^@color-/ }).first()).toBeVisible({
    timeout: 15_000,
  });

  // Filtering ranks tokens and Library components together: `@c` matches the color-* tokens and <Card>.
  await input.pressSequentially("c");
  await expect(options.filter({ hasText: "@Card" })).toBeVisible({
    timeout: 15_000,
  });
  await expect(options.filter({ hasText: /^@color-/ }).first()).toBeVisible();
  await expect(options.filter({ hasText: "@Card" })).toContainText("Card.tsx");

  // Narrow to the accent tokens, then pick with the keyboard: ↓ ↑ wraps back to the first row, Enter picks it.
  await input.pressSequentially("olor-accen");
  await expect(options).toHaveCount(3);
  await expect(options.first()).toContainText("@color-accent");
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await input.press("ArrowDown");
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
  await input.press("ArrowUp");
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  await expect(popup).toBeHidden();
  await expect(input).toHaveValue("make the header @color-accent ");

  // Type the next mention and pick the component with the mouse.
  await input.pressSequentially("like the @Butt");
  const button = options.filter({ hasText: "@Button" });
  await expect(button).toBeVisible({ timeout: 15_000 });
  await expect(button).toContainText("Button.tsx");
  await button.click();
  await expect(popup).toBeHidden();
  await expect(input).toHaveValue(
    "make the header @color-accent like the @Button ",
  );
  await expect(input).toBeFocused();

  // Send: pass /api/edit through a route to keep a copy of its NDJSON stream (a streamed body
  // isn't reliably readable from a plain response listener), to read the context the agent got.
  let editBody = "";
  let editPrompt = "";
  await page.route("**/api/edit", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    editPrompt =
      (JSON.parse(route.request().postData() ?? "{}") as { prompt?: string })
        .prompt ?? "";
    const response = await route.fetch();
    editBody = await response.text();
    await route.fulfill({ response, body: editBody });
  });
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  const status = page.getByRole("status");
  await expect(status).toHaveAttribute("data-state", "done", {
    timeout: 30_000,
  });

  expect(editPrompt).toBe("make the header @color-accent like the @Button");
  const events = editBody
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as { type: string });
  const ctx = events.find((e): e is ContextEvent => e.type === "context");
  expect(ctx, "a context event in the edit stream").toBeTruthy();
  expect(ctx!.summary).toContain("mentions @color-accent, @Button");
  const mentions = ctx!.context?.mentions;
  expect(mentions?.tokens).toEqual([
    expect.objectContaining({ name: "--color-accent", value: "#2b59ff" }),
  ]);
  expect(mentions?.components).toEqual([
    expect.objectContaining({
      name: "Button",
      file: expect.stringContaining("Button.tsx"),
    }),
  ]);

  // …and the fake agent's edit ran: the file changed and the app hot-reloads with it.
  await expect
    .poll(() => readText(file), { timeout: 30_000 })
    .toContain('data-inspa-edit="a"');
  expect(readText(file)).not.toBe(before);
  await expectInApp(page, () =>
    expect(
      table.getByRole("columnheader", { name: "Customer" }),
    ).toHaveAttribute("data-inspa-edit", "a", { timeout: 15_000 }),
  );
});
