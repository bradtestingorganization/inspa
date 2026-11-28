import { vitePlugin as remix } from "@remix-run/dev";
import { defineConfig } from "vite";

// The app as its owner wrote it: no Inspa plugin. The compat harness runs it as it is in
// zero-config mode and swaps in vite.config.plugin.ts for plugin mode (compat.json).
export default defineConfig({
  plugins: [remix()],
});
