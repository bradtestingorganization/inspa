import { vitePlugin as remix } from "@remix-run/dev";
import inspa from "@inspa/vite-plugin";
import { defineConfig } from "vite";

// Plugin mode only: the compat harness copies this over vite.config.ts and links the plugin.
export default defineConfig({
  plugins: [remix(), inspa()],
});
