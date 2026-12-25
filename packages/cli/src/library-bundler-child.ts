/**
 * A process of its own for {@link startBundler}: Vite over a project that doesn't use it, for the Library's previews
 * alone. It serves the project's modules as they are, with Next.js's own parts (its link, its image, its router)
 * swapped for plain ones, as no Next.js page is round a part here. It reads the project and changes nothing in it.
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { draftImportResolver } from "@inspa/core";
import { asModule, drawing, NEXT, withoutFonts } from "./library-next.js";

interface Vite {
  createServer(config: object): Promise<{ listen(): Promise<unknown>; httpServer: { address(): { port: number } } }>;
  transformWithEsbuild(code: string, file: string, options: object): Promise<{ code: string; map: unknown }>;
  loadEnv(mode: string, dir: string, prefix: string[]): Record<string, string>;
}

async function main(root: string, viteDir: string): Promise<void> {
  const manifest = JSON.parse(readFileSync(path.join(viteDir, "package.json"), "utf8")) as { exports?: { "."?: string | Record<string, unknown> } };
  const dot = manifest.exports?.["."];
  const entry = typeof dot === "string" ? dot : typeof dot?.import === "string" ? dot.import : "./dist/node/index.js";
  const vite = (await import(pathToFileURL(path.join(viteDir, entry)).href)) as Vite;
  const env = vite.loadEnv("development", root, ["NEXT_PUBLIC_", "REACT_APP_"]);
  const aliased = draftImportResolver(root);
  const svgr = ["js", "mjs", "cjs", "ts", "mts"].some((ext) => {
    const file = path.join(root, `next.config.${ext}`);
    return existsSync(file) && readFileSync(file, "utf8").includes("@svgr/");
  });
  const jsx = { loader: "tsx", jsx: "automatic", jsxDev: true, tsconfigRaw: { compilerOptions: { jsx: "react-jsx" } } };
  const server = await vite.createServer({
    root,
    configFile: false,
    logLevel: "silent",
    clearScreen: false,
    cacheDir: path.join(root, ".inspa/cache/vite"),
    // Its styles come from the app's own pages, already built.
    css: { postcss: { plugins: [] } },
    define: { "process.env": "{}", ...Object.fromEntries(Object.entries(env).map(([k, v]) => [`process.env.${k}`, JSON.stringify(v)])) },
    server: {
      host: "127.0.0.1",
      port: 0,
      watch: { ignored: (file: string) => /^(\.next|\.inspa|\.git|node_modules)([\\/]|$)/.test(path.relative(root, file)) },
      hmr: { overlay: false },
      // A design's packages are the app's, in the folder round it.
      fs: { allow: [root, path.resolve(createRequire(path.join(root, "package.json")).resolve("react/package.json"), "../../..")] },
    },
    resolve: { dedupe: ["react", "react-dom"] },
    optimizeDeps: { entries: [".inspa/cache/preview/all.js"], include: ["react", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime"] },
    esbuild: false,
    plugins: [
      {
        name: "inspa-library",
        enforce: "pre",
        async resolveId(this: { resolve(id: string, from: string, o: object): Promise<unknown> }, id: string, from: string | undefined) {
          if (NEXT[id]) return `\0inspa:${id}`;
          if (!from || !/^(@|~|#|[\w-]+\/)/.test(id) || from.includes("/node_modules/")) return undefined;
          // The project's own aliases (tsconfig's paths).
          const file = aliased(id, path.dirname(from.replace(/\?.*$/, "")));
          return file && !file.includes("/node_modules/") ? this.resolve(file, from, { skipSelf: true }) : undefined;
        },
        load: (id: string) => (id.startsWith("\0inspa:") ? NEXT[id.slice(7)] : svgr && id.endsWith(".svg") ? drawing(readFileSync(id, "utf8")) : undefined),
        transform(code: string, id: string) {
          const file = id.replace(/\?.*$/, "");
          if (!/\.[cm]?[jt]sx?$/.test(file) || file.includes("/node_modules/") || id.startsWith("\0")) return undefined;
          return vite.transformWithEsbuild(asModule(withoutFonts(code)), file, jsx);
        },
      },
    ],
  });
  await server.listen();
  process.stdout.write(`${JSON.stringify({ port: server.httpServer.address().port })}\n`);
}

// It ends with the Inspa that started it.
process.stdin.on("end", () => process.exit(0)).resume();
main(process.argv[2]!, process.argv[3]!).catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.stack : String(e)}\n`);
  process.exit(1);
});
