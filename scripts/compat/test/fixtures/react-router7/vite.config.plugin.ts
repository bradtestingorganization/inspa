import { reactRouter } from "@react-router/dev/vite";
import inspa from "@inspa/vite-plugin";
import { defineConfig } from "vite";

// Plugin mode only: the compat harness copies this over vite.config.ts and links the plugin.
export default defineConfig({
  plugins: [reactRouter(), inspa()],
});
