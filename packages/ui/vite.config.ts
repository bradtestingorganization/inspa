import react from "@vitejs/plugin-react";
import { build, defineConfig, type Plugin } from "vite";
import { protocolAlias } from "./protocolAlias.js";

/**
 * The launcher page (#1465) and the draft host page (DR-7): `launcher.html` and `draft-host.html` are built into the
 * same dist/ right after the editor, each as a build of its own. A second `input` in one build would move React and the kit into a chunk both pages share, and
 * the editor's bundle (its entry, its size) must not change because the launcher exists.
 */
function launcherPage(): Plugin {
  let root = "";
  let outDir = "";
  return {
    name: "inspa-launcher-page",
    apply: "build",
    configResolved(config) {
      root = config.root;
      // Next to the editor, wherever that was built (`vite build --outDir`), never always into dist/.
      outDir = config.build.outDir;
    },
    async closeBundle() {
      // `draft-host.html` (E16 › DR-7) is the page a draft's sandboxed iframe loads once.
      for (const page of ["launcher", "draft-host"])
        await build({
          root,
          configFile: false,
          plugins: [react()],
          resolve: { alias: protocolAlias },
          build: {
            outDir,
            emptyOutDir: false,
            copyPublicDir: false,
            rolldownOptions: { input: `${page}.html` },
            license: { fileName: `THIRD-PARTY-NOTICES.${page}.md` },
          },
        });
    },
  };
}

/**
 * The bundle carries third-party code (React and the rest) whose licences require their notices to travel with it,
 * and the minifier drops the licence comments: Vite writes them, one entry per bundled package, next to the bundle
 * (#1671). Inspa itself is under the repository's proprietary LICENSE, shipped beside dist/.
 */
export default defineConfig({
  plugins: [react(), launcherPage()],
  resolve: { alias: protocolAlias },
  build: { license: { fileName: "THIRD-PARTY-NOTICES.md" } },
});
