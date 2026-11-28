import react from "@vitejs/plugin-react-swc";
import inspa from "@inspa/vite-plugin";
import { defineConfig } from "vite";

// Plugin mode only: the compat harness copies this over vite.config.ts and links the plugin.
export default defineConfig({
  plugins: [react(), inspa()],
});
