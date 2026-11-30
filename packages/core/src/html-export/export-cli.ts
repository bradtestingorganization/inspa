/**
 * `node packages/core/dist/html-export/export-cli.js <project> <out.zip> [--web-components | --shopify | --webflow]`: Export from
 * a shell (#301; `--web-components` adds the shared sections as web components, `--shopify` writes Shopify sections
 * instead, `--webflow` a Webflow-ready site, #566), for QA
 * and for scripts until `inspa export --zip` and `POST /api/static/export` are wired by the engine lane. Prints the
 * shipped files and any warnings; exits 1 when the folder can't be exported.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { exportSiteZip } from "./export.js";
import { exportShopifyZip } from "./shopify.js";
import { exportWebflowZip } from "./webflow.js";

export function runExportCli(argv: readonly string[], log: (line: string) => void = console.log): number {
  const webComponents = argv.includes("--web-components");
  const shopify = argv.includes("--shopify");
  const webflow = argv.includes("--webflow");
  const [project, out] = argv.filter((a) => a !== "--web-components" && a !== "--shopify" && a !== "--webflow");
  if (!project || !out) {
    log("usage: export-cli <project folder> <out.zip> [--web-components | --shopify | --webflow]");
    return 2;
  }
  try {
    const { zip, files, warnings } = shopify
      ? exportShopifyZip(project)
      : webflow
        ? exportWebflowZip(project)
        : exportSiteZip(project, { webComponents });
    writeFileSync(out, zip);
    for (const f of files) log(f.path);
    for (const w of warnings) log(`warning: ${w}`);
    log(`wrote ${path.resolve(out)} (${files.length} files, ${zip.length} bytes)`);
    return 0;
  } catch (e) {
    log(`export failed: ${(e as Error).message}`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = runExportCli(process.argv.slice(2));
}
