// launcher.html (#249): the launcher opens in the viewer's theme from its first frame, like the editor. The same head
// script as index.html (public/appearance-boot.js, kept in step with kit/appearance.ts by kit/appearance.boot.test.ts)
// runs before the launcher bundle. The launcher's CSP is script-src 'self' (cli's launcher/routes/ui.ts): a
// same-origin file meets it, an inline script would not.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ui = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const launcherHtml = readFileSync(join(ui, "launcher.html"), "utf8");

describe("launcher.html appearance boot (#249)", () => {
  it("loads appearance-boot.js as a blocking classic script in <head>, before the launcher bundle", () => {
    const head = launcherHtml.slice(0, launcherHtml.indexOf("</head>"));
    expect(head).toMatch(/<script src="\/appearance-boot\.js"><\/script>/);
    expect(head).not.toMatch(/<script[^>]*src="\/appearance-boot\.js"[^>]*(?:defer|async|type="module")/);
    expect(launcherHtml.indexOf("/appearance-boot.js")).toBeLessThan(launcherHtml.indexOf("/src/launcher/main.tsx"));
  });

  it("has no inline script, which the launcher's script-src 'self' would block", () => {
    expect(launcherHtml).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/);
  });
});
