import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The app as its owner wrote it: no Inspa plugin. The compat harness runs it as it is in
// zero-config mode and swaps in vite.config.plugin.ts for plugin mode (compat.json).
export default defineConfig({
  plugins: [react(), tailwindcss()],
});
