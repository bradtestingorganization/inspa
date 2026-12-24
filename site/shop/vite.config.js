import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The flower shop that runs inside the home page. Its paths are relative, so it works in any folder. Its CSS stays as
// written, because the page shows the rules while they change. One plain script: a sandboxed frame can't load modules.
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "./",
  plugins: [
    react(),
    {
      name: "plain-script",
      transformIndexHtml: {
        order: "post",
        handler: (html) =>
          html.replace(/<script type="module" crossorigin/, "<script defer").replace(/<link rel="stylesheet" crossorigin/, '<link rel="stylesheet"'),
      },
    },
  ],
  logLevel: "warn",
  build: {
    assetsInlineLimit: 30_000,
    outDir: "../dist/shop",
    emptyOutDir: true,
    cssMinify: false,
    modulePreload: false,
    rolldownOptions: { output: { format: "iife" } },
  },
});
