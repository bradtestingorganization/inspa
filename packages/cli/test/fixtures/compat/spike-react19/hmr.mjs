#!/usr/bin/env node
// Spike #1421, hot reload: does `_debugStack` still resolve to the right line after an edit?
// Usage: node hmr.mjs [--work <folder>] [--only name,name]
// Adds two lines above the JSX of the app's copy of Marked.jsx while the page is open, waits for
// the hot update, and locates the same element again: the answer must move down by two lines.
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TOOLCHAINS } from "./toolchains.mjs";
import { setupApp } from "./setup.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name, fallback) => (args.indexOf(`--${name}`) >= 0 ? args[args.indexOf(`--${name}`) + 1] : fallback);
const work = resolve(flag("work", join(tmpdir(), "inspa-spike-react19")));
const only = flag("only", "vite8-oxc,next16-webpack,next16-turbopack").split(",");
const product = process.env.SPIKE_PRODUCT || join(here, "../../../../../..");
const { chromium } = createRequire(join(product, "package.json"))("playwright");
const PROBE = readFileSync(join(here, "probe.js"), "utf8");

let port = 5360;
for (const tc of TOOLCHAINS.filter((t) => only.includes(t.name))) {
  port++;
  const dir = setupApp(tc, work);
  const [bin, ...rest] = tc.dev(port);
  const child = spawn(join(dir, "node_modules/.bin", bin), rest, {
    cwd: dir,
    detached: true,
    stdio: "ignore",
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" },
  });
  const url = `http://127.0.0.1:${port}/`;
  let browser = null;
  try {
    for (let i = 0; ; i++) {
      try {
        if ((await fetch(url)).ok) break;
      } catch {
        /* not up yet */
      }
      if (i > 360) throw new Error("dev server did not answer");
      await new Promise((r) => setTimeout(r, 500));
    }
    browser = await chromium.launch();
    let n = 0;
    for (const mode of ["stack", "jsx", "element-stack"]) {
      const page = await browser.newPage();
      await page.addInitScript(`window.__probeMode = ${JSON.stringify(mode)};\n${PROBE}`);
      if (mode !== "stack" && tc.kind === "vite") {
        // the proxy's part on Vite: see run.mjs
        await page.route(/\/react_jsx-dev-runtime\.js(\?|$)/, async (route) => {
          const u = new URL(route.request().url());
          if (u.searchParams.has("inspa-raw")) {
            u.searchParams.delete("inspa-raw");
            return route.fulfill({ response: await route.fetch({ url: u.href }) });
          }
          const raw = u.pathname + (u.search ? u.search + "&" : "?") + "inspa-raw";
          return route.fulfill({
            contentType: "text/javascript",
            body: `import rt from ${JSON.stringify(raw)};\nwindow.__probe && window.__probe.wrapRuntime(rt, "vite:module-rewrite");\nexport default rt;\n`,
          });
        });
      }
      await page.goto(url, { waitUntil: "load" });
      await page.waitForFunction(() => window.__spikeReady === true, null, { timeout: 120_000 });
      await page.evaluate(() => (window.__notReloaded = true));
      const locate = () => page.evaluate(() => window.__probe.locate('[data-mark="m02"]', "host"));
      const before = await locate();
      // the edit: two more lines above the JSX, and a new text so the hot update can be seen in the DOM
      const file = join(dir, "src/Marked.jsx");
      const text = readFileSync(file, "utf8");
      const label = `Spike ${++n}`;
      writeFileSync(
        file,
        text.replace("const items =", `// added by hmr.mjs\n// (two lines)\nconst items =`).replace(/<h1 data-mark="m02">[^<]*</, `<h1 data-mark="m02">${label}<`),
      );
      const t0 = Date.now();
      await page.waitForFunction((l) => document.querySelector('[data-mark="m02"]')?.textContent === l, label, { timeout: 60_000 });
      const ms = Date.now() - t0;
      const after = await locate();
      const kept = await page.evaluate(() => window.__notReloaded === true);
      const verdict = after.line === before.line + 2 && after.column === before.column ? "OK" : after.line === before.line ? "STALE" : "WRONG";
      console.log(
        `${tc.name} ${mode}: before ${before.line}:${before.column}, after the edit ${after.line ?? JSON.stringify(after)}:${after.column ?? ""} ` +
          `(expected ${before.line + 2}:${before.column}) ${verdict}; hot update in ${ms} ms${kept ? "" : " (full reload)"}; frame ${after.frame ?? ""}`,
      );
      await page.close();
    }
  } catch (err) {
    console.log(`${tc.name}: FAILED ${String(err.message || err).slice(0, 300)}`);
  } finally {
    if (browser) await browser.close();
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      /* already gone */
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
}
