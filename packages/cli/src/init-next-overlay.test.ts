// `inspa init` in a Next.js app, end to end in a temp folder (#1618): the config AND the file that
// loads the overlay, with the same diff, question, --dry-run and --yes; and an install command that
// works for the app's bundler. The codemod's own cases are in core (init/nextOverlay.test.ts).
import { inspaHere } from "./inspa-command.js";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NEXT_NEEDS_INTEGRATION, runInit, type InitOptions } from "./init.js";
import { checkoutClosure, nextInstall, planInit } from "./init-plan.js";

/** The packages' version (`npm pack` names the tarballs after it). */
const V: string = JSON.parse(readFileSync(new URL("../../next/package.json", import.meta.url), "utf8")).version;

const CHECKOUT_CLI = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const NEXT_DIR = join(CHECKOUT_CLI, "..", "next");
/** What a Turbopack app packs from the checkout: @inspa/next and every @inspa package it depends on, each after the ones it needs (#673). */
const PACKED = ["protocol", "overlay", "vite-plugin", "next"];
const PACK = `npm pack ${PACKED.map((f) => join(CHECKOUT_CLI, "..", f)).join(" ")}`;
const TARBALLS = PACKED.map((f) => `./inspa-${f}-${V}.tgz`).join(" ");

let dir: string;
let published: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inspa-init-overlay-"));
  published = join(dir, "node_modules", "inspa");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function write(name: string, text: string) {
  mkdirSync(dirname(join(dir, name)), { recursive: true });
  writeFileSync(join(dir, name), text);
}
const read = (name: string) => readFileSync(join(dir, name), "utf8");
function app(next: string, dev = "next dev") {
  write("package.json", JSON.stringify({ name: "app", scripts: { dev }, dependencies: { next, react: "19.0.0" } }));
  write("next.config.mjs", "const nextConfig = {};\n\nexport default nextConfig;\n");
}
async function init(opts: InitOptions = { yes: true }, cliRoot = published) {
  let out = "";
  let err = "";
  const code = await runInit({ out: (t) => (out += t), err: (t) => (err += t) }, dir, cliRoot, opts);
  return { code, out, err };
}

const LAYOUT = `import "./globals.css";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
`;
const APP = `import type { AppProps } from "next/app";

export default function App({ Component, pageProps }: AppProps) {
  return <Component {...pageProps} />;
}
`;

describe("inspa init in a Next.js app adds the overlay too", () => {
  it("App Router: wraps the config and adds <InspaScript /> to the root layout, in one shown and confirmed change", async () => {
    app("15.5.0");
    write("app/layout.tsx", LAYOUT);
    write("app/page.tsx", "export default function Page() {\n  return <h1>Hi</h1>;\n}\n");

    const dry = await init({ dryRun: true });
    expect(dry.code).toBe(1);
    expect(dry.out).toContain("inspa init would change 2 files");
    expect(dry.out).toContain("+++ b/next.config.mjs");
    expect(dry.out).toContain("+++ b/app/layout.tsx");
    expect(dry.out).toContain("+      <body>{children}<InspaScript /></body>");
    expect(read("app/layout.tsx")).toBe(LAYOUT);

    // Declined: nothing is written, in either file.
    const asked: string[] = [];
    const no = await init({ confirm: async (q) => (asked.push(q), false) });
    expect(no.code).toBe(0);
    expect(asked).toEqual(["Write these changes? [y/N] "]);
    expect(read("app/layout.tsx")).toBe(LAYOUT);
    expect(read("next.config.mjs")).not.toContain("withInspa");
    // No way to ask and no --yes: nothing is written.
    expect((await init({})).code).toBe(1);
    expect(read("app/layout.tsx")).toBe(LAYOUT);

    const yes = await init();
    expect(yes.code).toBe(0);
    expect(yes.err).toBe("");
    expect(yes.out).toContain("Updated next.config.mjs");
    expect(yes.out).toContain("Updated app/layout.tsx");
    expect(read("app/layout.tsx")).toBe(
      LAYOUT.replace(`import "./globals.css";\n`, `import "./globals.css";\nimport { InspaScript } from "@inspa/next/client";\n`).replace(
        "{children}</body>",
        "{children}<InspaScript /></body>",
      ),
    );
    expect(read("next.config.mjs")).toContain("export default withInspa(nextConfig);");
    expect(yes.out).toContain("npm install -D @inspa/next");
    // Honest about why a Next.js app installs anything when a Vite app need not.
    expect(yes.out).toContain(NEXT_NEEDS_INTEGRATION);
    expect(yes.out).toContain(`Then run \`${inspaHere()}\``);

    const again = await init();
    expect(again.code).toBe(0);
    expect(again.out).toContain("nothing to change");
    expect((await init({ dryRun: true })).code).toBe(0);
  });

  it("Pages Router: wraps what the custom App returns; src/pages counts", async () => {
    app("14.2.35");
    write("src/pages/_app.tsx", APP);
    write("src/pages/index.tsx", "export default function Home() {\n  return <h1>Hi</h1>;\n}\n");
    const r = await init();
    expect(r.code).toBe(0);
    expect(r.out).toContain("Updated src/pages/_app.tsx");
    expect(read("src/pages/_app.tsx")).toContain(`  return (\n    <>\n      <Component {...pageProps} />\n      <InspaScript />\n    </>\n  );\n`);
  });

  it("Pages Router with no custom App: creates one, shown as a new file, .tsx or .js as the app is written", async () => {
    app("15.5.0");
    write("tsconfig.json", "{}");
    write("pages/index.tsx", "export default function Home() {\n  return <h1>Hi</h1>;\n}\n");
    const dry = await init({ dryRun: true });
    expect(dry.out).toContain("--- /dev/null\n+++ b/pages/_app.tsx");
    expect(dry.out).toContain("pages/_app.tsx does not exist yet");
    expect(existsSync(join(dir, "pages/_app.tsx"))).toBe(false);
    const r = await init();
    expect(r.code).toBe(0);
    expect(r.out).toContain("Created pages/_app.tsx");
    expect(read("pages/_app.tsx")).toContain("<InspaScript />");
    expect((await init()).out).toContain("nothing to change");

    rmSync(join(dir, "pages/_app.tsx"));
    rmSync(join(dir, "tsconfig.json"));
    expect(planInit(dir, { cliRoot: published }).files.map((f) => f.name)).toContain("pages/_app.js");
  });

  it("an app with both routers gets both files; a pages/ folder with only API routes gets no App", async () => {
    app("15.5.0");
    write("app/layout.tsx", LAYOUT);
    write("pages/_app.tsx", APP);
    expect(planInit(dir, { cliRoot: published }).files.map((f) => f.name)).toEqual(
      expect.arrayContaining(["next.config.mjs", "app/layout.tsx", "pages/_app.tsx"]),
    );

    rmSync(join(dir, "pages/_app.tsx"));
    write("pages/api/hello.ts", "export default function handler(req, res) {\n  res.json({});\n}\n");
    const names = planInit(dir, { cliRoot: published }).files.map((f) => f.name);
    expect(names).toContain("app/layout.tsx");
    expect(names.some((name) => name.includes("_app"))).toBe(false);
  });

  it("root layouts in route groups are each edited when app/ has no layout of its own", async () => {
    app("15.5.0");
    write("app/(shop)/layout.tsx", LAYOUT);
    write("app/(marketing)/layout.tsx", LAYOUT);
    expect(planInit(dir, { cliRoot: published }).files.map((f) => f.name)).toEqual(
      expect.arrayContaining(["app/(shop)/layout.tsx", "app/(marketing)/layout.tsx"]),
    );
  });

  it("a layout it cannot edit safely: the config is still written, the layout is left alone with the lines to paste, exit 1", async () => {
    app("15.5.0");
    const layout = `import Shell from "./shell";\n\nexport default function RootLayout({ children }) {\n  return <Shell>{children}</Shell>;\n}\n`;
    write("app/layout.jsx", layout);
    const r = await init();
    expect(r.code).toBe(1);
    expect(r.out).toContain("Updated next.config.mjs");
    expect(r.err).toContain("couldn't edit app/layout.jsx automatically");
    expect(r.err).toContain("Add the overlay by hand:");
    expect(r.err).toContain(`import { InspaScript } from "@inspa/next/client";`);
    expect(read("app/layout.jsx")).toBe(layout);

    // Next time only the layout is left: still exit 1, with the same lines.
    const again = await init();
    expect(again.code).toBe(1);
    expect(again.err).toContain("couldn't edit app/layout.jsx automatically");
  });

  it("an app that loads the overlay from instrumentation-client needs no layout change", async () => {
    app("15.5.0");
    write("app/layout.tsx", LAYOUT);
    write("instrumentation-client.ts", `import { loadInspaOverlay } from "@inspa/next/client";\nloadInspaOverlay();\n`);
    expect(planInit(dir, { cliRoot: published }).files.map((f) => f.name)).toEqual(["next.config.mjs"]);
  });

  it("a file that changed after the diff was shown stops the write of every file", async () => {
    app("15.5.0");
    write("app/layout.tsx", LAYOUT);
    const r = await init({
      confirm: async () => {
        write("app/layout.tsx", `${LAYOUT}// edited meanwhile\n`);
        return true;
      },
    });
    expect(r.code).toBe(1);
    expect(r.err).toContain("app/layout.tsx changed after the diff was shown");
    expect(read("next.config.mjs")).not.toContain("withInspa");
  });
});

describe("the install command init prints for a Next.js app works for its bundler (#1618)", () => {
  it("from an installed CLI: the registry name, whatever the bundler", () => {
    expect(nextInstall(published, "npm", true)).toEqual({ install: "npm install -D @inspa/next" });
    expect(nextInstall(published, "pnpm", false)).toEqual({ install: "pnpm add -D @inspa/next" });
  });

  it("from a checkout on webpack: the linked folder, and a sentence about Turbopack", () => {
    const how = nextInstall(CHECKOUT_CLI, "npm", false);
    expect(how.install).toBe(`npm install -D ${NEXT_DIR}`);
    expect(how.note).toContain("Turbopack cannot load a linked package");
  });

  it("packs the @inspa dependencies the checkout's package.json files name, so a new package split is packed too (#673)", () => {
    const packages = join(dir, "checkout", "packages");
    const pkg = (folder: string, json: object) => {
      mkdirSync(join(packages, folder), { recursive: true });
      writeFileSync(join(packages, folder, "package.json"), JSON.stringify(json));
    };
    pkg("cli", { name: "inspa", version: "1.0.0" });
    pkg("next", { name: "@inspa/next", version: "1.0.0", dependencies: { "@inspa/vite-plugin": "1.0.0", react: "*" } });
    pkg("vite-plugin", { name: "@inspa/vite-plugin", version: "1.0.0", dependencies: { "@inspa/split": "1.0.0", "@inspa/protocol": "1.0.0" } });
    pkg("split", { name: "@inspa/split", version: "1.0.0", optionalDependencies: { "@inspa/protocol": "1.0.0" } });
    pkg("protocol", { name: "@inspa/protocol", version: "1.0.0" });
    pkg("unrelated", { name: "@inspa/unrelated", version: "1.0.0" });
    const cli = join(packages, "cli");
    expect(checkoutClosure("@inspa/next", cli)?.map((p) => p.name)).toEqual(["@inspa/protocol", "@inspa/split", "@inspa/vite-plugin", "@inspa/next"]);
    const how = nextInstall(cli, "yarn", true);
    expect(how.install.split("\n")[1]).toBe(
      "yarn add -D ./inspa-protocol-1.0.0.tgz ./inspa-split-1.0.0.tgz ./inspa-vite-plugin-1.0.0.tgz ./inspa-next-1.0.0.tgz",
    );
    expect(how.note).toContain("into four .tgz files");
    expect(how.note).toContain(`"@inspa/split": "file:./inspa-split-1.0.0.tgz"`);
    // A dependency missing from the checkout: no pack that would 404, the link install instead.
    rmSync(join(packages, "split"), { recursive: true });
    expect(checkoutClosure("@inspa/next", cli)).toBeNull();
    expect(nextInstall(cli, "npm", true).install).toBe(`npm install -D ${join(packages, "next")}`);
  });

  it("from a checkout on Turbopack: never the link; pack the checkout and install the tarballs, and say why", () => {
    const how = nextInstall(CHECKOUT_CLI, "npm", true);
    expect(how.install.split("\n")).toEqual([PACK, `npm install -D ${TARBALLS}`]);
    expect(how.note).toContain("Turbopack, which cannot load a package linked from a folder outside the project");
    expect(how.note).toContain("packs your Inspa checkout into four .tgz files");
    for (const [manager, add, field] of [
      ["pnpm", "pnpm add -D", "pnpm.overrides"],
      ["yarn", "yarn add -D", "resolutions"],
      ["bun", "bun add -d", "overrides"],
    ] as const) {
      const how = nextInstall(CHECKOUT_CLI, manager, true);
      expect(how.install.split("\n")).toEqual([PACK, `${add} ${TARBALLS}`]);
      // An override for every packed dependency, not only the plugin; none for @inspa/next itself.
      const overrides = ["protocol", "overlay", "vite-plugin"].map((f) => `"@inspa/${f}": "file:./inspa-${f}-${V}.tgz"`).join(", ");
      expect(how.note).toContain(`add ${overrides} under \`${field}\` in package.json`);
      expect(how.note).not.toContain(`"@inspa/next": "file:`);
    }
  });

  it("init reads the bundler from the project: --turbopack or --turbo on the dev script, or Next 16", async () => {
    const turbopack = async (next: string, dev: string) => {
      app(next, dev);
      write("app/layout.tsx", LAYOUT);
      const r = await init({ dryRun: true }, CHECKOUT_CLI);
      rmSync(join(dir, "app"), { recursive: true });
      return { out: r.out, plan: planInit(dir, { cliRoot: CHECKOUT_CLI }) };
    };
    for (const [next, dev] of [
      ["15.5.0", "next dev --turbopack"],
      ["14.2.35", "next dev --turbo"],
      ["16.0.1", "next dev"],
    ] as const) {
      const { plan } = await turbopack(next, dev);
      expect(plan.install, `${next} ${dev}`).toContain("npm pack ");
      expect(plan.install).not.toContain(`npm install -D ${NEXT_DIR}`);
      expect(plan.installNote).toContain("Turbopack");
    }
    for (const [next, dev] of [
      ["15.5.0", "next dev"],
      ["14.2.35", "next dev -p 4000"],
      ["16.0.1", "next dev --webpack"],
    ] as const) {
      expect((await turbopack(next, dev)).plan.install, `${next} ${dev}`).toBe(`npm install -D ${NEXT_DIR}`);
    }
  });

  it("prints both commands, each on its own indented line, and the sentence after them", async () => {
    app("16.0.1");
    write("app/layout.tsx", LAYOUT);
    const r = await init({ yes: true }, CHECKOUT_CLI);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`\n  ${PACK}\n  npm install -D ${TARBALLS}\n\nTwo commands, because this app runs on Turbopack`);
  });

  it("with no next.config yet, the manual steps name the overlay step and the same install", async () => {
    write("package.json", JSON.stringify({ name: "app", dependencies: { next: "16.0.1" } }));
    const r = await init({ yes: true }, CHECKOUT_CLI);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Create next.config.mjs");
    expect(r.out).toContain("<InspaScript />");
    expect(r.out).toContain("npm pack ");
  });
});
