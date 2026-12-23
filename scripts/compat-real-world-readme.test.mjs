// README.md names the real-world apps the compat harness runs (#229), and stays in step with
// scripts/compat/real-world.json: one table row per app, in the file's order, and no row for an app
// that is not there. The rows carry no sha, so the monthly pin bump never has to touch the README.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FRAMEWORKS, loadRealWorld } from "./compat/lib/real-world.mjs";
import { PRODUCT } from "./compat/lib/prepare.mjs";

/** How the README names each framework id of real-world.json. */
const FRAMEWORK_LABELS = {
  "next-app": "Next.js app router",
  "next-pages": "Next.js pages router",
  "vite-react": "Vite + React",
  "react-router7": "React Router 7",
  "tanstack-start": "TanStack Start",
  "astro-react": "Astro with React islands",
  "html-css": "HTML and CSS",
  "webpack-react": "webpack + React",
};

/** The README row for one app. Copy it from a failing run's expected value. */
const row = (app) => {
  const dir = app.dir ? ` (\`${app.dir}\`)` : "";
  return `| [${app.name}](${app.repo})${dir} | ${FRAMEWORK_LABELS[app.framework]} | ${app.licence} |`;
};

/** The app rows of the table in the README's "What it works with" section. */
function readmeRows(readme) {
  const start = readme.indexOf("\n## What it works with\n");
  expect(start, 'README.md has a "## What it works with" section').toBeGreaterThan(-1);
  const rest = readme.slice(start + 1);
  const next = rest.indexOf("\n## ", 1);
  const section = next === -1 ? rest : rest.slice(0, next);
  return section.split("\n").filter((line) => line.startsWith("| [") && line.endsWith("|"));
}

describe("README.md and real-world.json", () => {
  const readme = readFileSync(join(PRODUCT, "README.md"), "utf8");
  const { apps } = loadRealWorld();

  it("has a README label for every supported framework", () => {
    expect(Object.keys(FRAMEWORK_LABELS).sort()).toEqual([...FRAMEWORKS].sort());
  });

  it("lists every real-world app, in the file's order, and no other", () => {
    expect(readmeRows(readme)).toEqual(apps.map(row));
  });

  it("names no pinned sha, so a pin bump leaves the README alone", () => {
    for (const app of apps) expect(readme).not.toContain(app.sha.slice(0, 7));
  });

  it("points at the file that holds the pins", () => {
    expect(readme).toContain("(scripts/compat/real-world.json)");
  });
});
