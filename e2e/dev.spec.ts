// Playwright project `dev` (derived from this file, see e2e/projects.mjs): `vite` dev server of examples/invoices (stamped by @inspa/vite-plugin)

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

// Line of InvoiceTable's root `<table` in the real source, so the test follows edits to the file.
const source = readFileSync(
  fileURLToPath(new URL("../examples/invoices/src/billing/InvoiceTable.tsx", import.meta.url)),
  "utf8",
);
const tableLine = source.split(/\r?\n/).findIndex((l) => l.includes("<table")) + 1;

test("dev server: demo renders and InvoiceTable is stamped with its source", async ({ page }) => {
  expect(tableLine).toBeGreaterThan(0);
  await page.goto("/");
  await expect(page).toHaveURL(/\/invoices$/);

  const table = page.getByRole("table");
  await expect(table).toBeVisible();
  await expect(table.getByRole("columnheader", { name: "Customer" })).toBeVisible();

  // The <table> is InvoiceTable's root element. Stamp format: `<path>:<line>[:<col>]`.
  await expect(table).toHaveAttribute(
    "data-inspa-src",
    new RegExp(`(^|/)src/billing/InvoiceTable\\.tsx:${tableLine}(:\\d+)?$`),
  );
  await expect(table).toHaveAttribute("data-inspa-component", "InvoiceTable");

  // Stamping is everywhere, not just on the table.
  expect(await page.locator("[data-inspa-src]").count()).toBeGreaterThan(10);
});
